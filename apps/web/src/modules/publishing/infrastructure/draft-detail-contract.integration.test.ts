import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-owner" as string | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: fixture.clerkUserId ? "session-test" : null,
  }),
  currentUser: async () => null,
}));

import { GET as draftDetail } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route";
import { POST as draftsPost } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const foreignWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const accounts = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const scheduling = fileURLToPath(
  new URL(
    "../../../../drizzle/0015_publishing_scheduling.sql",
    import.meta.url,
  ),
);
const authors = fileURLToPath(
  new URL(
    "../../../../drizzle/0016_publishing_review_authors.sql",
    import.meta.url,
  ),
);
let engine: PGlite | undefined;

function database(): PGlite {
  if (!engine) throw new Error("Test database is not initialized.");
  return engine;
}

function path(draftId: string, targetWorkspace = workspaceId) {
  return `/api/publishing/workspaces/${targetWorkspace}/drafts/${draftId}`;
}

function readRequest(urlPath: string) {
  return new Request(`https://app.example.test${urlPath}`);
}

async function createDraft(caption: string, requestKey: string) {
  const response = await draftsPost(
    new Request(
      `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
      {
        method: "POST",
        headers: {
          origin: "https://app.example.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ requestKey, caption }),
      },
    ),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data?: { id: string } };
  if (!body.data) throw new Error("Draft creation returned no result.");
  return body.data.id;
}

async function seedCurrentSnapshot(draftId: string, caption: string) {
  await database().exec(`
    INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
    VALUES ('10000000-0000-4000-8000-000000000001','${workspaceId}','tiktok','subject','Account');
    INSERT INTO publishing_placement_snapshots(
      workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,
      media_bytes,media_content_type,account_id,mode,caption,audience,
      disclosure_policy_revision,source_revision,scheduled_at,time_zone,chosen_offset,snapshot_digest
    ) VALUES (
      '${workspaceId}','${draftId}',1,'20000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',repeat('a',64),10,'video/mp4',
      '10000000-0000-4000-8000-000000000001','tiktok_direct','${caption.replaceAll("'", "''")}','public',
      1,1,now(),'UTC','+00:00','snapshot-secret-digest'
    );
  `);
}

async function tableCounts() {
  const result = await database().query<{
    placements: number;
    snapshots: number;
    reviews: number;
    retentions: number;
    jobs: number;
    commands: number;
    feedEvents: number;
    audits: number;
  }>(`SELECT
    (SELECT count(*)::int FROM publishing_placements) AS placements,
    (SELECT count(*)::int FROM publishing_placement_snapshots) AS snapshots,
    (SELECT count(*)::int FROM publishing_reviews) AS reviews,
    (SELECT count(*)::int FROM publishing_review_retentions) AS retentions,
    (SELECT count(*)::int FROM publishing_jobs) AS jobs,
    (SELECT count(*)::int FROM publishing_commands) AS commands,
    (SELECT count(*)::int FROM publishing_feed_events) AS "feedEvents",
    (SELECT count(*)::int FROM identity_audit_events) AS audits`);
  return result.rows[0];
}

function expectPrivate(response: Response) {
  expect(response.headers.get("cache-control")).toContain("private");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
}

beforeEach(async () => {
  engine = new PGlite();
  fixture.db = drizzle(engine);
  fixture.clerkUserId = "clerk-owner";
  process.env.APP_ORIGIN = "https://app.example.test";
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('${actorId}','clerk-owner'), ('${memberId}','clerk-member');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}'), ('${foreignWorkspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}'), ('${workspaceId}','${memberId}');
  `);
  await engine.exec(await readFile(accounts, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
  await engine.exec(await readFile(scheduling, "utf8"));
  await engine.exec(await readFile(authors, "utf8"));
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  await engine?.close();
  engine = undefined;
});

describe("bound draft detail read contract", () => {
  it("returns only the five public fields and leaves persisted state unchanged", async () => {
    const draftId = await createDraft(
      "Saved caption",
      "30000000-0000-4000-8000-000000000001",
    );
    const before = await tableCounts();
    const placementBefore = await database().query(
      `SELECT draft_payload,current_revision,updated_at FROM publishing_placements WHERE id='${draftId}'`,
    );

    const first = await draftDetail(readRequest(path(draftId)));
    const second = await draftDetail(readRequest(path(draftId)));

    expect(first.status).toBe(200);
    expectPrivate(first);
    expectPrivate(second);
    const body = (await first.json()) as { data?: Record<string, unknown> };
    expect(body.data).toEqual({
      id: draftId,
      state: "draft",
      revision: 1,
      caption: "Saved caption",
      updatedAt: expect.any(String),
    });
    expect(Object.keys(body.data ?? {}).sort()).toEqual(
      ["caption", "id", "revision", "state", "updatedAt"].sort(),
    );
    expect(await tableCounts()).toEqual(before);
    expect(
      await database().query(
        `SELECT draft_payload,current_revision,updated_at FROM publishing_placements WHERE id='${draftId}'`,
      ),
    ).toEqual(placementBefore);
  });

  it("uses the current snapshot caption and redacts stale payload authority", async () => {
    const draftId = await createDraft(
      "Original",
      "30000000-0000-4000-8000-000000000002",
    );
    await seedCurrentSnapshot(draftId, "Reviewed caption");
    await database().exec(
      `UPDATE publishing_placements SET draft_payload=draft_payload || '{"privateToken":"payload-secret","caption":"stale caption"}' WHERE id='${draftId}'`,
    );
    await database().exec(`
      INSERT INTO publishing_review_retentions(
        workspace_id,placement_id,revision,media_id,creative_version_id,asset_version,expires_at
      ) VALUES (
        '${workspaceId}','${draftId}',1,'20000000-0000-4000-8000-000000000002',
        '20000000-0000-4000-8000-000000000001','asset-v1',now()-interval '1 day'
      );
      INSERT INTO publishing_feed_events(workspace_id,sequence,placement_id,state)
      VALUES ('${workspaceId}',1,'${draftId}','draft');
    `);
    const before = await tableCounts();
    const retentionBefore = await database().query(
      `SELECT workspace_id,placement_id,revision,expires_at,released_at FROM publishing_review_retentions WHERE placement_id='${draftId}'`,
    );
    const feedBefore = await database().query(
      `SELECT workspace_id,sequence,placement_id,state,reason FROM publishing_feed_events WHERE placement_id='${draftId}'`,
    );

    const response = await draftDetail(readRequest(path(draftId)));
    expect(response.status).toBe(200);
    expectPrivate(response);
    const serialized = await response.text();
    const parsed = JSON.parse(serialized) as { data?: Record<string, unknown> };
    expect(parsed.data).toMatchObject({
      id: draftId,
      revision: 1,
      caption: "Reviewed caption",
    });
    expect(Object.keys(parsed.data ?? {}).sort()).toEqual(
      ["caption", "id", "revision", "state", "updatedAt"].sort(),
    );
    expect(serialized).not.toContain("payload-secret");
    expect(serialized).not.toContain("snapshot-secret-digest");
    expect(serialized).not.toContain("stale caption");
    expect(await tableCounts()).toEqual(before);
    expect(
      await database().query(
        `SELECT workspace_id,placement_id,revision,expires_at,released_at FROM publishing_review_retentions WHERE placement_id='${draftId}'`,
      ),
    ).toEqual(retentionBefore);
    expect(
      await database().query(
        `SELECT workspace_id,sequence,placement_id,state,reason FROM publishing_feed_events WHERE placement_id='${draftId}'`,
      ),
    ).toEqual(feedBefore);
  });

  it("fails closed for malformed plain data and missing current snapshot history", async () => {
    const malformed = await createDraft(
      "Bad payload",
      "30000000-0000-4000-8000-000000000003",
    );
    await database().exec(
      `UPDATE publishing_placements SET draft_payload='{"caption":7,"creativeVersionId":null,"mediaId":null}' WHERE id='${malformed}'`,
    );
    const malformedResponse = await draftDetail(readRequest(path(malformed)));
    expect(malformedResponse.status).toBe(409);
    expectPrivate(malformedResponse);
    expect(await malformedResponse.text()).not.toContain("Bad payload");

    const historical = await createDraft(
      "Historical",
      "30000000-0000-4000-8000-000000000004",
    );
    await seedCurrentSnapshot(historical, "Old snapshot");
    await database().exec(
      `UPDATE publishing_placements SET current_revision=2 WHERE id='${historical}'`,
    );
    const unsupportedTimestamp = await createDraft(
      "Timestamp",
      "30000000-0000-4000-8000-000000000008",
    );
    await database().exec(
      `UPDATE publishing_placements SET updated_at='infinity' WHERE id='${unsupportedTimestamp}'`,
    );
    const beforeReads = await tableCounts();

    const historicalResponse = await draftDetail(readRequest(path(historical)));
    expect(historicalResponse.status).toBe(409);
    expectPrivate(historicalResponse);
    expect(await historicalResponse.text()).not.toContain("Old snapshot");

    const timestampResponse = await draftDetail(
      readRequest(path(unsupportedTimestamp)),
    );
    expect(timestampResponse.status).toBe(409);
    expectPrivate(timestampResponse);
    expect(await tableCounts()).toEqual(beforeReads);
  });

  it("reads empty and maximum captions and the maximum stored revision", async () => {
    const empty = await createDraft("", "30000000-0000-4000-8000-000000000005");
    const emptyResponse = await draftDetail(readRequest(path(empty)));
    expect(emptyResponse.status).toBe(200);
    expect((await emptyResponse.json()).data).toMatchObject({ caption: "" });

    const maximumCaption = "é".repeat(5000);
    const maximum = await createDraft(
      maximumCaption,
      "30000000-0000-4000-8000-000000000006",
    );
    await database().exec(
      `UPDATE publishing_placements SET current_revision=2147483647 WHERE id='${maximum}'`,
    );
    const maximumResponse = await draftDetail(readRequest(path(maximum)));
    expect(maximumResponse.status).toBe(200);
    const maximumBody = (await maximumResponse.json()).data;
    expect(maximumBody).toMatchObject({
      revision: 2147483647,
      caption: maximumCaption,
    });
    expect(Object.keys(maximumBody).sort()).toEqual(
      ["caption", "id", "revision", "state", "updatedAt"].sort(),
    );
  });

  it("masks absent, foreign, and revoked targets and validates path IDs", async () => {
    const draftId = await createDraft(
      "Visible to members",
      "30000000-0000-4000-8000-000000000007",
    );
    const absent = await draftDetail(
      readRequest(path("10000000-0000-4000-8000-000000000008")),
    );
    const foreign = await draftDetail(
      readRequest(path(draftId, foreignWorkspaceId)),
    );
    expect(absent.status).toBe(404);
    expect(foreign.status).toBe(404);
    expectPrivate(absent);
    expectPrivate(foreign);

    const malformed = await draftDetail(readRequest(path("not-a-uuid")));
    expect(malformed.status).toBe(400);
    expectPrivate(malformed);

    fixture.clerkUserId = "clerk-member";
    const member = await draftDetail(readRequest(path(draftId)));
    expect(member.status).toBe(200);
    expectPrivate(member);
    await database().exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${memberId}'`,
    );
    const revoked = await draftDetail(readRequest(path(draftId)));
    expect(revoked.status).toBe(404);
    expectPrivate(revoked);

    fixture.clerkUserId = null;
    const anonymous = await draftDetail(readRequest(path(draftId)));
    expect(anonymous.status).toBe(401);
    expectPrivate(anonymous);
  });
});
