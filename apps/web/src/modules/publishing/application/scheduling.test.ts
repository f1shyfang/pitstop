import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import * as schema from "../infrastructure/schema";
import type { PlacementReviewRequest } from "../scheduling-contracts";
import type { CreativePort, CreativeReadyMedia } from "./ports";
import { createSchedulingService, expirePlacementReviews } from "./scheduling";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const authorId = "00000000-0000-4000-8000-000000000002";
const otherAuthorId = "00000000-0000-4000-8000-000000000003";
const accountId = "10000000-0000-4000-8000-000000000001";
const creativeVersionId = "20000000-0000-4000-8000-000000000001";
const mediaId = "30000000-0000-4000-8000-000000000001";
const sourceId = "40000000-0000-4000-8000-000000000001";
const approvalId = "50000000-0000-4000-8000-000000000001";
const migrationPaths = [
  "../../../../drizzle/0007_publishing.sql",
  "../../../../drizzle/0015_publishing_scheduling.sql",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));
const openDatabases: PGlite[] = [];

const context = (userId = authorId, wid = workspaceId) =>
  ({
    workspaceId: wid,
    actor: { userId, kind: "user" },
    role: "owner",
  }) as never;

async function createDatabase() {
  const client = new PGlite();
  openDatabases.push(client);
  await client.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_audit_events(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
      actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL,
      target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO users VALUES ('${authorId}'), ('${otherAuthorId}');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${authorId}'), ('${otherWorkspaceId}','${otherAuthorId}');
  `);
  for (const path of migrationPaths)
    await client.exec(await readFile(path, "utf8"));
  await client.query(
    `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
     VALUES ($1,$2,'tiktok','synthetic-account','Studio account')`,
    [accountId, workspaceId],
  );
  return { client, db: drizzle(client, { schema }) };
}

afterEach(async () => {
  await Promise.all(openDatabases.splice(0).map((client) => client.close()));
});

const readyMedia: CreativeReadyMedia = {
  workspaceId,
  creativeVersionId,
  mediaId,
  sha256: "a".repeat(64),
  byteLength: 123456,
  contentType: "video/mp4",
  sourceRevision: 7,
  mandatoryDisclosures: ["synthetic-media"],
  disclosurePolicyRevision: 3,
  executionApprovalId: approvalId,
  assetVersion: "asset-v7",
  immutableObjectVersion: "object-version-7",
  provenance: {
    sourceId,
    sourceRevision: 7,
    approvalId,
    approvalDigest: "b".repeat(64),
  },
};

function setup(
  options: {
    media?: CreativeReadyMedia;
    accountSourceVersion?: string;
    campaignVersion?: number;
    campaignBriefId?: string;
    entitlementError?: Error | null;
    retainError?: Error | null;
    retainDelayMs?: number;
  } = {},
) {
  const creative: CreativePort = {
    loadReadyVersion: vi.fn(async () => options.media ?? readyMedia),
    retain: vi.fn(async () => {
      if (options.retainDelayMs) {
        await new Promise((resolve) =>
          setTimeout(resolve, options.retainDelayMs),
        );
      }
      if (options.retainError) throw options.retainError;
    }),
    release: vi.fn(async () => undefined),
    openMediaRange: vi.fn(async () => ({
      bytes: new Uint8Array(),
      totalBytes: 0,
      checksumSha256: "a".repeat(64),
      contentType: "video/mp4" as const,
    })),
  };
  const account = {
    id: accountId,
    provider: "tiktok" as const,
    displayName: "Studio account",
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
    sourceVersion: options.accountSourceVersion ?? "connection-r4",
  };
  const service = createSchedulingService({
    creative,
    accounts: async () => [account],
    campaign: async (_tx, _context, id) => ({
      id,
      version: options.campaignVersion ?? 4,
      briefId:
        options.campaignBriefId ?? "60000000-0000-4000-8000-000000000001",
      label: "Approved campaign",
      accountIds: [accountId],
    }),
    requireEntitlement: async () => {
      if (options.entitlementError) throw options.entitlementError;
      return { decision: "allowed" };
    },
  });
  return { service, creative };
}

function reviewInput(
  overrides: Partial<PlacementReviewRequest> = {},
): PlacementReviewRequest {
  const futureUtcMinute = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
  return {
    requestKey: "70000000-0000-4000-8000-000000000001",
    creativeVersionId,
    mediaId,
    assetVersion: "asset-v7",
    campaignId: null,
    accountId,
    mode: "tiktok_direct",
    caption: "A reviewed synthetic clip",
    audience: "public",
    disclosures: ["synthetic-media"],
    providerOptions: { disableComments: true },
    localDateTime: futureUtcMinute,
    timeZone: "UTC",
    ...overrides,
  };
}

async function review(
  db: Awaited<ReturnType<typeof createDatabase>>["db"],
  service: ReturnType<typeof createSchedulingService>,
  input = reviewInput(),
  ctx = context(),
) {
  return db.transaction((tx) =>
    service.review(tx as unknown as AppTx, ctx, input),
  );
}

async function confirm(
  db: Awaited<ReturnType<typeof createDatabase>>["db"],
  service: ReturnType<typeof createSchedulingService>,
  reviewed: Awaited<ReturnType<typeof review>>,
  requestKey = "80000000-0000-4000-8000-000000000001",
  ctx = context(),
) {
  return db.transaction((tx) =>
    service.confirm(tx as unknown as AppTx, ctx, {
      requestKey,
      placementId: reviewed.placementId,
      expectedRevision: reviewed.revision,
      reviewDigest: reviewed.digest,
    }),
  );
}

describe("Scheduling review and confirmation on real PostgreSQL semantics (PGlite)", () => {
  it("confirms the immutable reviewed snapshot once and promotes temporary media retention", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const input = reviewInput();
    const reviewed = await review(db, service, input);

    expect(reviewed.snapshot).toMatchObject({
      mediaId,
      assetVersion: "asset-v7",
      immutableObjectVersion: "object-version-7",
      executionApprovalId: approvalId,
      provenanceSourceId: sourceId,
      accountSourceVersion: "connection-r4",
      disclosures: ["synthetic-media"],
    });
    expect(reviewed.digest).toMatch(/^[a-f0-9]{64}$/);
    const replayedReview = await review(db, service, input);
    expect(replayedReview).toEqual(reviewed);

    const result = await confirm(db, service, reviewed);
    expect(result).toMatchObject({
      placementId: reviewed.placementId,
      revision: 1,
      state: "scheduled",
      scheduledAt: reviewed.snapshot.scheduledAt,
    });
    expect(creative.retain).toHaveBeenCalledTimes(1);
    expect(creative.retain).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "user" }),
      expect.objectContaining({
        placementId: reviewed.placementId,
        revision: 1,
        assetId: mediaId,
        assetVersion: "asset-v7",
      }),
    );

    const repeated = await confirm(db, service, reviewed);
    expect(repeated).toEqual(result);
    await expect(
      confirm(db, service, reviewed, "80000000-0000-4000-8000-000000000002"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const state = await client.query<{
      state: string;
      jobs: number;
      reviews: number;
      released_at: Date | null;
      approved_digest: string | null;
    }>(
      `
      SELECT p.state, count(DISTINCT j.id)::int AS jobs,
        count(DISTINCT r.revision)::int AS reviews,
        h.released_at, p.approved_digest
      FROM publishing_placements p
      JOIN publishing_review_retentions h ON h.workspace_id=p.workspace_id AND h.placement_id=p.id
      LEFT JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
      LEFT JOIN publishing_reviews r ON r.workspace_id=p.workspace_id AND r.placement_id=p.id
      WHERE p.id=$1 GROUP BY p.state,h.released_at,p.approved_digest
    `,
      [reviewed.placementId],
    );
    expect(state.rows[0]).toMatchObject({
      state: "scheduled",
      jobs: 1,
      reviews: 1,
      approved_digest: reviewed.digest,
    });
    expect(state.rows[0]?.released_at).toBeInstanceOf(Date);
  });

  it("rejects replaying a command key with different intent", async () => {
    const { db } = await createDatabase();
    const { service } = setup();
    const first = reviewInput();
    await review(db, service, first);
    await expect(
      review(db, service, { ...first, caption: "Changed intent" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it.each([
    ["account source fingerprint", { accountSourceVersion: "connection-r5" }],
    ["campaign version", { campaignVersion: 5 }],
    [
      "campaign brief provenance",
      { campaignBriefId: "60000000-0000-4000-8000-000000000099" },
    ],
    [
      "source provenance",
      {
        media: {
          ...readyMedia,
          provenance: {
            ...readyMedia.provenance,
            sourceId: "40000000-0000-4000-8000-000000000099",
          },
        },
      },
    ],
    [
      "immutable storage version",
      { media: { ...readyMedia, immutableObjectVersion: "object-version-8" } },
    ],
    [
      "disclosure policy",
      { media: { ...readyMedia, disclosurePolicyRevision: 4 } },
    ],
  ] as const)(
    "requires a fresh review when %s changes after review",
    async (_label, dependencyChange) => {
      const { db } = await createDatabase();
      const { service } = setup();
      const reviewed = await review(
        db,
        service,
        reviewInput({ campaignId: "60000000-0000-4000-8000-000000000001" }),
      );
      const changedSetup = setup(
        dependencyChange as Parameters<typeof setup>[0],
      );
      await expect(
        confirm(db, changedSetup.service, reviewed),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );

  it("checks entitlement again at confirmation and leaves a failed confirmation unapproved", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    const denied = setup({
      entitlementError: Object.assign(new Error("No publishing capacity"), {
        code: "FORBIDDEN",
      }),
    });
    await expect(confirm(db, denied.service, reviewed)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      review(
        db,
        denied.service,
        reviewInput({ requestKey: "70000000-0000-4000-8000-000000000002" }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const result = await client.query<{
      state: string;
      reviews: number;
      jobs: number;
    }>(
      `
      SELECT p.state, (SELECT count(*)::int FROM publishing_reviews r WHERE r.placement_id=p.id) reviews,
        (SELECT count(*)::int FROM publishing_jobs j WHERE j.placement_id=p.id) jobs
      FROM publishing_placements p WHERE p.id=$1
    `,
      [reviewed.placementId],
    );
    expect(result.rows[0]).toEqual({ state: "draft", reviews: 0, jobs: 0 });
  });

  it("expires the temporary review lease and refuses confirmation after its deadline", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()-interval '1 second' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await client.query(
      "UPDATE publishing_review_retentions SET expires_at=clock_timestamp()-interval '1 second' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await db.transaction((tx) =>
      expirePlacementReviews(tx as unknown as AppTx, workspaceId),
    );
    await expect(confirm(db, service, reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(creative.retain).not.toHaveBeenCalled();
    const lease = await client.query<{ released_at: Date | null }>(
      "SELECT released_at FROM publishing_review_retentions WHERE placement_id=$1",
      [reviewed.placementId],
    );
    expect(lease.rows[0]?.released_at).toBeInstanceOf(Date);
  });

  it("rejects a changed snapshot even when the caller supplies the original review digest", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await client.query(
      "UPDATE publishing_placement_snapshots SET caption='tampered after review' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await expect(confirm(db, service, reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(creative.retain).not.toHaveBeenCalled();
  });

  it("rechecks review expiry after a slow Creative retention promotion before creating a job", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()+interval '500 milliseconds' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await client.query(
      "UPDATE publishing_review_retentions SET expires_at=clock_timestamp()+interval '500 milliseconds' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    const slowCreative = setup({ retainDelayMs: 700 });
    await expect(
      confirm(db, slowCreative.service, reviewed),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const state = await client.query<{
      state: string;
      reviews: number;
      jobs: number;
      released_at: Date | null;
    }>(
      `
      SELECT p.state,
        (SELECT count(*)::int FROM publishing_reviews r WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id) reviews,
        (SELECT count(*)::int FROM publishing_jobs j WHERE j.workspace_id=p.workspace_id AND j.placement_id=p.id) jobs,
        h.released_at
      FROM publishing_placements p
      JOIN publishing_review_retentions h ON h.workspace_id=p.workspace_id AND h.placement_id=p.id
      WHERE p.id=$1
    `,
      [reviewed.placementId],
    );
    expect(state.rows[0]).toEqual({
      state: "draft",
      reviews: 0,
      jobs: 0,
      released_at: null,
    });
  });

  it("rolls back review approval and job writes if Creative retention promotion fails", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    const failure = new Error("retention lease promotion failed");
    const failing = setup({ retainError: failure });
    await expect(confirm(db, failing.service, reviewed)).rejects.toBe(failure);
    const state = await client.query<{
      state: string;
      approved_digest: string | null;
      reviews: number;
      jobs: number;
      released_at: Date | null;
    }>(
      `
      SELECT p.state, p.approved_digest,
        (SELECT count(*)::int FROM publishing_reviews r WHERE r.placement_id=p.id) reviews,
        (SELECT count(*)::int FROM publishing_jobs j WHERE j.placement_id=p.id) jobs,
        h.released_at
      FROM publishing_placements p JOIN publishing_review_retentions h ON h.workspace_id=p.workspace_id AND h.placement_id=p.id
      WHERE p.id=$1
    `,
      [reviewed.placementId],
    );
    expect(state.rows[0]).toEqual({
      state: "draft",
      approved_digest: null,
      reviews: 0,
      jobs: 0,
      released_at: null,
    });
  });

  it("rejects a foreign workspace and a non-author confirmation", async () => {
    const { db } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await expect(
      confirm(
        db,
        service,
        reviewed,
        "80000000-0000-4000-8000-000000000001",
        context(authorId, otherWorkspaceId),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      confirm(
        db,
        service,
        reviewed,
        "80000000-0000-4000-8000-000000000002",
        context(otherAuthorId),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
