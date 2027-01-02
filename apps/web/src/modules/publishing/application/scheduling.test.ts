import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { snapshotDigest } from "../domain/approval";
import {
  applyPublishingPostComponentTables,
  applyPublishingSnapshotComponentColumns,
} from "../infrastructure/component-publication-tables.test-fixture";
import * as schema from "../infrastructure/schema";
import type {
  PlacementCancelRequest,
  PlacementRescheduleReviewRequest,
  PlacementReviewRequest,
} from "../scheduling-contracts";
import { createLinkedDraft, editLinkedDraft } from "./linked-drafts";
import type { CreativePort, CreativeReadyMedia } from "./ports";
import {
  createSchedulingService,
  expirePlacementReviews,
  type SchedulingDependencies,
  toSnapshot,
} from "./scheduling";

const databases = setupPgliteTestPool();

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
  "../../../../drizzle/0016_publishing_review_authors.sql",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

const context = (userId = authorId, wid = workspaceId) =>
  ({
    workspaceId: wid,
    actor: { userId, kind: "user" },
    role: "owner",
  }) as never;

async function createDatabase() {
  const client = await databases.acquire();
  await client.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_audit_events(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
      actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL,
      target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE creative_distribution_retentions(
      workspace_id uuid NOT NULL, placement_id uuid NOT NULL,
      placement_revision integer NOT NULL, media_id uuid NOT NULL,
      media_version integer NOT NULL, released_at timestamptz
    );
    INSERT INTO users VALUES ('${authorId}'), ('${otherAuthorId}');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${authorId}'), ('${otherWorkspaceId}','${otherAuthorId}');
  `);
  for (const path of migrationPaths)
    await client.exec(await readFile(path, "utf8"));
  await applyPublishingConnectionComponentColumns(client);
  await applyPublishingPostComponentTables(client);
  await applyPublishingSnapshotComponentColumns(client);
  await client.query(
    `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
     VALUES ($1,$2,'tiktok','synthetic-account','Studio account')`,
    [accountId, workspaceId],
  );
  return { client, db: drizzle(client, { schema }) };
}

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

// PGlite reads Date.now() for clock_timestamp(). Advance it inside the
// dependency being tested so setup time cannot consume the expiry window.
function pinDatabaseClock() {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => clock.mockRestore());
  return (elapsedMs: number) => clock.mockReturnValue(start + elapsedMs);
}

function setup(
  options: {
    media?: CreativeReadyMedia;
    accountSourceVersion?: string;
    campaignVersion?: number;
    campaignBriefId?: string;
    entitlementError?: Error | null;
    retainError?: Error | null;
    releaseError?: Error | null;
    releaseDelayMs?: number;
    campaignAccountIds?: string[];
    reviewExpiry?: Date;
  } = {},
  overrides: Partial<SchedulingDependencies> = {},
) {
  const creative: CreativePort = {
    loadReadyVersion: vi.fn(async () => options.media ?? readyMedia),
    retain: vi.fn(async () => {
      if (options.retainError) throw options.retainError;
    }),
    release: vi.fn(async () => {
      if (options.releaseDelayMs) {
        await new Promise((resolve) =>
          setTimeout(resolve, options.releaseDelayMs),
        );
      }
      if (options.releaseError) throw options.releaseError;
    }),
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
    ...(options.reviewExpiry
      ? { reviewExpiry: () => new Date(options.reviewExpiry ?? 0) }
      : {}),
    accounts: async () => [account],
    campaign: async (_tx, _context, id) => ({
      id,
      version: options.campaignVersion ?? 4,
      briefId:
        options.campaignBriefId ?? "60000000-0000-4000-8000-000000000001",
      label: "Approved campaign",
      accountIds: options.campaignAccountIds ?? [accountId],
    }),
    requireEntitlement: async () => {
      if (options.entitlementError) throw options.entitlementError;
      return { decision: "allowed" };
    },
    ...overrides,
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

function rescheduleInput(
  reviewed: Awaited<ReturnType<typeof review>>,
  overrides: Partial<PlacementRescheduleReviewRequest> = {},
): PlacementRescheduleReviewRequest {
  const futureUtcMinute = new Date(Date.now() + 61 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
  return {
    requestKey: "71000000-0000-4000-8000-000000000001",
    placementId: reviewed.placementId,
    expectedRevision: reviewed.revision,
    localDateTime: futureUtcMinute,
    timeZone: "UTC",
    ...overrides,
  };
}

async function reschedule(
  db: Awaited<ReturnType<typeof createDatabase>>["db"],
  service: ReturnType<typeof createSchedulingService>,
  reviewed: Awaited<ReturnType<typeof review>>,
  input = rescheduleInput(reviewed),
  ctx = context(),
) {
  const command = Reflect.get(service, "reviewReschedule");
  if (typeof command !== "function")
    throw new Error("Scheduling service has no reschedule review command.");
  return db.transaction((tx) => command(tx as unknown as AppTx, ctx, input));
}

async function cancel(
  db: Awaited<ReturnType<typeof createDatabase>>["db"],
  service: ReturnType<typeof createSchedulingService>,
  reviewed: Awaited<ReturnType<typeof review>>,
  input: Partial<PlacementCancelRequest> = {},
  ctx = context(),
) {
  return db.transaction((tx) =>
    service.cancel(tx as unknown as AppTx, ctx, {
      requestKey: "90000000-0000-4000-8000-000000000001",
      placementId: reviewed.placementId,
      expectedRevision: reviewed.revision,
      ...input,
    }),
  );
}

describe("Scheduling review and confirmation on real PostgreSQL semantics (PGlite)", () => {
  it("reschedules a confirmed placement into a fresh unapproved revision and retires its job", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const request = rescheduleInput(reviewed);
    const revised = await reschedule(db, service, reviewed, request);
    expect(revised).toMatchObject({
      placementId: reviewed.placementId,
      revision: 2,
      state: "draft",
      snapshot: {
        caption: reviewed.snapshot.caption,
        accountId,
        scheduledAt: expect.not.stringMatching(reviewed.snapshot.scheduledAt),
      },
    });
    expect(creative.release).toHaveBeenCalledTimes(1);
    const state = await client.query<{
      placement_state: string;
      current_revision: number;
      approved_digest: string | null;
      creator: string;
      review_author: string;
      jobs: Array<{
        status: string;
        reason: string;
        attempts: number;
        fence: number;
      }>;
      approvals: number;
      review_holds: number;
      active_holds: number;
    }>(
      `SELECT p.state placement_state,p.current_revision,p.approved_digest,p.created_by::text creator,
        s.review_author_user_id::text review_author,
        (SELECT json_agg(json_build_object('status',j.status,'reason',j.reason,'attempts',j.attempts,'fence',j.fence)) FROM publishing_jobs j WHERE j.placement_id=p.id) jobs,
        (SELECT count(*)::int FROM publishing_reviews r WHERE r.placement_id=p.id) approvals,
        (SELECT count(*)::int FROM publishing_review_retentions h WHERE h.placement_id=p.id) review_holds,
        (SELECT count(*)::int FROM publishing_review_retentions h WHERE h.placement_id=p.id AND h.released_at IS NULL) active_holds
       FROM publishing_placements p JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=2
       WHERE p.id=$1`,
      [reviewed.placementId],
    );
    expect(state.rows[0]).toMatchObject({
      placement_state: "draft",
      current_revision: 2,
      approved_digest: null,
      creator: authorId,
      review_author: authorId,
      jobs: [
        {
          status: "complete",
          reason: "rescheduled_before_claim",
          attempts: 0,
          fence: 0,
        },
      ],
      approvals: 1,
      review_holds: 2,
      active_holds: 1,
    });
    expect(await reschedule(db, service, reviewed, request)).toEqual(revised);
  });

  it("binds a new reviewer to the revision while preserving original attribution", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const request = rescheduleInput(reviewed, {
      requestKey: "71000000-0000-4000-8000-000000000002",
    });
    const revised = await reschedule(
      db,
      service,
      reviewed,
      request,
      context(otherAuthorId),
    );
    const authors = await client.query<{
      created_by: string;
      review_author_user_id: string;
    }>(
      `SELECT p.created_by::text,s.review_author_user_id::text
       FROM publishing_placements p JOIN publishing_placement_snapshots s
         ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=2
       WHERE p.id=$1`,
      [reviewed.placementId],
    );
    expect(authors.rows[0]).toEqual({
      created_by: authorId,
      review_author_user_id: otherAuthorId,
    });
    await expect(
      confirm(
        db,
        service,
        revised,
        "80000000-0000-4000-8000-000000000002",
        context(authorId),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      reschedule(db, service, reviewed, request, context(authorId)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      confirm(
        db,
        service,
        revised,
        "80000000-0000-4000-8000-000000000003",
        context(otherAuthorId),
      ),
    ).resolves.toMatchObject({ state: "scheduled", revision: 2 });
  });

  it("uses populated revision-one author before legacy creator fallback", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_author_user_id=$2 WHERE placement_id=$1 AND revision=1",
      [reviewed.placementId, otherAuthorId],
    );
    await expect(confirm(db, service, reviewed)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      confirm(
        db,
        service,
        reviewed,
        "80000000-0000-4000-8000-000000000002",
        context(otherAuthorId),
      ),
    ).resolves.toMatchObject({ state: "scheduled" });
  });

  it("allows the creator fallback only for a null revision-one author", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_author_user_id=NULL WHERE placement_id=$1 AND revision=1",
      [reviewed.placementId],
    );
    await expect(confirm(db, service, reviewed)).resolves.toMatchObject({
      state: "scheduled",
    });
  });

  it("fails closed when a higher revision has no stored author", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const revised = await reschedule(
      db,
      service,
      reviewed,
      undefined,
      context(otherAuthorId),
    );
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_author_user_id=NULL WHERE placement_id=$1 AND revision=2",
      [reviewed.placementId],
    );
    await expect(
      confirm(
        db,
        service,
        revised,
        "80000000-0000-4000-8000-000000000002",
        context(authorId),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      reschedule(
        db,
        service,
        revised,
        {
          ...rescheduleInput(revised),
          requestKey: "71000000-0000-4000-8000-000000000003",
          expectedRevision: 2,
        },
        context(otherAuthorId),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refreshes an expired pending review, then cancels without durable release", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const first = await reschedule(db, service, reviewed);
    await client.query(
      `UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()-interval '1 second'
       WHERE placement_id=$1 AND revision=2`,
      [reviewed.placementId],
    );
    await client.query(
      `UPDATE publishing_review_retentions SET expires_at=clock_timestamp()-interval '1 second'
       WHERE placement_id=$1 AND revision=2`,
      [reviewed.placementId],
    );
    await db.transaction((tx) =>
      expirePlacementReviews(tx as unknown as AppTx, workspaceId),
    );
    await expect(
      confirm(db, service, first, "80000000-0000-4000-8000-000000000002"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const refreshed = await reschedule(db, service, first, {
      ...rescheduleInput(first),
      requestKey: "71000000-0000-4000-8000-000000000003",
      expectedRevision: 2,
    });
    expect(refreshed).toMatchObject({ revision: 3, state: "draft" });
    expect(await cancel(db, service, refreshed)).toMatchObject({
      state: "cancelled",
      revision: 3,
    });
    expect(creative.release).toHaveBeenCalledTimes(1);
    const retentions = await client.query<{
      revision: number;
      released_at: Date | null;
    }>(
      "SELECT revision,released_at FROM publishing_review_retentions WHERE placement_id=$1 ORDER BY revision",
      [reviewed.placementId],
    );
    expect(retentions.rows.map((row) => row.revision)).toEqual([1, 2, 3]);
    expect(retentions.rows.every((row) => row.released_at)).toBe(true);
  });

  it("supports repeated scheduled revisions and cancellation of the latest one", async () => {
    const { db } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const revision2 = await reschedule(db, service, reviewed);
    await confirm(
      db,
      service,
      revision2,
      "80000000-0000-4000-8000-000000000002",
    );
    const revision3 = await reschedule(db, service, revision2, {
      ...rescheduleInput(revision2),
      requestKey: "71000000-0000-4000-8000-000000000004",
      expectedRevision: 2,
    });
    await confirm(
      db,
      service,
      revision3,
      "80000000-0000-4000-8000-000000000003",
    );
    expect(await cancel(db, service, revision3)).toMatchObject({
      revision: 3,
      state: "cancelled",
    });
    expect(creative.release).toHaveBeenCalledTimes(3);
  });

  it("rolls job retirement back when durable retention release fails", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const failure = new Error("distribution retention release failed");
    const failing = setup({ releaseError: failure });
    await expect(reschedule(db, failing.service, reviewed)).rejects.toBe(
      failure,
    );
    const result = await client.query<{
      state: string;
      revision: number;
      job_status: string;
      job_reason: string | null;
      commands: number;
      holds: number;
    }>(
      `SELECT p.state,p.current_revision revision,j.status job_status,j.reason job_reason,
        (SELECT count(*)::int FROM publishing_commands c WHERE c.command_key=$2) commands,
        (SELECT count(*)::int FROM publishing_review_retentions h WHERE h.placement_id=p.id) holds
       FROM publishing_placements p JOIN publishing_jobs j ON j.placement_id=p.id WHERE p.id=$1`,
      [reviewed.placementId, "71000000-0000-4000-8000-000000000001"],
    );
    expect(result.rows[0]).toEqual({
      state: "scheduled",
      revision: 1,
      job_status: "ready",
      job_reason: null,
      commands: 0,
      holds: 1,
    });
  });

  it("anchors the new review expiry after a slow distribution release", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup({ releaseDelayMs: 700 });
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const releaseFinished = Date.now() + 700;
    const revised = await reschedule(db, service, reviewed);
    const [hold] = await client
      .query<{ expires_at: Date }>(
        "SELECT expires_at FROM publishing_review_retentions WHERE placement_id=$1 AND revision=2",
        [reviewed.placementId],
      )
      .then((result) => result.rows);
    expect(hold?.expires_at.getTime()).toBeGreaterThanOrEqual(
      releaseFinished + 15 * 60 * 1000 - 100,
    );
    expect(revised.expiresAt).toBe(hold?.expires_at.toISOString());
  });

  it("revalidates campaign account membership before retiring a schedule", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(
      db,
      service,
      reviewInput({ campaignId: "60000000-0000-4000-8000-000000000001" }),
    );
    await confirm(db, service, reviewed);
    const changed = setup({ campaignAccountIds: [] });
    await expect(
      reschedule(db, changed.service, reviewed),
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const [state] = await client
      .query<{ state: string; current_revision: number; job_status: string }>(
        `SELECT p.state,p.current_revision,j.status job_status FROM publishing_placements p
         JOIN publishing_jobs j ON j.placement_id=p.id WHERE p.id=$1`,
        [reviewed.placementId],
      )
      .then((result) => result.rows);
    expect(state).toEqual({
      state: "scheduled",
      current_revision: 1,
      job_status: "ready",
    });
  });

  it("rejects unsafe current or historical job state and independent execution evidence", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    await client.query(
      "UPDATE publishing_jobs SET attempts=1 WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await expect(reschedule(db, service, reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await client.query(
      "UPDATE publishing_jobs SET attempts=0 WHERE placement_id=$1",
      [reviewed.placementId],
    );
    const revised = await reschedule(db, service, reviewed);
    await client.query(
      "UPDATE publishing_jobs SET reason='cancelled_by_member' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await expect(
      confirm(db, service, revised, "80000000-0000-4000-8000-000000000002"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it.each([
    [
      "operation headers",
      `INSERT INTO publishing_operation_headers(workspace_id,operation_key,placement_id,binding_digest)
       SELECT $1,'a0000000-0000-4000-8000-000000000001',$2,'digest' WHERE $3::uuid IS NOT NULL`,
    ],
    [
      "attempts",
      `INSERT INTO publishing_attempts(workspace_id,placement_id,operation_key,phase,status)
       SELECT $1,$2,'a0000000-0000-4000-8000-000000000001','submit','unknown' WHERE $3::uuid IS NOT NULL`,
    ],
    [
      "allowance reservations",
      `INSERT INTO publishing_allowance_reservations(workspace_id,placement_id,account_id,mode,day_key,state)
       VALUES ($1,$2,$3,'tiktok_direct','2026-11-04','released')`,
    ],
    [
      "settlements",
      `INSERT INTO publishing_settlements(workspace_id,placement_id,provider_operation_id,status)
       SELECT $1,$2,'provider-op','released' WHERE $3::uuid IS NOT NULL`,
    ],
    [
      "job evidence inbox",
      `INSERT INTO publishing_evidence_inbox(workspace_id,job_id,fence,evidence_digest,redacted_evidence)
       SELECT $1,id,0,'evidence-digest','{}'::jsonb FROM publishing_jobs WHERE placement_id=$2 AND $3::uuid IS NOT NULL LIMIT 1`,
    ],
  ])(
    "rejects %s even after the old job was safely retired",
    async (_label, insert) => {
      const { db, client } = await createDatabase();
      const { service } = setup();
      const reviewed = await review(db, service);
      await confirm(db, service, reviewed);
      const revised = await reschedule(db, service, reviewed);
      await client.query(insert, [
        workspaceId,
        reviewed.placementId,
        accountId,
      ]);
      await expect(
        confirm(db, service, revised, "80000000-0000-4000-8000-000000000002"),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );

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

  it("cancels only pristine ready work and durably replays the response", async () => {
    const { db, client } = await createDatabase();
    const { service, creative } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    await client.query(
      "UPDATE publishing_review_retentions SET released_at=NULL WHERE placement_id=$1",
      [reviewed.placementId],
    );
    const result = await cancel(db, service, reviewed);
    expect(result).toEqual({
      placementId: reviewed.placementId,
      revision: 1,
      state: "cancelled",
    });
    expect(await cancel(db, service, reviewed)).toEqual(result);
    expect(creative.release).toHaveBeenCalledTimes(1);
    expect(creative.release).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "user" }),
      {
        placementId: reviewed.placementId,
        revision: 1,
        assetId: mediaId,
        assetVersion: "asset-v7",
      },
    );
    await expect(
      cancel(db, service, reviewed, { expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const state = await client.query<{
      placement_state: string;
      placement_reason: string;
      job_status: string;
      job_reason: string;
      attempts: number;
      fence: number;
      review_released: Date | null;
      snapshot_digest: string;
      command_response: unknown;
      cancel_audits: number;
    }>(
      `SELECT p.state placement_state,p.reason placement_reason,j.status job_status,j.reason job_reason,
        j.attempts,j.fence,h.released_at review_released,s.snapshot_digest,
        c.response command_response,
        (SELECT count(*)::int FROM identity_audit_events a WHERE a.target_id=p.id::text AND a.metadata->>'state'='cancelled') cancel_audits
       FROM publishing_placements p
       JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
       JOIN publishing_review_retentions h ON h.workspace_id=p.workspace_id AND h.placement_id=p.id
       JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=1
       JOIN publishing_commands c ON c.workspace_id=p.workspace_id AND c.command_key=$2
       WHERE p.id=$1`,
      [reviewed.placementId, "90000000-0000-4000-8000-000000000001"],
    );
    expect(state.rows[0]).toMatchObject({
      placement_state: "cancelled",
      placement_reason: "cancelled_by_member",
      job_status: "complete",
      job_reason: "cancelled_by_member",
      attempts: 0,
      fence: 0,
      snapshot_digest: reviewed.digest,
      command_response: result,
      cancel_audits: 1,
    });
    expect(state.rows[0]?.review_released).toBeInstanceOf(Date);
  });

  it.each([
    [
      "claimed with an expired lease",
      { status: "leased", leaseUntil: new Date(Date.now() - 60_000) },
    ],
    ["previously claimed", { status: "ready", attempts: 1 }],
    ["fenced", { status: "ready", fence: 1 }],
    ["effectful", { status: "ready", effect_started_at: new Date() }],
    ["waiting for ambiguous work", { status: "waiting" }],
    ["attention", { status: "attention" }],
  ] as const)(
    "refuses cancellation when the job is %s",
    async (_label, jobPatch) => {
      const { db } = await createDatabase();
      const { service, creative } = setup();
      const reviewed = await review(db, service);
      await confirm(db, service, reviewed);
      const { leaseUntil, ...fields } = jobPatch as {
        status: string;
        attempts?: number;
        fence?: number;
        effect_started_at?: Date;
        leaseUntil?: Date;
      };
      await db
        .update(schema.publishingJobs)
        .set({
          status: fields.status,
          ...(fields.attempts === undefined
            ? {}
            : { attempts: fields.attempts }),
          ...(fields.fence === undefined ? {} : { fence: fields.fence }),
          ...(fields.effect_started_at === undefined
            ? {}
            : { effectStartedAt: fields.effect_started_at }),
          ...(leaseUntil === undefined ? {} : { leaseUntil }),
        })
        .where(eq(schema.publishingJobs.placementId, reviewed.placementId));
      await expect(cancel(db, service, reviewed)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(creative.release).not.toHaveBeenCalled();
      const [placement] = await db
        .select({ state: schema.publishingPlacements.state })
        .from(schema.publishingPlacements)
        .where(eq(schema.publishingPlacements.id, reviewed.placementId));
      expect(placement?.state).toBe("scheduled");
    },
  );

  it("rolls back cancellation when Creative retention release fails", async () => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    const failure = new Error("Creative retention release failed");
    const failing = setup({ releaseError: failure });
    await expect(cancel(db, failing.service, reviewed)).rejects.toBe(failure);
    const state = await client.query<{
      placement_state: string;
      job_status: string;
      commands: number;
      cancel_audits: number;
    }>(
      `SELECT p.state placement_state,j.status job_status,
        (SELECT count(*)::int FROM publishing_commands c WHERE c.command_key=$2) commands,
        (SELECT count(*)::int FROM identity_audit_events a WHERE a.target_id=p.id::text AND a.metadata->>'state'='cancelled') cancel_audits
       FROM publishing_placements p JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
       WHERE p.id=$1`,
      [reviewed.placementId, "90000000-0000-4000-8000-000000000001"],
    );
    expect(state.rows[0]).toEqual({
      placement_state: "scheduled",
      job_status: "ready",
      commands: 0,
      cancel_audits: 0,
    });
  });

  it("rejects a foreign workspace without changing the placement", async () => {
    const { db } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    await expect(
      cancel(db, service, reviewed, {}, context(authorId, otherWorkspaceId)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("cancels through fresh workspace authorization when Creative storage is unavailable", async () => {
    const { db, client } = await createDatabase();
    const media = { ...readyMedia, assetVersion: "7" };
    const { service } = setup({ media });
    const reviewed = await review(db, service);
    await confirm(db, service, reviewed);
    await client.query(
      `INSERT INTO creative_distribution_retentions
       (workspace_id,placement_id,placement_revision,media_id,media_version)
       VALUES ($1,$2,1,$3,7)`,
      [workspaceId, reviewed.placementId, mediaId],
    );
    let authenticatedUserId = authorId;
    const storageFactory = vi.fn(() => null);
    vi.doMock("@/lib/auth/actor", () => ({
      requireActor: async () => ({
        userId: authenticatedUserId,
        kind: "user" as const,
      }),
    }));
    vi.doMock("@/lib/auth/workspace", () => ({
      withWorkspaceMutation: async (
        actor: { userId: string },
        requestedWorkspaceId: string,
        requiredRole: "member" | "owner",
        run: (
          tx: unknown,
          workspaceContext: ReturnType<typeof context>,
        ) => Promise<unknown>,
      ) => {
        expect(requestedWorkspaceId).toBe(workspaceId);
        expect(requiredRole).toBe("member");
        if (actor.userId !== authorId)
          throw Object.assign(new Error("Current membership required"), {
            code: "NOT_FOUND",
          });
        return db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
          );
          return run(tx, context(actor.userId, requestedWorkspaceId));
        });
      },
    }));
    vi.doMock("@/modules/creative/infrastructure/publishing-media", () => ({
      createPublishingMediaPort: storageFactory,
      distributionDisclosurePolicy: {
        revision: 1,
        mandatory: ["synthetic_media"],
      },
    }));
    vi.doMock("@/modules/billing/infrastructure/consumer-runtime", () => ({
      createBillingConsumerRuntime: () => ({
        publishing: {
          requireEntitlement: async () => ({ decision: "allowed" }),
        },
      }),
    }));
    try {
      const { cancelPlacement } = await import("../scheduling-composition");
      const result = await cancelPlacement(workspaceId, {
        requestKey: "90000000-0000-4000-8000-000000000002",
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
      });
      expect(result.state).toBe("cancelled");
      expect(storageFactory).not.toHaveBeenCalled();
      authenticatedUserId = otherAuthorId;
      await expect(
        cancelPlacement(workspaceId, {
          requestKey: "90000000-0000-4000-8000-000000000002",
          placementId: reviewed.placementId,
          expectedRevision: reviewed.revision,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const [retention] = await client
        .query<{ released_at: Date | null }>(
          "SELECT released_at FROM creative_distribution_retentions WHERE placement_id=$1",
          [reviewed.placementId],
        )
        .then((result) => result.rows);
      expect(retention?.released_at).toBeInstanceOf(Date);
    } finally {
      vi.doUnmock("@/lib/auth/actor");
      vi.doUnmock("@/lib/auth/workspace");
      vi.doUnmock("@/modules/creative/infrastructure/publishing-media");
      vi.doUnmock("@/modules/billing/infrastructure/consumer-runtime");
    }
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
    const advanceClock = pinDatabaseClock();
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()+interval '500 milliseconds' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    await client.query(
      "UPDATE publishing_review_retentions SET expires_at=clock_timestamp()+interval '500 milliseconds' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    const reserve = vi.fn(async () => {});
    const slowCreative = setup({}, { reserveConfirmedPost: reserve });
    vi.mocked(slowCreative.creative.retain).mockImplementationOnce(async () => {
      advanceClock(500);
    });
    await expect(
      confirm(db, slowCreative.service, reviewed),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(slowCreative.creative.retain).toHaveBeenCalledTimes(1);
    expect(reserve).not.toHaveBeenCalled();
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

it.each(["instagram_reels", "linkedin_video", "tiktok_inbox"] as const)(
  "rejects unsupported DCR mode %s before account, entitlement or media dependencies",
  async (mode) => {
    const { db } = await createDatabase();
    const accounts = vi.fn(async () => {
      throw new Error("must not read accounts");
    });
    const requireEntitlement = vi.fn(async () => {
      throw new Error("must not read entitlement");
    });
    const { creative } = setup();
    const service = createSchedulingService({
      creative,
      accounts,
      requireEntitlement,
      campaign: async () => {
        throw new Error("must not read campaign");
      },
    });
    await expect(
      review(
        db,
        service,
        reviewInput({
          distributionRevisionId: "10000000-0000-4000-8000-000000000001",
          mode,
        }),
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message:
        "Distribution content revisions are available only for YouTube Shorts and TikTok Direct.",
    });
    expect(accounts).not.toHaveBeenCalled();
    expect(requireEntitlement).not.toHaveBeenCalled();
    expect(creative.loadReadyVersion).not.toHaveBeenCalled();
  },
);

it("retains the exact TikTok DCR binding through component review and confirmation", async () => {
  const { db, client } = await createDatabase();
  // This component proof supplies Creative's validated projection. The mounted
  // native workflow owns genuine generated-source and TikTok consent authority.
  const distributionRevision = {
    id: "10000000-0000-4000-8000-000000000031",
    contentDigest: "d".repeat(64),
    annotationRevisionId: "10000000-0000-4000-8000-000000000032",
    caption: "Revised generated TikTok caption",
    mandatoryFacts: { generated: true, syntheticMedia: true } as const,
    policyRevision: 1 as const,
  };
  const { service, creative } = setup({
    media: { ...readyMedia, distributionRevision },
  });
  const reviewed = await review(
    db,
    service,
    reviewInput({
      distributionRevisionId: distributionRevision.id,
      caption: distributionRevision.caption,
    }),
  );
  expect(creative.loadReadyVersion).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({
      distributionRevisionId: distributionRevision.id,
    }),
  );
  await confirm(db, service, reviewed);
  const snapshots = await client.query<{
    distribution_revision_id: string;
    distribution_content_digest: string;
    caption: string;
    mode: string;
  }>(
    "SELECT distribution_revision_id,distribution_content_digest,caption,mode FROM publishing_placement_snapshots WHERE workspace_id=$1 AND placement_id=$2",
    [workspaceId, reviewed.placementId],
  );
  expect(snapshots.rows).toHaveLength(1);
  expect(snapshots.rows[0]).toMatchObject({
    distribution_revision_id: distributionRevision.id,
    distribution_content_digest: distributionRevision.contentDigest,
    caption: distributionRevision.caption,
    mode: "tiktok_direct",
  });
});

function cancelInitial(
  db: Awaited<ReturnType<typeof createDatabase>>["db"],
  service: ReturnType<typeof createSchedulingService>,
  reviewed: Awaited<ReturnType<typeof review>>,
  input: Partial<PlacementCancelRequest> = {},
  ctx = context(),
) {
  return cancel(
    db,
    service,
    reviewed,
    { expectedState: "draft", ...input },
    ctx,
  );
}

describe("initial never-confirmed manual review cancellation", () => {
  it.each(["active", "expired", "released"])(
    "abandons a proven direct initial review with its %s original hold and no publishing or payment effect",
    async (holdState) => {
      const { db, client } = await createDatabase();
      const { service, creative } = setup();
      const producer =
        holdState === "expired"
          ? setup({ reviewExpiry: new Date(Date.now() - 60_000) })
          : { service, creative };
      const reviewed = await review(db, producer.service);
      if (holdState === "released")
        await client.query(
          "UPDATE publishing_review_retentions SET released_at=now() WHERE placement_id=$1",
          [reviewed.placementId],
        );
      if (holdState === "expired")
        await db.transaction((tx) =>
          expirePlacementReviews(tx as unknown as AppTx, workspaceId),
        );
      const before = await client.query(
        "SELECT snapshot_digest,caption,media_id FROM publishing_placement_snapshots WHERE placement_id=$1",
        [reviewed.placementId],
      );
      const result = await cancelInitial(
        db,
        service,
        reviewed,
        {},
        context(otherAuthorId),
      );
      expect(result).toEqual({
        placementId: reviewed.placementId,
        revision: 1,
        state: "cancelled",
      });
      expect(
        await cancelInitial(db, service, reviewed, {}, context(otherAuthorId)),
      ).toEqual(result);
      expect(creative.retain).not.toHaveBeenCalled();
      expect(creative.release).not.toHaveBeenCalled();
      expect(
        (
          await client.query(
            "SELECT snapshot_digest,caption,media_id FROM publishing_placement_snapshots WHERE placement_id=$1",
            [reviewed.placementId],
          )
        ).rows,
      ).toEqual(before.rows);
      const state = await client.query(`SELECT
      (SELECT count(*)::int FROM publishing_jobs) jobs,
      (SELECT count(*)::int FROM publishing_pilot_post_operations) posts,
      (SELECT count(*)::int FROM publishing_allowance_reservations) allowances,
      (SELECT count(*)::int FROM publishing_settlements) settlements,
      (SELECT count(*)::int FROM creative_distribution_retentions) durable_holds,
      (SELECT count(*)::int FROM identity_audit_events WHERE metadata->>'state'='cancelled') audits,
      (SELECT count(*)::int FROM publishing_review_retentions WHERE released_at IS NOT NULL) released`);
      expect(state.rows[0]).toEqual({
        jobs: 0,
        posts: 0,
        allowances: 0,
        settlements: 0,
        durable_holds: 0,
        audits: 1,
        released: 1,
      });
      await expect(
        cancelInitial(
          db,
          service,
          reviewed,
          { expectedRevision: 2 },
          context(otherAuthorId),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        cancelInitial(
          db,
          service,
          reviewed,
          { requestKey: "90000000-0000-4000-8000-000000000002" },
          context(otherAuthorId),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );
  it("abandons the first reviewed revision of an edited linked draft", async () => {
    const { db, client } = await createDatabase();
    const media = {
      ...readyMedia,
      assetVersion: "7",
      originalCaption: "Original generated caption",
    };
    const { service, creative } = setup({ media });
    const source = {
      creativeVersionId,
      mediaId,
      assetVersion: "7",
      caption: media.originalCaption,
      requestKey: "70000000-0000-4000-8000-000000000002",
    };
    const draft = await db.transaction((tx) =>
      createLinkedDraft(tx as unknown as AppTx, context(), source, creative),
    );
    const edited = await db.transaction((tx) =>
      editLinkedDraft(
        tx as unknown as AppTx,
        context(),
        draft.id,
        draft.revision,
        { ...source, requestKey: "70000000-0000-4000-8000-000000000003" },
        creative,
      ),
    );
    const reviewed = await review(
      db,
      service,
      reviewInput({
        assetVersion: "7",
        caption: source.caption,
        draft: { id: draft.id, expectedRevision: edited.revision },
      }),
    );
    expect(reviewed.revision).toBe(3);
    expect(await cancelInitial(db, service, reviewed)).toMatchObject({
      placementId: draft.id,
      revision: 3,
      state: "cancelled",
    });
    expect(creative.release).not.toHaveBeenCalled();
    expect(
      (await client.query("SELECT count(*)::int n FROM publishing_jobs"))
        .rows[0],
    ).toEqual({ n: 0 });
  });
});

async function cancellationRows(client: PGlite) {
  const result: Record<string, unknown> = {};
  for (const table of [
    "publishing_placements",
    "publishing_placement_snapshots",
    "publishing_review_retentions",
    "publishing_reviews",
    "publishing_commands",
    "publishing_jobs",
    "publishing_attempts",
    "publishing_operation_headers",
    "publishing_allowance_reservations",
    "publishing_settlements",
    "publishing_feed_events",
    "creative_distribution_retentions",
    "publishing_pilot_post_operations",
    "publishing_pilot_post_phases",
    "identity_audit_events",
  ])
    result[table] = (
      await client.query(
        `SELECT to_jsonb(t) value FROM ${table} t ORDER BY to_jsonb(t)::text`,
      )
    ).rows;
  return result;
}
it.each([
  ["automation", "UPDATE publishing_placements SET automation_requested=true"],
  [
    "approval",
    "UPDATE publishing_placements SET approved_digest=repeat('f',64)",
  ],
  [
    "reschedule reason",
    "UPDATE publishing_placements SET reason='reschedule_requires_approval'",
  ],
  [
    "missing author",
    "UPDATE publishing_placement_snapshots SET review_author_user_id=NULL",
  ],
  ["missing hold", "DELETE FROM publishing_review_retentions"],
  [
    "unrelated hold",
    "UPDATE publishing_review_retentions SET media_id='30000000-0000-4000-8000-000000000099'",
  ],
  [
    "different hold expiry",
    "UPDATE publishing_review_retentions SET expires_at=expires_at+interval '1 second'",
  ],
  [
    "source mismatch",
    "UPDATE publishing_placements SET draft_payload=jsonb_set(draft_payload,'{caption}','\"Different caption\"')",
  ],
  ["missing origin", "DELETE FROM publishing_commands"],
  [
    "duplicate direct review",
    "INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) SELECT workspace_id,gen_random_uuid(),command_digest,response FROM publishing_commands",
  ],
  [
    "direct scheduling receipt",
    "INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) SELECT workspace_id,gen_random_uuid(),repeat('a',64),jsonb_build_object('placementId',id,'revision',current_revision,'state','scheduled') FROM publishing_placements",
  ],
  [
    "submillisecond released hold drift",
    "UPDATE publishing_review_retentions SET released_at=now(),expires_at=expires_at+interval '1 microsecond'",
  ],
  [
    "submillisecond snapshot drift",
    "UPDATE publishing_placement_snapshots SET review_expires_at=review_expires_at+interval '1 microsecond'",
  ],
  [
    "changed receipt",
    "UPDATE publishing_commands SET response=jsonb_set(response,'{snapshot,caption}','\"Different caption\"')",
  ],
  [
    "approval history",
    `INSERT INTO publishing_reviews(workspace_id,placement_id,revision,reviewer_id,approved_digest) SELECT workspace_id,id,1,'${authorId}',repeat('a',64) FROM publishing_placements`,
  ],
  [
    "job history",
    `INSERT INTO publishing_jobs(workspace_id,placement_id,initiator_user_id,not_before,placement_revision,snapshot_digest) SELECT workspace_id,id,'${authorId}',now(),1,repeat('a',64) FROM publishing_placements`,
  ],
  [
    "attempt history",
    "INSERT INTO publishing_attempts(workspace_id,placement_id,operation_key,phase,status) SELECT workspace_id,id,gen_random_uuid(),'upload','unknown' FROM publishing_placements",
  ],
  [
    "feed history",
    "INSERT INTO publishing_feed_events(workspace_id,sequence,placement_id,state) SELECT workspace_id,1,id,'draft' FROM publishing_placements",
  ],
  [
    "allowance history",
    `INSERT INTO publishing_allowance_reservations(workspace_id,placement_id,account_id,mode,day_key,state) SELECT workspace_id,id,'${accountId}','tiktok_direct',CURRENT_DATE,'released' FROM publishing_placements`,
  ],
  [
    "settlement history",
    "INSERT INTO publishing_settlements(workspace_id,placement_id,provider_operation_id,status) SELECT workspace_id,id,'old-operation','released' FROM publishing_placements",
  ],
  [
    "durable media hold",
    `INSERT INTO creative_distribution_retentions(workspace_id,placement_id,placement_revision,media_id,media_version) SELECT workspace_id,id,1,'${mediaId}',7 FROM publishing_placements`,
  ],
])(
  "refuses initial-review cancellation with %s and preserves all rows",
  async (_name, mutation) => {
    const { db, client } = await createDatabase();
    const { service } = setup();
    const reviewed = await review(db, service);
    await client.exec(mutation);
    const before = await cancellationRows(client);
    await expect(cancelInitial(db, service, reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await cancellationRows(client)).toEqual(before);
  },
);
it("projects initial cancellation without enabling reschedule or depending on available media", async () => {
  const { db } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  vi.stubEnv("PUBLISHING_RESCHEDULE_ENABLED", "true");
  vi.doMock("@/lib/auth/actor", () => ({
    requireActor: async () => ({ userId: otherAuthorId, kind: "user" }),
  }));
  vi.doMock("@/lib/auth/workspace", () => ({
    withWorkspaceMutation: async (
      _actor: unknown,
      _workspaceId: string,
      requiredRole: string,
      run: (tx: unknown, ctx: unknown) => Promise<unknown>,
    ) => {
      expect(requiredRole).toBe("member");
      return db.transaction((tx) => run(tx, context(otherAuthorId)));
    },
  }));
  const dependencyRead =
    vi.fn<(...args: unknown[]) => Promise<{ media: CreativeReadyMedia }>>();
  dependencyRead.mockRejectedValue(Error("Current dependencies unavailable"));
  vi.doMock(
    "@/modules/creative/infrastructure/tiktok-distribution-media",
    () => ({ loadTikTokDistributionDurationInTransaction: async () => 12000 }),
  );
  vi.doMock("../scheduling-composition", () => ({
    readPlacementEditorDependencies: dependencyRead,
  }));
  try {
    const { placementEditorContext } = await import(
      "../infrastructure/placement-editor-read"
    );
    expect(
      await placementEditorContext(workspaceId, reviewed.placementId),
    ).toMatchObject({
      state: "draft",
      revision: 1,
      canCancel: true,
      canReschedule: false,
      reason: "Preview is unavailable. Cancellation remains available.",
      media: { previewPath: null },
    });
    expect(dependencyRead).toHaveBeenCalledTimes(1);
    dependencyRead.mockResolvedValueOnce({ media: readyMedia });
    expect(
      await placementEditorContext(workspaceId, reviewed.placementId),
    ).toMatchObject({
      canCancel: true,
      canReschedule: false,
      media: {
        previewPath: `/api/workspaces/${workspaceId}/creative/media/${mediaId}/preview?version=asset-v7`,
        durationMs: 12000,
      },
    });
  } finally {
    vi.doUnmock("@/lib/auth/actor");
    vi.doUnmock("@/lib/auth/workspace");
    vi.doUnmock("../scheduling-composition");
    vi.doUnmock("@/modules/creative/infrastructure/tiktok-distribution-media");
    vi.unstubAllEnvs();
  }
});

it("cancels a first linked distribution-content review while preserving its exact selected caption", async () => {
  const { db, client } = await createDatabase();
  const selected = {
    id: "60000000-0000-4000-8000-000000000099",
    contentDigest: "c".repeat(64),
    annotationRevisionId: "60000000-0000-4000-8000-000000000098",
    caption: "Selected distribution caption",
    mandatoryFacts: { generated: true, syntheticMedia: true } as const,
    policyRevision: 1 as const,
  };
  const media = {
    ...readyMedia,
    assetVersion: "7",
    originalCaption: "Original generated caption",
    distributionRevision: selected,
  };
  const { service, creative } = setup({ media });
  const source = {
    creativeVersionId,
    mediaId,
    assetVersion: "7",
    caption: selected.caption,
    distributionRevisionId: selected.id,
    requestKey: "70000000-0000-4000-8000-000000000002",
  };
  const draft = await db.transaction((tx) =>
    createLinkedDraft(tx as unknown as AppTx, context(), source, creative),
  );
  const reviewed = await review(
    db,
    service,
    reviewInput({
      assetVersion: "7",
      caption: source.caption,
      distributionRevisionId: selected.id,
      draft: { id: draft.id, expectedRevision: draft.revision },
    }),
  );
  const before = (
    await client.query(
      "SELECT to_jsonb(s) value FROM publishing_placement_snapshots s WHERE placement_id=$1",
      [draft.id],
    )
  ).rows;
  expect(await cancelInitial(db, service, reviewed)).toMatchObject({
    placementId: draft.id,
    revision: 2,
    state: "cancelled",
  });
  expect(
    (
      await client.query(
        "SELECT to_jsonb(s) value FROM publishing_placement_snapshots s WHERE placement_id=$1",
        [draft.id],
      )
    ).rows,
  ).toEqual(before);
  expect(creative.release).not.toHaveBeenCalled();
});
it("rejects a changed but self-consistent canonical snapshot that disagrees with its original receipt", async () => {
  const { db, client } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  const [stored] = await db.select().from(schema.publishingPlacementSnapshots);
  if (!stored) throw Error("Missing reviewed snapshot");
  const altered = { ...toSnapshot(stored), caption: "Altered stored caption" };
  await db
    .update(schema.publishingPlacementSnapshots)
    .set({ caption: altered.caption, snapshotDigest: snapshotDigest(altered) });
  await client.query(
    "UPDATE publishing_placements SET draft_payload=jsonb_set(draft_payload,'{caption}',to_jsonb($1::text))",
    [altered.caption],
  );
  const before = await cancellationRows(client);
  await expect(cancelInitial(db, service, reviewed)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(await cancellationRows(client)).toEqual(before);
});
it.each([
  [
    "missing edit",
    "DELETE FROM publishing_commands WHERE response->>'revision'='2'",
  ],
  [
    "invalid edit digest",
    "UPDATE publishing_commands SET command_digest='not-a-digest' WHERE response->>'revision'='2'",
  ],
  [
    "previous scheduling receipt",
    "INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) SELECT workspace_id,gen_random_uuid(),repeat('a',64),jsonb_build_object('placementId',id,'revision',1,'state','scheduled') FROM publishing_placements",
  ],
  [
    "unexpected extra draft command",
    "INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) SELECT workspace_id,gen_random_uuid(),repeat('a',64),jsonb_build_object('id',id,'revision',1,'state','cancelled') FROM publishing_placements",
  ],
])(
  "rejects inconsistent saved-draft history before first review: %s",
  async (_label, mutation) => {
    const { db, client } = await createDatabase();
    const media = {
      ...readyMedia,
      assetVersion: "7",
      originalCaption: "Original generated caption",
    };
    const { service, creative } = setup({ media });
    const source = {
      creativeVersionId,
      mediaId,
      assetVersion: "7",
      caption: media.originalCaption,
      requestKey: "70000000-0000-4000-8000-000000000002",
    };
    const draft = await db.transaction((tx) =>
      createLinkedDraft(tx as unknown as AppTx, context(), source, creative),
    );
    const edited = await db.transaction((tx) =>
      editLinkedDraft(
        tx as unknown as AppTx,
        context(),
        draft.id,
        draft.revision,
        { ...source, requestKey: "70000000-0000-4000-8000-000000000003" },
        creative,
      ),
    );
    const reviewed = await review(
      db,
      service,
      reviewInput({
        assetVersion: "7",
        caption: source.caption,
        draft: { id: draft.id, expectedRevision: edited.revision },
      }),
    );
    await client.exec(mutation);
    const before = await cancellationRows(client);
    await expect(cancelInitial(db, service, reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await cancellationRows(client)).toEqual(before);
  },
);
it("rolls back local initial cancellation when its atomic receipt cannot commit", async () => {
  const { db, client } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  await client.exec(
    `CREATE FUNCTION reject_initial_cancel_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.response->>'state'='cancelled' THEN RAISE EXCEPTION 'controlled cancellation receipt failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_initial_cancel_receipt BEFORE INSERT ON publishing_commands FOR EACH ROW EXECUTE FUNCTION reject_initial_cancel_receipt();`,
  );
  const before = await cancellationRows(client);
  await expect(cancelInitial(db, service, reviewed)).rejects.toThrow();
  expect(await cancellationRows(client)).toEqual(before);
});

it("refuses a stale draft cancellation after same-revision confirmation without changing admitted work", async () => {
  const { db, client } = await createDatabase();
  const { service, creative } = setup();
  const reviewed = await review(db, service);
  await confirm(db, service, reviewed);
  const before = await cancellationRows(client);
  await expect(
    cancel(db, service, reviewed, { expectedState: "draft" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await cancellationRows(client)).toEqual(before);
  expect(creative.release).not.toHaveBeenCalled();
});
it("requires explicit draft-state intent for a new initial-review cancellation", async () => {
  const { db, client } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  const before = await cancellationRows(client);
  await expect(cancel(db, service, reviewed)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    cancel(db, service, reviewed, { expectedState: "scheduled" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await cancellationRows(client)).toEqual(before);
});
it("refuses a contradictory cancellation receipt on replay", async () => {
  const { db, client } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  await cancelInitial(db, service, reviewed);
  await client.exec(
    "UPDATE publishing_commands SET response=jsonb_set(response,'{state}',to_jsonb('scheduled'::text)) WHERE response->>'state'='cancelled'",
  );
  const before = await cancellationRows(client);
  await expect(cancelInitial(db, service, reviewed)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(await cancellationRows(client)).toEqual(before);
});
it("binds explicit state into exact cancellation replay", async () => {
  const { db } = await createDatabase();
  const { service } = setup();
  const reviewed = await review(db, service);
  const intent = { expectedState: "draft" as const };
  const result = await cancel(db, service, reviewed, intent);
  expect(await cancel(db, service, reviewed, intent)).toEqual(result);
  await expect(
    cancel(db, service, reviewed, { expectedState: "scheduled" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(cancel(db, service, reviewed)).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

describe("single confirmation completion boundaries", () => {
  async function pendingReview(
    boundary: "review" | "hold" | "provider" | "schedule",
    mode: "tiktok_direct" | "instagram_reels" = "tiktok_direct",
  ) {
    const { db, client } = await createDatabase();
    await client.exec(
      "CREATE TABLE single_confirmation_reservations(job_id uuid PRIMARY KEY, placement_id uuid NOT NULL)",
    );
    if (mode === "instagram_reels")
      await client.query(
        "UPDATE publishing_accounts SET provider='instagram' WHERE id=$1",
        [accountId],
      );
    const advanceClock = boundary === "schedule" ? pinDatabaseClock() : null;
    const scheduleDelayMs = 1000;
    let deadline = Date.now() + 600000;
    const approved = vi.fn(async () => deadline);
    const reserve = vi.fn(
      async (
        tx: AppTx,
        _context: unknown,
        input: { jobId: string; placementId: string },
      ) => {
        await tx.execute(
          sql`INSERT INTO single_confirmation_reservations VALUES(${input.jobId}::uuid,${input.placementId}::uuid)`,
        );
        if (advanceClock) advanceClock(scheduleDelayMs);
        else await new Promise((resolve) => setTimeout(resolve, 1250));
      },
    );
    const { service, creative } = setup(
      {},
      {
        accounts: async () => [
          {
            id: accountId,
            provider: mode === "instagram_reels" ? "instagram" : "tiktok",
            displayName: "Controlled account",
            handle: "controlled",
            status: "connected",
            grantedScopes: [],
            capabilities: [{ mode, available: true, reason: "ready" }],
            sourceVersion: "connection-r4",
          },
        ],
        assertReviewStillApproved: approved,
        reserveConfirmedPost: reserve,
      },
    );
    const reviewed = await review(
      db,
      service,
      reviewInput({
        mode,
        providerOptions:
          mode === "instagram_reels"
            ? { shareToFeed: true }
            : { disableComments: true },
        ...(boundary === "schedule"
          ? {
              localDateTime: new Date(Date.now() + scheduleDelayMs)
                .toISOString()
                .replace(/Z$/u, ""),
            }
          : {}),
      }),
    );
    if (boundary === "review")
      await client.query(
        "UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()+interval '1 second' WHERE placement_id=$1",
        [reviewed.placementId],
      );
    if (boundary === "hold")
      await client.query(
        "UPDATE publishing_review_retentions SET expires_at=clock_timestamp()+interval '1 second' WHERE placement_id=$1",
        [reviewed.placementId],
      );
    if (boundary === "provider") deadline = Date.now() + 1000;
    const before = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM identity_audit_events",
    );
    return {
      db,
      client,
      service,
      creative,
      reviewed,
      approved,
      reserve,
      audits: before.rows[0].n,
    };
  }
  it.each(["review", "hold", "provider", "schedule"] as const)(
    "rolls back a fresh single command when %s expires during reservation",
    async (boundary) => {
      const h = await pendingReview(boundary);
      await expect(confirm(h.db, h.service, h.reviewed)).rejects.toMatchObject({
        code: boundary === "schedule" ? "VALIDATION_ERROR" : "CONFLICT",
      });
      expect(h.reserve).toHaveBeenCalledTimes(1);
      expect(h.approved).toHaveBeenCalledTimes(1);
      expect(h.creative.retain).toHaveBeenCalledTimes(1);
      const state = await h.client.query<{
        state: string;
        approved_digest: string | null;
        released_at: Date | null;
        reviews: number;
        jobs: number;
        receipts: number;
        reservations: number;
        audits: number;
      }>(
        `SELECT p.state,p.approved_digest,h.released_at,
   (SELECT count(*)::int FROM publishing_reviews WHERE placement_id=p.id) AS reviews,
   (SELECT count(*)::int FROM publishing_jobs WHERE placement_id=p.id) AS jobs,
   (SELECT count(*)::int FROM publishing_commands WHERE command_key='80000000-0000-4000-8000-000000000001') AS receipts,
   (SELECT count(*)::int FROM single_confirmation_reservations) AS reservations,
   (SELECT count(*)::int FROM identity_audit_events) AS audits
   FROM publishing_placements p JOIN publishing_review_retentions h ON h.placement_id=p.id WHERE p.id=$1`,
        [h.reviewed.placementId],
      );
      expect(state.rows[0]).toEqual({
        state: "draft",
        approved_digest: null,
        released_at: null,
        reviews: 0,
        jobs: 0,
        receipts: 0,
        reservations: 0,
        audits: h.audits,
      });
    },
  );
  it("uses the captured Instagram provider deadline without repeating duplicate-risk approval", async () => {
    const h = await pendingReview("provider", "instagram_reels");
    await expect(confirm(h.db, h.service, h.reviewed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.reserve).toHaveBeenCalledTimes(1);
    expect(h.approved).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY, 1.25])(
    "fails closed on configured provider deadline %s",
    async (deadline) => {
      const { db } = await createDatabase();
      const approved = vi.fn(async () => deadline),
        reserve = vi.fn(async () => {});
      const { service } = setup(
        {},
        { assertReviewStillApproved: approved, reserveConfirmedPost: reserve },
      );
      const reviewed = await review(db, service);
      await expect(confirm(db, service, reviewed)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(reserve).not.toHaveBeenCalled();
    },
  );
  it("keeps a positive provider approval singular and replays before expired or unavailable prerequisites", async () => {
    const { db, client } = await createDatabase();
    const approved = vi.fn(async () => Date.now() + 600000),
      reserve = vi.fn(async () => {});
    const { service, creative } = setup(
      {},
      { assertReviewStillApproved: approved, reserveConfirmedPost: reserve },
    );
    const reviewed = await review(db, service);
    const first = await confirm(db, service, reviewed);
    expect(first.state).toBe("scheduled");
    expect(approved).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    await client.query(
      "UPDATE publishing_placement_snapshots SET review_expires_at=clock_timestamp()-interval '1 second' WHERE placement_id=$1",
      [reviewed.placementId],
    );
    approved.mockRejectedValueOnce(Error("No current provider approval"));
    reserve.mockRejectedValueOnce(Error("No new reservation"));
    await expect(confirm(db, service, reviewed)).resolves.toEqual(first);
    expect(approved).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(creative.retain).toHaveBeenCalledTimes(1);
  });
});
