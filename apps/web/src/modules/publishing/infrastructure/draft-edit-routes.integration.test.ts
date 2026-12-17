import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { createSchedulingService } from "../application/scheduling";
import { applyPublishingSnapshotComponentColumns } from "./component-publication-tables.test-fixture";

const databases = setupPgliteTestPool();

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-owner",
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: "session-test",
  }),
  currentUser: async () => null,
}));

import { PATCH as draftPatch } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route";
import { POST as draftsPost } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";
import { editDraft } from "../composition";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const requestKey = "30000000-0000-4000-8000-000000000001";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const schedulingMigrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0015_publishing_scheduling.sql",
    import.meta.url,
  ),
);
const authorMigrationPath = fileURLToPath(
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

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: { id: string; state: string; revision: number };
    error?: { code: string };
  };
}

function mutation(path: string, body: unknown) {
  return new Request(`https://app.example.test${path}`, {
    method: "PATCH",
    headers: {
      origin: "https://app.example.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function postCaption(caption: string, key = requestKey) {
  return draftsPost(
    new Request(
      `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
      {
        method: "POST",
        headers: {
          origin: "https://app.example.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ requestKey: key, caption }),
      },
    ),
  );
}
async function createDraft(caption = "Original") {
  const response = await postCaption(caption);
  const body = await responseData(response);
  expect(response.status).toBe(200);
  if (!body.data) throw new Error("Draft creation returned no result.");
  return body.data.id;
}

async function seedSnapshot(draftId: string) {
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
      '10000000-0000-4000-8000-000000000001','tiktok_direct','Reviewed caption','public',
      1,1,now(),'UTC','+00:00','snapshot-digest'
    );
  `);
}

function schedulingService() {
  const accountId = "10000000-0000-4000-8000-000000000001";
  const creativeVersionId = "20000000-0000-4000-8000-000000000001";
  const mediaId = "20000000-0000-4000-8000-000000000002";
  const creative = {
    loadReadyVersion: async () => ({
      workspaceId,
      creativeVersionId,
      mediaId,
      sha256: "a".repeat(64),
      byteLength: 10,
      contentType: "video/mp4" as const,
      sourceRevision: 1,
      mandatoryDisclosures: [],
      disclosurePolicyRevision: 1,
      executionApprovalId: "50000000-0000-4000-8000-000000000001",
      assetVersion: "asset-v1",
      immutableObjectVersion: "object-v1",
      provenance: {
        sourceId: "40000000-0000-4000-8000-000000000001",
        sourceRevision: 1,
        approvalId: "50000000-0000-4000-8000-000000000001",
        approvalDigest: "b".repeat(64),
      },
    }),
    retain: async () => {},
    release: async () => {},
    openMediaRange: async () => ({
      bytes: new Uint8Array(),
      totalBytes: 0,
      checksumSha256: "a".repeat(64),
      contentType: "video/mp4" as const,
    }),
  };
  return createSchedulingService({
    creative,
    accounts: async () => [
      {
        id: accountId,
        provider: "tiktok" as const,
        displayName: "Studio",
        handle: "studio",
        status: "connected" as const,
        grantedScopes: ["video.publish"],
        capabilities: [
          {
            mode: "tiktok_direct" as const,
            available: true,
            reason: "ready" as const,
          },
        ],
        sourceVersion: "connection-v1",
      },
    ],
    campaign: async (_tx, _context, id) => ({
      id,
      version: 1,
      briefId: "60000000-0000-4000-8000-000000000001",
      label: "Campaign",
      accountIds: [accountId],
    }),
    requireEntitlement: async () => ({ decision: "allowed" }),
  });
}

async function withAuthorizedWorkspace<T>(
  run: (tx: AppTx, context: WorkspaceContext) => Promise<T>,
): Promise<T> {
  const db = fixture.db as AppDb | undefined;
  if (!db) throw new Error("Test database is not initialized.");
  return withWorkspaceMutationInDb(
    db,
    await requireActor(),
    workspaceId,
    "member",
    run,
  );
}

beforeEach(async () => {
  engine = await databases.acquire();
  fixture.db = drizzle(engine);
  fixture.clerkUserId = "clerk-owner";
  process.env.APP_ORIGIN = "https://app.example.test";
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('${actorId}','clerk-owner'), ('${memberId}','clerk-member');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}'), ('${otherWorkspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}'), ('${workspaceId}','${memberId}');
  `);
  await engine.exec(await readFile(migrationPath, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
  await engine.exec(await readFile(schedulingMigrationPath, "utf8"));
  await engine.exec(await readFile(authorMigrationPath, "utf8"));
  await applyPublishingSnapshotComponentColumns(engine);
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  if (engine) databases.release(engine);
  engine = undefined;
});

describe("bound caption creations", () => {
  it("preserves the caption creation receipt after later edits and issues a single creation audit", async () => {
    const key = "30000000-0000-4000-8000-0000000000AD";
    const created = await postCaption("Original", key);
    expect(created.status).toBe(200);
    const original = (await responseData(created)).data;
    if (!original) throw new Error("Missing creation result");
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${original.id}`;
    expect(
      (
        await draftPatch(
          mutation(path, {
            requestKey,
            expectedRevision: 1,
            caption: "Revised",
          }),
        )
      ).status,
    ).toBe(200);
    const retried = await postCaption("Original", key.toLowerCase());
    expect(retried.status).toBe(200);
    expect((await responseData(retried)).data).toEqual(original);
    expect((await postCaption("Changed", key)).status).toBe(409);
    expect((await postCaption("Original", requestKey)).status).toBe(409);
    expect(
      (
        await database().query(
          "SELECT current_revision,draft_payload->>'caption' AS caption FROM publishing_placements",
        )
      ).rows,
    ).toEqual([{ current_revision: 2, caption: "Revised" }]);
    expect(
      (
        await database().query(
          "SELECT command_digest,response FROM publishing_commands WHERE command_key=$1",
          [key],
        )
      ).rows,
    ).toEqual([
      {
        command_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        response: original,
      },
    ]);
    expect(
      (
        await database().query(
          "SELECT 1 FROM identity_audit_events WHERE action='publishing.placement.changed'",
        )
      ).rows,
    ).toHaveLength(2);
  });

  it("binds caption creation replay to the current member, workspace and original actor", async () => {
    fixture.clerkUserId = "clerk-member";
    const original = await createDraft();
    fixture.clerkUserId = "clerk-owner";
    expect((await postCaption("Original")).status).toBe(409);
    fixture.clerkUserId = "clerk-member";
    expect((await responseData(await postCaption("Original"))).data?.id).toBe(
      original,
    );
    await database().query(
      "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
      [workspaceId, memberId],
    );
    expect((await postCaption("Original")).status).toBe(404);
    expect(
      (
        await database().query(
          "SELECT 1 FROM identity_audit_events WHERE action='publishing.placement.changed'",
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("rejects an edit reusing the caption creation key", async () => {
    const id = await createDraft();
    const result = await draftPatch(
      mutation(`/api/publishing/workspaces/${workspaceId}/drafts/${id}`, {
        requestKey,
        expectedRevision: 1,
        caption: "Overwrite",
      }),
    );
    expect(result.status).toBe(409);
    expect(
      (
        await database().query(
          "SELECT current_revision FROM publishing_placements",
        )
      ).rows,
    ).toEqual([{ current_revision: 1 }]);
  });

  it.each([
    "DELETE FROM publishing_commands",
    "UPDATE publishing_commands SET response=jsonb_set(response,'{revision}','2')",
    "UPDATE publishing_commands SET response=jsonb_set(response,'{id}',to_jsonb(gen_random_uuid()))",
    "UPDATE publishing_commands SET command_digest=repeat('f',64)",
  ])(
    "refuses contradictory new caption history without repair: %s",
    async (mutation) => {
      await createDraft();
      await database().exec(mutation);
      const before = await database().query(
        "SELECT * FROM publishing_commands",
      );
      expect((await postCaption("Original")).status).toBe(409);
      expect(
        (await database().query("SELECT * FROM publishing_commands")).rows,
      ).toEqual(before.rows);
      expect(
        (
          await database().query(
            "SELECT 1 FROM identity_audit_events WHERE action='publishing.placement.changed'",
          )
        ).rows,
      ).toHaveLength(1);
    },
  );

  it("keeps a legacy actor's original caption key read-only without synthesizing cancellation proof", async () => {
    const payload = {
      caption: "Original",
      creativeVersionId: null,
      mediaId: null,
    };
    const oldDigest = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    const [legacy] = (
      await database().query<{ id: string }>(
        "INSERT INTO publishing_placements(workspace_id,request_key,request_digest,created_by,draft_payload) VALUES($1,$2,$3,$4,$5) RETURNING id",
        [workspaceId, requestKey, oldDigest, actorId, JSON.stringify(payload)],
      )
    ).rows;
    const retried = await postCaption("Original");
    expect(retried.status).toBe(200);
    expect((await responseData(retried)).data).toEqual({
      id: legacy.id,
      state: "draft",
      revision: 1,
    });
    expect((await postCaption("Changed")).status).toBe(409);
    fixture.clerkUserId = "clerk-member";
    expect((await postCaption("Original")).status).toBe(409);
    expect(
      (await database().query("SELECT * FROM publishing_commands")).rows,
    ).toHaveLength(0);
    expect(
      (
        await database().query(
          "SELECT 1 FROM identity_audit_events WHERE action='publishing.placement.changed'",
        )
      ).rows,
    ).toHaveLength(0);
  });

  it("rolls back an uncommitted caption, receipt and audit together and accepts the same retry", async () => {
    await database().exec(
      `CREATE FUNCTION reject_caption_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled draft creation failure'; END $$; CREATE TRIGGER reject_caption_receipt BEFORE INSERT ON publishing_commands FOR EACH ROW EXECUTE FUNCTION reject_caption_receipt();`,
    );
    expect((await postCaption("Original")).status).toBe(500);
    for (const table of [
      "publishing_commands",
      "publishing_placements",
      "identity_audit_events",
    ])
      expect(
        (await database().query(`SELECT 1 FROM ${table}`)).rows,
      ).toHaveLength(0);
    await database().exec(
      "DROP TRIGGER reject_caption_receipt ON publishing_commands; DROP FUNCTION reject_caption_receipt()",
    );
    expect((await postCaption("Original")).status).toBe(200);
    for (const table of [
      "publishing_commands",
      "publishing_placements",
      "identity_audit_events",
    ])
      expect(
        (await database().query(`SELECT 1 FROM ${table}`)).rows,
      ).toHaveLength(1);
  });
});

describe("bound unscheduled draft edits", () => {
  it("edits a member's plain draft and durably replays its exact result", async () => {
    const draftId = await createDraft();
    const original = await database().query(
      `SELECT created_by,request_key,request_digest,created_at FROM publishing_placements WHERE id='${draftId}'`,
    );
    fixture.clerkUserId = "clerk-member";
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const body = {
      requestKey: "30000000-0000-4000-8000-000000000002",
      expectedRevision: 1,
      caption: "Revised caption",
    };

    const edited = await draftPatch(mutation(path, body));
    expect(edited.status).toBe(200);
    const result = (await responseData(edited)).data;
    expect(result).toEqual({ id: draftId, state: "draft", revision: 2 });
    const replay = await draftPatch(mutation(path, body));
    expect(replay.status).toBe(200);
    expect((await responseData(replay)).data).toEqual(result);

    const nextEdit = await draftPatch(
      mutation(path, {
        requestKey: "30000000-0000-4000-8000-000000000006",
        expectedRevision: 2,
        caption: "Another caption",
      }),
    );
    expect(nextEdit.status).toBe(200);
    expect((await responseData(nextEdit)).data).toEqual({
      id: draftId,
      state: "draft",
      revision: 3,
    });
    const historicalReplay = await draftPatch(mutation(path, body));
    expect(historicalReplay.status).toBe(200);
    expect((await responseData(historicalReplay)).data).toEqual(result);

    const saved = await database().query<{
      draft_payload: { caption: string };
      current_revision: number;
    }>(
      `SELECT draft_payload,current_revision FROM publishing_placements WHERE id='${draftId}'`,
    );
    expect(saved.rows).toEqual([
      {
        draft_payload: {
          caption: "Another caption",
          creativeVersionId: null,
          mediaId: null,
        },
        current_revision: 3,
      },
    ]);
    const after = await database().query(
      `SELECT created_by,request_key,request_digest,created_at FROM publishing_placements WHERE id='${draftId}'`,
    );
    expect(after.rows).toEqual(original.rows);
    const receipts = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_commands WHERE workspace_id='${workspaceId}'`,
    );
    const audits = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM identity_audit_events WHERE action='publishing.placement.changed'`,
    );
    expect(receipts.rows[0]?.count).toBe(3);
    expect(audits.rows[0]?.count).toBe(3);
  });

  it("rejects malformed edits and media references without changing the draft", async () => {
    const draftId = await createDraft("Keep me");
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const key = "30000000-0000-4000-8000-000000000003";
    const cases = [
      { requestKey: key, expectedRevision: 1 },
      { requestKey: key, expectedRevision: 1, caption: "x", extra: true },
      {
        requestKey: key,
        expectedRevision: 1,
        caption: "x",
        mediaId: "20000000-0000-4000-8000-000000000001",
      },
      { requestKey: key, expectedRevision: 0, caption: "x" },
      { requestKey: key, expectedRevision: 2_147_483_647, caption: "x" },
    ];
    for (const body of cases) {
      const response = await draftPatch(mutation(path, body));
      expect(response.status).toBe(400);
    }

    const badPath = await draftPatch(
      mutation(`/api/publishing/workspaces/not-a-uuid/drafts/${draftId}`, {
        requestKey: key,
        expectedRevision: 1,
        caption: "x",
      }),
    );
    expect(badPath.status).toBe(400);
    const saved = await database().query<{
      draft_payload: { caption: string };
      current_revision: number;
    }>(
      `SELECT draft_payload,current_revision FROM publishing_placements WHERE id='${draftId}'`,
    );
    expect(saved.rows).toEqual([
      {
        draft_payload: {
          caption: "Keep me",
          creativeVersionId: null,
          mediaId: null,
        },
        current_revision: 1,
      },
    ]);
  });

  it("hides foreign targets and rejects stale commands without writes", async () => {
    const draftId = await createDraft("Keep me");
    const key = "30000000-0000-4000-8000-000000000004";
    const body = { requestKey: key, expectedRevision: 1, caption: "Revised" };
    const foreign = await draftPatch(
      mutation(
        `/api/publishing/workspaces/${otherWorkspaceId}/drafts/${draftId}`,
        body,
      ),
    );
    expect(foreign.status).toBe(404);
    const missing = await draftPatch(
      mutation(
        `/api/publishing/workspaces/${workspaceId}/drafts/10000000-0000-4000-8000-000000000008`,
        body,
      ),
    );
    expect(missing.status).toBe(404);
    const first = await draftPatch(
      mutation(
        `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`,
        body,
      ),
    );
    expect(first.status).toBe(200);
    const stale = await draftPatch(
      mutation(`/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`, {
        ...body,
        requestKey: "30000000-0000-4000-8000-000000000005",
      }),
    );
    expect(stale.status).toBe(409);
    const commands = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_commands WHERE workspace_id='${workspaceId}'`,
    );
    expect(commands.rows[0]?.count).toBe(2);
  });

  it("authorizes before replay and canonicalizes UUIDs for trusted callers", async () => {
    const draftId = await createDraft();
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const body = {
      requestKey: "30000000-0000-4000-8000-000000000007",
      expectedRevision: 1,
      caption: "Member edit",
    };
    fixture.clerkUserId = "clerk-member";
    const edited = await draftPatch(mutation(path, body));
    expect(edited.status).toBe(200);

    fixture.clerkUserId = "clerk-owner";
    const differentActorReplay = await draftPatch(mutation(path, body));
    expect(differentActorReplay.status).toBe(409);
    await database().exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${memberId}'`,
    );
    fixture.clerkUserId = "clerk-member";
    const revokedMemberReplay = await draftPatch(mutation(path, body));
    expect(revokedMemberReplay.status).toBe(404);

    fixture.clerkUserId = "clerk-owner";
    await expect(
      editDraft(workspaceId, draftId, {
        requestKey: "30000000-0000-4000-8000-000000000008",
        expectedRevision: 2,
        caption: "x".repeat(5001),
        creativeVersionId: null,
        mediaId: null,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const uppercaseDraftId = draftId.toUpperCase();
    const uppercaseKey = "30000000-0000-4000-8000-00000000000A";
    const trustedResult = await editDraft(workspaceId, uppercaseDraftId, {
      requestKey: uppercaseKey,
      expectedRevision: 2,
      caption: "Trusted caller",
      creativeVersionId: null,
      mediaId: null,
    });
    expect(trustedResult).toEqual({ id: draftId, state: "draft", revision: 3 });
    const canonicalReplay = await draftPatch(
      mutation(path, {
        requestKey: uppercaseKey.toLowerCase(),
        expectedRevision: 2,
        caption: "Trusted caller",
      }),
    );
    expect(canonicalReplay.status).toBe(200);
    expect((await responseData(canonicalReplay)).data).toEqual(trustedResult);
  });

  it.each([
    ["placement snapshots", async (draftId: string) => seedSnapshot(draftId)],
    [
      "reviews",
      async (draftId: string) => {
        await seedSnapshot(draftId);
        await database().exec(`INSERT INTO publishing_reviews(workspace_id,placement_id,revision,reviewer_id,approved_digest)
          VALUES ('${workspaceId}','${draftId}',1,'${actorId}','review-digest')`);
      },
    ],
    [
      "completed jobs",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_jobs(workspace_id,placement_id,initiator_user_id,status,not_before)
          VALUES ('${workspaceId}','${draftId}','${actorId}','complete',now())`);
      },
    ],
    [
      "released review retentions",
      async (draftId: string) => {
        await seedSnapshot(draftId);
        await database().exec(`INSERT INTO publishing_review_retentions(
          workspace_id,placement_id,revision,media_id,creative_version_id,asset_version,expires_at,released_at
        ) VALUES ('${workspaceId}','${draftId}',1,'20000000-0000-4000-8000-000000000002',
          '20000000-0000-4000-8000-000000000001','asset-v1',now()-interval '1 day',now())`);
      },
    ],
    [
      "completed attempts",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_attempts(workspace_id,placement_id,operation_key,phase,status)
          VALUES ('${workspaceId}','${draftId}','20000000-0000-4000-8000-000000000003','publish','complete')`);
      },
    ],
    [
      "operation headers",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_operation_headers(workspace_id,operation_key,placement_id,binding_digest)
          VALUES ('${workspaceId}','20000000-0000-4000-8000-000000000004','${draftId}','binding')`);
      },
    ],
    [
      "released allowance reservations",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_allowance_reservations(workspace_id,placement_id,account_id,mode,day_key,state)
          VALUES ('${workspaceId}','${draftId}','10000000-0000-4000-8000-000000000001','tiktok_direct','2026-11-04','released')`);
      },
    ],
    [
      "released settlements",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_settlements(workspace_id,placement_id,provider_operation_id,status)
          VALUES ('${workspaceId}','${draftId}','provider-op','released')`);
      },
    ],
    [
      "feed events",
      async (draftId: string) => {
        await database().exec(`INSERT INTO publishing_feed_events(workspace_id,sequence,placement_id,state)
          VALUES ('${workspaceId}',1,'${draftId}','draft')`);
      },
    ],
  ])("rejects drafts with historical %s", async (_category, seed) => {
    const draftId = await createDraft("Retained");
    await seed(draftId);
    const response = await draftPatch(
      mutation(`/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`, {
        requestKey: "30000000-0000-4000-8000-000000000009",
        expectedRevision: 1,
        caption: "Must not overwrite history",
      }),
    );
    expect(response.status).toBe(409);
    const placement = await database().query<{
      draft_payload: { caption: string };
      current_revision: number;
    }>(
      `SELECT draft_payload,current_revision FROM publishing_placements WHERE id='${draftId}'`,
    );
    expect(placement.rows).toEqual([
      {
        draft_payload: {
          caption: "Retained",
          creativeVersionId: null,
          mediaId: null,
        },
        current_revision: 1,
      },
    ]);
    const receipt = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_commands WHERE workspace_id='${workspaceId}'`,
    );
    expect(receipt.rows[0]?.count).toBe(1);
  });

  it("rejects ambiguous stored payloads and drafts with a reason", async () => {
    const draftId = await createDraft("Protected");
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const request = (requestKey: string) =>
      mutation(path, { requestKey, expectedRevision: 1, caption: "Overwrite" });
    await database().exec(
      `UPDATE publishing_placements SET draft_payload=draft_payload || '{"legacy":true}' WHERE id='${draftId}'`,
    );
    expect(
      (await draftPatch(request("30000000-0000-4000-8000-00000000000B")))
        .status,
    ).toBe(409);
    await database().exec(
      `UPDATE publishing_placements SET draft_payload='{"caption":"Protected","creativeVersionId":null,"mediaId":null}',reason='reschedule' WHERE id='${draftId}'`,
    );
    expect(
      (await draftPatch(request("30000000-0000-4000-8000-00000000000C")))
        .status,
    ).toBe(409);
    const commands = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_commands WHERE workspace_id='${workspaceId}'`,
    );
    expect(commands.rows[0]?.count).toBe(1);
  });

  it("rolls back a caption update when the audit write fails, then accepts a retry", async () => {
    const draftId = await createDraft("Before failure");
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const body = {
      requestKey: "30000000-0000-4000-8000-00000000000D",
      expectedRevision: 1,
      caption: "After retry",
    };
    await database().exec(`
      CREATE FUNCTION reject_draft_edit_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'publishing.placement.changed' AND NEW.metadata->>'state' = 'draft' THEN
          RAISE EXCEPTION 'injected draft edit audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_draft_edit_audit BEFORE INSERT ON identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION reject_draft_edit_audit();
    `);
    const failed = await draftPatch(mutation(path, body));
    expect(failed.status).toBe(500);
    const rolledBack = await database().query<{
      draft_payload: { caption: string };
      current_revision: number;
    }>(
      `SELECT draft_payload,current_revision FROM publishing_placements WHERE id='${draftId}'`,
    );
    expect(rolledBack.rows).toEqual([
      {
        draft_payload: {
          caption: "Before failure",
          creativeVersionId: null,
          mediaId: null,
        },
        current_revision: 1,
      },
    ]);
    const missingReceipt = await database().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_commands WHERE workspace_id='${workspaceId}'`,
    );
    expect(missingReceipt.rows[0]?.count).toBe(1);
    await database().exec(
      `DROP TRIGGER reject_draft_edit_audit ON identity_audit_events; DROP FUNCTION reject_draft_edit_audit()`,
    );
    const retried = await draftPatch(mutation(path, body));
    expect(retried.status).toBe(200);
    expect((await responseData(retried)).data).toEqual({
      id: draftId,
      state: "draft",
      revision: 2,
    });
  });

  it("rejects actual reviewed and pending reschedule drafts without changing history", async () => {
    fixture.clerkUserId = "clerk-owner";
    const accountId = "10000000-0000-4000-8000-000000000001";
    await database().exec(`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES ('${accountId}','${workspaceId}','tiktok','scheduled-subject','Scheduled account')`);
    const service = schedulingService();
    const future = (days: number) =>
      new Date(Date.now() + days * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 16);
    const reviewed = await withAuthorizedWorkspace((tx, context) =>
      service.review(tx, context, {
        requestKey: "70000000-0000-4000-8000-000000000001",
        creativeVersionId: "20000000-0000-4000-8000-000000000001",
        mediaId: "20000000-0000-4000-8000-000000000002",
        assetVersion: "asset-v1",
        campaignId: null,
        accountId,
        mode: "tiktok_direct",
        caption: "Actual reviewed placement",
        audience: "public",
        disclosures: [],
        providerOptions: {},
        localDateTime: future(60),
        timeZone: "UTC",
      }),
    );
    const reviewedEdit = await draftPatch(
      mutation(
        `/api/publishing/workspaces/${workspaceId}/drafts/${reviewed.placementId}`,
        {
          requestKey: "30000000-0000-4000-8000-00000000000E",
          expectedRevision: 1,
          caption: "Must not rewrite a reviewed placement",
        },
      ),
    );
    expect(reviewedEdit.status).toBe(409);

    await withAuthorizedWorkspace((tx, context) =>
      service.confirm(tx, context, {
        requestKey: "80000000-0000-4000-8000-000000000001",
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
        reviewDigest: reviewed.digest,
      }),
    );
    const pending = await withAuthorizedWorkspace((tx, context) =>
      service.reviewReschedule(tx, context, {
        requestKey: "71000000-0000-4000-8000-000000000001",
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
        localDateTime: future(61),
        timeZone: "UTC",
      }),
    );
    expect(pending).toMatchObject({ state: "draft", revision: 2 });
    const readHistory = async () =>
      database().query(`
        SELECT p.state,p.reason,p.current_revision,p.draft_payload,
          (SELECT json_agg(to_jsonb(s) ORDER BY s.revision) FROM publishing_placement_snapshots s WHERE s.workspace_id=p.workspace_id AND s.placement_id=p.id) AS snapshots,
          (SELECT json_agg(to_jsonb(r) ORDER BY r.revision) FROM publishing_reviews r WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id) AS reviews,
          (SELECT json_agg(to_jsonb(j) ORDER BY j.id) FROM publishing_jobs j WHERE j.workspace_id=p.workspace_id AND j.placement_id=p.id) AS jobs,
          (SELECT json_agg(to_jsonb(h) ORDER BY h.revision) FROM publishing_review_retentions h WHERE h.workspace_id=p.workspace_id AND h.placement_id=p.id) AS retentions
        FROM publishing_placements p WHERE p.workspace_id='${workspaceId}' AND p.id='${reviewed.placementId}'
      `);
    const before = await readHistory();
    const pendingEdit = await draftPatch(
      mutation(
        `/api/publishing/workspaces/${workspaceId}/drafts/${reviewed.placementId}`,
        {
          requestKey: "30000000-0000-4000-8000-00000000000F",
          expectedRevision: 2,
          caption: "Must not rewrite a reschedule review",
        },
      ),
    );
    expect(pendingEdit.status).toBe(409);
    const after = await readHistory();
    expect(after.rows).toEqual(before.rows);
  });
});
