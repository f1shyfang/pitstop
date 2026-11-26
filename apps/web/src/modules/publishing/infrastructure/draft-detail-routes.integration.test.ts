import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { createSchedulingService } from "../application/scheduling";
import { applyPublishingSnapshotComponentColumns } from "./component-publication-tables.test-fixture";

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

import {
  GET as draftDetailGet,
  PATCH as draftPatch,
} from "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route";
import { POST as draftsPost } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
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

async function data(response: Response) {
  return (await response.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string };
  };
}

function postDraft(caption: string) {
  return new Request(
    `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
    {
      method: "POST",
      headers: {
        origin: "https://app.example.test",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestKey: "30000000-0000-4000-8000-000000000001",
        caption,
      }),
    },
  );
}

function editDraft(
  path: string,
  requestKey: string,
  expectedRevision: number,
  caption: string,
) {
  return new Request(`https://app.example.test${path}`, {
    method: "PATCH",
    headers: {
      origin: "https://app.example.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ requestKey, expectedRevision, caption }),
  });
}

function schedulingService() {
  const accountId = "10000000-0000-4000-8000-000000000001";
  const creativeVersionId = "20000000-0000-4000-8000-000000000001";
  const mediaId = "20000000-0000-4000-8000-000000000002";
  return createSchedulingService({
    creative: {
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
    },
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
  engine = new PGlite();
  fixture.db = drizzle(engine);
  fixture.clerkUserId = "clerk-owner";
  process.env.APP_ORIGIN = "https://app.example.test";
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('${actorId}','clerk-owner');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}');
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
  await engine?.close();
  engine = undefined;
});

describe("bound saved draft detail", () => {
  it("reloads the current caption and revision after create and PATCH", async () => {
    const created = await draftsPost(postDraft("First caption"));
    expect(created.status).toBe(200);
    const draftId = (await data(created)).data?.id as string;
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;

    const initial = await draftDetailGet(
      new Request(`https://app.example.test${path}`),
    );
    expect(initial.status).toBe(200);
    expect(initial.headers.get("cache-control")).toBe("private, no-store");
    expect(initial.headers.get("vary")).toBe("Cookie");
    expect((await data(initial)).data).toEqual({
      id: draftId,
      state: "draft",
      revision: 1,
      caption: "First caption",
      updatedAt: expect.any(String),
    });

    const edited = await draftPatch(
      editDraft(
        path,
        "30000000-0000-4000-8000-000000000002",
        1,
        "Revised caption",
      ),
    );
    expect(edited.status).toBe(200);

    const reloaded = await draftDetailGet(
      new Request(`https://app.example.test${path}`),
    );
    expect(reloaded.status).toBe(200);
    expect((await data(reloaded)).data).toEqual({
      id: draftId,
      state: "draft",
      revision: 2,
      caption: "Revised caption",
      updatedAt: expect.any(String),
    });
  });

  it("reads the current snapshot after review, confirmation and reschedule", async () => {
    const accountId = "10000000-0000-4000-8000-000000000001";
    await database().exec(`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES ('${accountId}','${workspaceId}','tiktok','review-account','Review account')`);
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
        caption: "Reviewed caption",
        audience: "public",
        disclosures: [],
        providerOptions: {},
        localDateTime: future(60),
        timeZone: "UTC",
      }),
    );
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${reviewed.placementId}`;
    const reviewDetail = await draftDetailGet(
      new Request(`https://app.example.test${path}`),
    );
    expect(reviewDetail.status).toBe(200);
    expect((await data(reviewDetail)).data).toMatchObject({
      id: reviewed.placementId,
      revision: reviewed.revision,
      caption: "Reviewed caption",
    });
    const reviewedEdit = await draftPatch(
      editDraft(
        path,
        "30000000-0000-4000-8000-000000000004",
        reviewed.revision,
        "Cannot edit a snapshot-backed draft",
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
    await withAuthorizedWorkspace((tx, context) =>
      service.reviewReschedule(tx, context, {
        requestKey: "71000000-0000-4000-8000-000000000001",
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
        localDateTime: future(61),
        timeZone: "UTC",
      }),
    );

    const current = await draftDetailGet(
      new Request(`https://app.example.test${path}`),
    );
    expect(current.status).toBe(200);
    expect((await data(current)).data).toMatchObject({
      id: reviewed.placementId,
      state: "draft",
      revision: 2,
      caption: "Reviewed caption",
    });
    const persisted = await database().query<{
      caption: string;
      revision: number;
    }>(
      `SELECT s.caption,p.current_revision AS revision
       FROM publishing_placements p
       JOIN publishing_placement_snapshots s
         ON s.workspace_id=p.workspace_id AND s.placement_id=p.id
        AND s.revision=p.current_revision
       WHERE p.id='${reviewed.placementId}'`,
    );
    expect(persisted.rows).toEqual([
      { caption: "Reviewed caption", revision: 2 },
    ]);
  });

  it("reads a saved caption with job-only history while PATCH remains denied", async () => {
    const created = await draftsPost(
      postDraft("Saved with operational history"),
    );
    const draftId = (await data(created)).data?.id as string;
    await database().exec(`
      INSERT INTO publishing_jobs(workspace_id,placement_id,initiator_user_id,not_before)
      VALUES ('${workspaceId}','${draftId}','${actorId}',now());
    `);
    const path = `/api/publishing/workspaces/${workspaceId}/drafts/${draftId}`;
    const detail = await draftDetailGet(
      new Request(`https://app.example.test${path}`),
    );
    expect(detail.status).toBe(200);
    expect((await data(detail)).data).toMatchObject({
      id: draftId,
      revision: 1,
      caption: "Saved with operational history",
    });
    const denied = await draftPatch(
      editDraft(
        path,
        "30000000-0000-4000-8000-000000000003",
        1,
        "Not editable with job history",
      ),
    );
    expect(denied.status).toBe(409);
  });
});
