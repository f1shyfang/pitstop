import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PublishingRepository } from "../infrastructure/repository";
import * as schema from "../infrastructure/schema";
import type { CreativePort, CreativeReadyMedia } from "./ports";
import { createSchedulingService, expirePlacementReviews } from "./scheduling";

const databaseUrl = process.env.SLOWLANE_SCHEDULING_TEST_DATABASE_URL;
const attestedDataDirectory = process.env.SLOWLANE_SCHEDULING_TEST_DATA_DIR;
if (Boolean(databaseUrl) !== Boolean(attestedDataDirectory)) {
  throw new Error(
    "Set both SLOWLANE_SCHEDULING_TEST_DATABASE_URL and SLOWLANE_SCHEDULING_TEST_DATA_DIR to run native scheduling tests.",
  );
}
const explicitlyConfigured = Boolean(databaseUrl && attestedDataDirectory);
const client = explicitlyConfigured
  ? postgres(databaseUrl!, { max: 6, prepare: false, connect_timeout: 5 })
  : null;
const db = client ? drizzle(client, { schema }) : null;
type SchedulingService = ReturnType<typeof createSchedulingService>;
type SchedulingReview = Awaited<ReturnType<SchedulingService["review"]>>;

type NativeFixture = {
  userId: string;
  workspaceId: string;
  accountId: string;
  context: WorkspaceContext;
  service: SchedulingService;
  reviewed: SchedulingReview;
};

function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : (value as { rows: T[] }).rows;
}

async function createFixture(): Promise<NativeFixture> {
  if (!client || !db)
    throw new Error("Native PostgreSQL target was not configured");
  const userId = randomUUID();
  const workspaceId = randomUUID();
  const accountId = randomUUID();
  const creativeVersionId = randomUUID();
  const mediaId = randomUUID();
  const sourceId = randomUUID();
  const approvalId = randomUUID();
  const context = {
    workspaceId,
    actor: { userId, kind: "user" },
    role: "owner",
  } as unknown as WorkspaceContext;
  const media: CreativeReadyMedia = {
    workspaceId,
    creativeVersionId,
    mediaId,
    sha256: "a".repeat(64),
    byteLength: 1024,
    contentType: "video/mp4",
    sourceRevision: 2,
    mandatoryDisclosures: [],
    disclosurePolicyRevision: 1,
    executionApprovalId: approvalId,
    assetVersion: "asset-v1",
    immutableObjectVersion: "storage-version-1",
    provenance: {
      sourceId,
      sourceRevision: 2,
      approvalId,
      approvalDigest: "b".repeat(64),
    },
  };
  const creative: CreativePort = {
    loadReadyVersion: async () => media,
    retain: async () => undefined,
    release: async () => undefined,
    openMediaRange: async () => ({
      bytes: new Uint8Array(),
      totalBytes: media.byteLength,
      checksumSha256: media.sha256,
      contentType: "video/mp4",
    }),
  };
  const service = createSchedulingService({
    creative,
    accounts: async () => [
      {
        id: accountId,
        provider: "tiktok",
        displayName: "Native concurrency fixture",
        handle: null,
        status: "connected",
        grantedScopes: [],
        capabilities: [
          { mode: "tiktok_direct", available: true, reason: "ready" },
        ],
        sourceVersion: "native-connection-v1",
      },
    ],
    campaign: async () => {
      throw new Error("No campaign is expected in this test");
    },
    requireEntitlement: async () => ({ decision: "allowed" }),
  });

  await client.begin(async (connection) => {
    await connection`INSERT INTO users(id,email) VALUES (${userId},${`${userId}@scheduling.test`})`;
    await connection`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES (${workspaceId},'Scheduling race fixture',${userId})`;
    await connection`INSERT INTO identity_memberships(workspace_id,user_id) VALUES (${workspaceId},${userId})`;
    await connection`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES (${accountId},${workspaceId},'tiktok',${`race-${accountId}`},'Native concurrency fixture')`;
  });

  const reviewed = await db.transaction(async (tx) => {
    // Match the real caller: withWorkspaceMutation takes the workspace row lock.
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
    );
    return service.review(tx as unknown as AppTx, context, {
      requestKey: randomUUID(),
      creativeVersionId,
      mediaId,
      assetVersion: "asset-v1",
      campaignId: null,
      accountId,
      mode: "tiktok_direct",
      caption: "Native scheduling concurrency fixture",
      audience: "public",
      disclosures: [],
      providerOptions: {},
      localDateTime: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 16),
      timeZone: "UTC",
    });
  });
  return { userId, workspaceId, accountId, context, service, reviewed };
}

async function scheduleFixture(fixture: NativeFixture) {
  if (!db) throw new Error("Native PostgreSQL target was not configured");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
    );
    return fixture.service.confirm(tx as unknown as AppTx, fixture.context, {
      requestKey: randomUUID(),
      placementId: fixture.reviewed.placementId,
      expectedRevision: fixture.reviewed.revision,
      reviewDigest: fixture.reviewed.digest,
    });
  });
}

function rescheduleLocalDateTime(scheduledAt: string, daysAfter: number) {
  return new Date(Date.parse(scheduledAt) + daysAfter * 24 * 60 * 60 * 1_000)
    .toISOString()
    .slice(0, 16);
}

function rescheduleRequest(
  fixture: NativeFixture,
  expectedRevision: number,
  scheduledAt: string,
  daysAfter: number,
) {
  return {
    requestKey: randomUUID(),
    placementId: fixture.reviewed.placementId,
    expectedRevision,
    localDateTime: rescheduleLocalDateTime(scheduledAt, daysAfter),
    timeZone: "UTC",
  };
}

async function reviewRescheduleWithLock(
  fixture: NativeFixture,
  input: ReturnType<typeof rescheduleRequest>,
) {
  if (!db) throw new Error("Native PostgreSQL target was not configured");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
    );
    return fixture.service.reviewReschedule(
      tx as unknown as AppTx,
      fixture.context,
      input,
    );
  });
}

async function cleanupFixture(fixture: NativeFixture) {
  if (!client) return;
  await client.begin(async (connection) => {
    await connection`DELETE FROM publishing_jobs WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_reviews WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_review_retentions WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_commands WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_placement_snapshots WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_placements WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_accounts WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_audit_events WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_workspaces WHERE id=${fixture.workspaceId}`;
    await connection`DELETE FROM users WHERE id=${fixture.userId}`;
  });
}

async function waitUntilBackendIsBlockedOnLock(pid: number) {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [backend] = await client<{ wait_event_type: string | null }[]>`
      SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}
    `;
    if (backend?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(
    `PostgreSQL backend ${pid} did not block on the workspace lock`,
  );
}

describe.skipIf(!explicitlyConfigured)(
  "Scheduling native PostgreSQL concurrency",
  () => {
    beforeAll(async () => {
      if (!client || !attestedDataDirectory)
        throw new Error("Native target was not configured");
      const [server] = await client<{ data_directory: string }[]>`
      SELECT current_setting('data_directory') AS data_directory
    `;
      expect(await realpath(server!.data_directory)).toBe(
        await realpath(attestedDataDirectory),
      );
    });

    afterAll(async () => {
      if (client) await client.end({ timeout: 5 });
    });

    it("claims a due job and records its effect marker with native Date values", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      try {
        const scheduled = await scheduleFixture(fixture);
        const now = new Date(Date.parse(scheduled.scheduledAt) + 1_000);
        const leaseUntil = new Date(now.getTime() + 60_000);
        const claimed = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return new PublishingRepository(
            tx as unknown as AppTx,
            fixture.workspaceId,
          ).claimJob({ jobId: scheduled.jobId, now, leaseUntil });
        });
        expect(claimed).toMatchObject({
          id: scheduled.jobId,
          placementId: fixture.reviewed.placementId,
          fence: 1,
        });
        if (!claimed) throw new Error("The due publishing job was not claimed");

        const marked = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return new PublishingRepository(
            tx as unknown as AppTx,
            fixture.workspaceId,
          ).markJobEffectStarted({
            jobId: scheduled.jobId,
            fence: claimed.fence,
            now: new Date(now.getTime() + 1_000),
          });
        });
        expect(marked).toBe(true);

        const [state] = await client<
          {
            status: string;
            attempts: number;
            fence: number;
            effect_started_at: Date | null;
          }[]
        >`
          SELECT status, attempts, fence::int AS fence, effect_started_at
          FROM publishing_jobs
          WHERE workspace_id=${fixture.workspaceId}::uuid AND id=${scheduled.jobId}::uuid
        `;
        expect(state).toMatchObject({
          status: "leased",
          attempts: 1,
          fence: 1,
        });
        expect(state?.effect_started_at).not.toBeNull();
      } finally {
        await cleanupFixture(fixture);
      }
    });

    it("checks OAuth expiry with a native Date when the state is missing", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      try {
        const now = new Date();
        const claimed = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return new PublishingRepository(
            tx as unknown as AppTx,
            fixture.workspaceId,
          ).claimOAuthFlow({
            stateHash: randomUUID(),
            actorUserId: fixture.userId,
            provider: "youtube",
            now,
            leaseUntil: new Date(now.getTime() + 60_000),
          });
        });
        expect(claimed).toBeNull();
      } finally {
        await cleanupFixture(fixture);
      }
    });

    it("retires the old job before a blocked claimant can claim it", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let rescheduleHasLock!: () => void;
      let finishReschedule!: () => void;
      let claimWaitingForWorkspace!: (pid: number) => void;
      const rescheduleLocked = new Promise<void>((resolve) => {
        rescheduleHasLock = resolve;
      });
      const rescheduleGate = new Promise<void>((resolve) => {
        finishReschedule = resolve;
      });
      const claimWaiting = new Promise<number>((resolve) => {
        claimWaitingForWorkspace = resolve;
      });
      const transactions: Promise<unknown>[] = [];

      try {
        const scheduled = await scheduleFixture(fixture);
        const input = rescheduleRequest(
          fixture,
          scheduled.revision,
          scheduled.scheduledAt,
          1,
        );
        const rescheduling = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          rescheduleHasLock();
          await rescheduleGate;
          return fixture.service.reviewReschedule(
            tx as unknown as AppTx,
            fixture.context,
            input,
          );
        });
        transactions.push(rescheduling);
        await rescheduleLocked;

        const claim = db.transaction(async (tx) => {
          const [backend] = resultRows<{ pid: number | string }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
          );
          if (!backend)
            throw new Error("PostgreSQL backend PID was unavailable");
          claimWaitingForWorkspace(Number(backend.pid));
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return new PublishingRepository(
            tx as unknown as AppTx,
            fixture.workspaceId,
          ).claimJob({
            jobId: scheduled.jobId,
            now: new Date(Date.parse(scheduled.scheduledAt) + 1_000),
            leaseUntil: new Date(Date.parse(scheduled.scheduledAt) + 61_000),
          });
        });
        transactions.push(claim);
        await waitUntilBackendIsBlockedOnLock(await claimWaiting);
        finishReschedule();

        const result = await rescheduling;
        expect(result).toMatchObject({
          placementId: fixture.reviewed.placementId,
          revision: scheduled.revision + 1,
          state: "draft",
        });
        await expect(claim).resolves.toBeNull();

        const [state] = await client<
          {
            placement_state: string;
            revision: number;
            approved_digest: string | null;
            author_user_id: string | null;
            retired_status: string;
            retired_reason: string | null;
            retired_attempts: number;
            retired_fence: number;
            revision_jobs: number;
          }[]
        >`
          SELECT p.state AS placement_state, p.current_revision AS revision, p.approved_digest,
            s.review_author_user_id AS author_user_id,
            j.status AS retired_status, j.reason AS retired_reason,
            j.attempts AS retired_attempts, j.fence::int AS retired_fence,
            (SELECT count(*)::int FROM publishing_jobs next_job
             WHERE next_job.workspace_id=p.workspace_id AND next_job.placement_id=p.id
               AND next_job.placement_revision=p.current_revision) AS revision_jobs
          FROM publishing_placements p
          JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.id=${scheduled.jobId}::uuid
          JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id
            AND s.placement_id=p.id AND s.revision=p.current_revision
          WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
        `;
        expect(state).toMatchObject({
          placement_state: "draft",
          revision: scheduled.revision + 1,
          approved_digest: null,
          author_user_id: fixture.context.actor.userId,
          retired_status: "complete",
          retired_reason: "rescheduled_before_claim",
          retired_attempts: 0,
          retired_fence: 0,
          revision_jobs: 0,
        });
      } finally {
        finishReschedule();
        await Promise.allSettled(transactions);
        await cleanupFixture(fixture);
      }
    });

    it("keeps a claimant's lease when its claim commits before rescheduling", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let claimHasLock!: () => void;
      let finishClaim!: () => void;
      let rescheduleWaitingForWorkspace!: (pid: number) => void;
      const claimLocked = new Promise<void>((resolve) => {
        claimHasLock = resolve;
      });
      const claimGate = new Promise<void>((resolve) => {
        finishClaim = resolve;
      });
      const rescheduleWaiting = new Promise<number>((resolve) => {
        rescheduleWaitingForWorkspace = resolve;
      });
      const transactions: Promise<unknown>[] = [];

      try {
        const scheduled = await scheduleFixture(fixture);
        const input = rescheduleRequest(
          fixture,
          scheduled.revision,
          scheduled.scheduledAt,
          1,
        );
        const claim = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          let result: Awaited<ReturnType<PublishingRepository["claimJob"]>>;
          try {
            result = await new PublishingRepository(
              tx as unknown as AppTx,
              fixture.workspaceId,
            ).claimJob({
              jobId: scheduled.jobId,
              now: new Date(Date.parse(scheduled.scheduledAt) + 1_000),
              leaseUntil: new Date(Date.parse(scheduled.scheduledAt) + 61_000),
            });
          } finally {
            claimHasLock();
          }
          await claimGate;
          return result;
        });
        transactions.push(claim);
        await claimLocked;

        const rescheduling = db.transaction(async (tx) => {
          const [backend] = resultRows<{ pid: number | string }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
          );
          if (!backend)
            throw new Error("PostgreSQL backend PID was unavailable");
          rescheduleWaitingForWorkspace(Number(backend.pid));
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return fixture.service.reviewReschedule(
            tx as unknown as AppTx,
            fixture.context,
            input,
          );
        });
        transactions.push(rescheduling);
        await waitUntilBackendIsBlockedOnLock(await rescheduleWaiting);
        finishClaim();

        await expect(claim).resolves.toMatchObject({
          id: scheduled.jobId,
          placementId: fixture.reviewed.placementId,
          fence: 1,
        });
        await expect(rescheduling).rejects.toMatchObject({ code: "CONFLICT" });

        const [state] = await client<
          {
            placement_state: string;
            revision: number;
            approved_digest: string | null;
            job_status: string;
            attempts: number;
            fence: number;
            lease_until: Date | null;
            reason: string | null;
            revision_snapshots: number;
          }[]
        >`
          SELECT p.state AS placement_state, p.current_revision AS revision, p.approved_digest,
            j.status AS job_status, j.attempts, j.fence::int AS fence, j.lease_until, j.reason,
            (SELECT count(*)::int FROM publishing_placement_snapshots next_snapshot
             WHERE next_snapshot.workspace_id=p.workspace_id AND next_snapshot.placement_id=p.id
               AND next_snapshot.revision>p.current_revision) AS revision_snapshots
          FROM publishing_placements p
          JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
          WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
        `;
        expect(state).toMatchObject({
          placement_state: "scheduled",
          revision: scheduled.revision,
          job_status: "leased",
          attempts: 1,
          fence: 1,
          reason: null,
          revision_snapshots: 0,
        });
        expect(state?.approved_digest).not.toBeNull();
        expect(state?.lease_until).not.toBeNull();
      } finally {
        finishClaim();
        await Promise.allSettled(transactions);
        await cleanupFixture(fixture);
      }
    });

    it("allows only one reschedule request to advance a scheduled revision", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      try {
        const scheduled = await scheduleFixture(fixture);
        const requests = [
          rescheduleRequest(
            fixture,
            scheduled.revision,
            scheduled.scheduledAt,
            1,
          ),
          rescheduleRequest(
            fixture,
            scheduled.revision,
            scheduled.scheduledAt,
            2,
          ),
        ];
        const outcomes = await Promise.allSettled(
          requests.map((request) => reviewRescheduleWithLock(fixture, request)),
        );
        const winners = outcomes.filter(
          (outcome) => outcome.status === "fulfilled",
        );
        const rejected = outcomes.filter(
          (outcome) => outcome.status === "rejected",
        );
        expect(winners).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ reason: { code: "CONFLICT" } });

        const winner = winners[0];
        if (winner?.status !== "fulfilled")
          throw new Error("No reschedule request won the current revision");
        expect(winner.value).toMatchObject({
          placementId: fixture.reviewed.placementId,
          revision: scheduled.revision + 1,
          state: "draft",
        });

        const [state] = await client<
          {
            placement_state: string;
            revision: number;
            approved_digest: string | null;
            author_user_id: string | null;
            revision_snapshots: number;
            revision_reviews: number;
            revision_jobs: number;
            retired_status: string;
            retired_reason: string | null;
          }[]
        >`
          SELECT p.state AS placement_state, p.current_revision AS revision, p.approved_digest,
            s.review_author_user_id AS author_user_id,
            (SELECT count(*)::int FROM publishing_placement_snapshots next_snapshot
             WHERE next_snapshot.workspace_id=p.workspace_id AND next_snapshot.placement_id=p.id
               AND next_snapshot.revision=p.current_revision) AS revision_snapshots,
            (SELECT count(*)::int FROM publishing_reviews r
             WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id
               AND r.revision=p.current_revision) AS revision_reviews,
            (SELECT count(*)::int FROM publishing_jobs next_job
             WHERE next_job.workspace_id=p.workspace_id AND next_job.placement_id=p.id
               AND next_job.placement_revision=p.current_revision) AS revision_jobs,
            j.status AS retired_status, j.reason AS retired_reason
          FROM publishing_placements p
          JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id
            AND s.placement_id=p.id AND s.revision=p.current_revision
          JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.id=${scheduled.jobId}::uuid
          WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
        `;
        expect(state).toMatchObject({
          placement_state: "draft",
          revision: scheduled.revision + 1,
          approved_digest: null,
          author_user_id: fixture.context.actor.userId,
          revision_snapshots: 1,
          revision_reviews: 0,
          revision_jobs: 0,
          retired_status: "complete",
          retired_reason: "rescheduled_before_claim",
        });
      } finally {
        await cleanupFixture(fixture);
      }
    });

    it("prevents a claimant from claiming a job after cancellation commits", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let cancellationHasLock!: () => void;
      let finishCancellation!: () => void;
      let claimWaitingForWorkspace!: (pid: number) => void;
      const cancellationLocked = new Promise<void>((resolve) => {
        cancellationHasLock = resolve;
      });
      const cancellationGate = new Promise<void>((resolve) => {
        finishCancellation = resolve;
      });
      const claimWaiting = new Promise<number>((resolve) => {
        claimWaitingForWorkspace = resolve;
      });

      try {
        const scheduled = await scheduleFixture(fixture);

        const cancellation = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          cancellationHasLock();
          await cancellationGate;
          return fixture.service.cancel(
            tx as unknown as AppTx,
            fixture.context,
            {
              requestKey: randomUUID(),
              placementId: fixture.reviewed.placementId,
              expectedRevision: fixture.reviewed.revision,
            },
          );
        });
        await cancellationLocked;

        const claim = db.transaction(async (tx) => {
          const [backend] = resultRows<{ pid: number | string }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
          );
          if (!backend)
            throw new Error("PostgreSQL backend PID was unavailable");
          const pid = Number(backend.pid);
          claimWaitingForWorkspace(pid);
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return new PublishingRepository(
            tx as unknown as AppTx,
            fixture.workspaceId,
          ).claimJob({
            jobId: scheduled.jobId,
            now: new Date(Date.parse(scheduled.scheduledAt) + 1_000),
            leaseUntil: new Date(Date.parse(scheduled.scheduledAt) + 61_000),
          });
        });
        await waitUntilBackendIsBlockedOnLock(await claimWaiting);
        finishCancellation();

        await expect(cancellation).resolves.toMatchObject({
          placementId: fixture.reviewed.placementId,
          revision: fixture.reviewed.revision,
          state: "cancelled",
        });
        await expect(claim).resolves.toBeNull();

        const [state] = await client<
          {
            placement_state: string;
            job_status: string;
            reason: string | null;
          }[]
        >`
          SELECT p.state AS placement_state, j.status AS job_status, j.reason
          FROM publishing_placements p
          JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
          WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
        `;
        expect(state).toEqual({
          placement_state: "cancelled",
          job_status: "complete",
          reason: "cancelled_by_member",
        });
      } finally {
        finishCancellation();
        await cleanupFixture(fixture);
      }
    });

    it("rejects cancellation when a claimant commits its lease first", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let claimHasLock!: () => void;
      let finishClaim!: () => void;
      let cancellationWaitingForWorkspace!: (pid: number) => void;
      const claimLocked = new Promise<void>((resolve) => {
        claimHasLock = resolve;
      });
      const claimGate = new Promise<void>((resolve) => {
        finishClaim = resolve;
      });
      const cancellationWaiting = new Promise<number>((resolve) => {
        cancellationWaitingForWorkspace = resolve;
      });

      try {
        const scheduled = await scheduleFixture(fixture);

        const claim = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          let result: Awaited<ReturnType<PublishingRepository["claimJob"]>>;
          try {
            result = await new PublishingRepository(
              tx as unknown as AppTx,
              fixture.workspaceId,
            ).claimJob({
              jobId: scheduled.jobId,
              now: new Date(Date.parse(scheduled.scheduledAt) + 1_000),
              leaseUntil: new Date(Date.parse(scheduled.scheduledAt) + 61_000),
            });
          } finally {
            claimHasLock();
          }
          await claimGate;
          return result;
        });
        await claimLocked;

        const cancellation = db.transaction(async (tx) => {
          const [backend] = resultRows<{ pid: number | string }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
          );
          if (!backend)
            throw new Error("PostgreSQL backend PID was unavailable");
          const pid = Number(backend.pid);
          cancellationWaitingForWorkspace(pid);
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return fixture.service.cancel(
            tx as unknown as AppTx,
            fixture.context,
            {
              requestKey: randomUUID(),
              placementId: fixture.reviewed.placementId,
              expectedRevision: fixture.reviewed.revision,
            },
          );
        });
        await waitUntilBackendIsBlockedOnLock(await cancellationWaiting);
        finishClaim();

        await expect(claim).resolves.toMatchObject({
          id: scheduled.jobId,
          placementId: fixture.reviewed.placementId,
          fence: 1,
        });
        await expect(cancellation).rejects.toMatchObject({ code: "CONFLICT" });

        const [state] = await client<
          {
            placement_state: string;
            job_status: string;
            attempts: number;
            fence: number;
            lease_until: Date | null;
            reason: string | null;
          }[]
        >`
          SELECT p.state AS placement_state, j.status AS job_status, j.attempts, j.fence::int AS fence, j.lease_until, j.reason
          FROM publishing_placements p
          JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id
          WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
        `;
        expect(state).toMatchObject({
          placement_state: "scheduled",
          job_status: "leased",
          attempts: 1,
          fence: 1,
          reason: null,
        });
        expect(state?.lease_until).not.toBeNull();
      } finally {
        finishClaim();
        await cleanupFixture(fixture);
      }
    });

    it("serializes confirmation behind an expiry sweep holding the caller's workspace lock", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let expiryHasLock!: () => void;
      let finishExpiry!: () => void;
      let confirmWaitingForWorkspace!: (pid: number) => void;
      const expiryLocked = new Promise<void>((resolve) => {
        expiryHasLock = resolve;
      });
      const expiryGate = new Promise<void>((resolve) => {
        finishExpiry = resolve;
      });
      const confirmWaiting = new Promise<number>((resolve) => {
        confirmWaitingForWorkspace = resolve;
      });

      try {
        const expiry = db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          expiryHasLock();
          await expiryGate;
          await tx.execute(sql`UPDATE publishing_review_retentions
          SET expires_at=clock_timestamp()-interval '1 second'
          WHERE workspace_id=${fixture.workspaceId}::uuid AND placement_id=${fixture.reviewed.placementId}::uuid`);
          await expirePlacementReviews(
            tx as unknown as AppTx,
            fixture.workspaceId,
          );
        });
        await expiryLocked;

        const confirmation = db.transaction(async (tx) => {
          const [backend] = resultRows<{ pid: number | string }>(
            await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
          );
          const pid = Number((backend as { pid: number | string }).pid);
          confirmWaitingForWorkspace(pid);
          // withWorkspaceMutation would take this lock before invoking confirm.
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
          );
          return fixture.service.confirm(
            tx as unknown as AppTx,
            fixture.context,
            {
              requestKey: randomUUID(),
              placementId: fixture.reviewed.placementId,
              expectedRevision: fixture.reviewed.revision,
              reviewDigest: fixture.reviewed.digest,
            },
          );
        });
        const blockedPid = await confirmWaiting;
        await waitUntilBackendIsBlockedOnLock(blockedPid);
        finishExpiry();
        await expiry;
        await expect(confirmation).rejects.toMatchObject({ code: "CONFLICT" });

        const [state] = await client<
          {
            state: string;
            reviews: number;
            jobs: number;
            released_at: Date | null;
          }[]
        >`
        SELECT p.state,
          (SELECT count(*)::int FROM publishing_reviews r WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id) AS reviews,
          (SELECT count(*)::int FROM publishing_jobs j WHERE j.workspace_id=p.workspace_id AND j.placement_id=p.id) AS jobs,
          h.released_at
        FROM publishing_placements p
        JOIN publishing_review_retentions h ON h.workspace_id=p.workspace_id AND h.placement_id=p.id
        WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.reviewed.placementId}::uuid
      `;
        expect(state).toMatchObject({ state: "draft", reviews: 0, jobs: 0 });
        expect(state?.released_at).not.toBeNull();
      } finally {
        finishExpiry();
        await cleanupFixture(fixture);
      }
    });

    it("allows one of two locked confirmations to schedule and replays the winner's exact job", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      try {
        const confirmWithKey = (requestKey: string) =>
          db.transaction(async (tx) => {
            await tx.execute(
              sql`SELECT id FROM identity_workspaces WHERE id=${fixture.workspaceId} FOR UPDATE`,
            );
            return fixture.service.confirm(
              tx as unknown as AppTx,
              fixture.context,
              {
                requestKey,
                placementId: fixture.reviewed.placementId,
                expectedRevision: fixture.reviewed.revision,
                reviewDigest: fixture.reviewed.digest,
              },
            );
          });
        const winningKey = randomUUID();
        const otherKey = randomUUID();
        const outcomes = await Promise.allSettled([
          confirmWithKey(winningKey),
          confirmWithKey(otherKey),
        ]);
        const winners = outcomes.filter(
          (outcome) => outcome.status === "fulfilled",
        );
        const rejected = outcomes.filter(
          (outcome) => outcome.status === "rejected",
        );
        expect(winners).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ reason: { code: "CONFLICT" } });

        const [winnerIndex] = outcomes.flatMap((outcome, index) =>
          outcome.status === "fulfilled" ? [index] : [],
        );
        const winnerKey = winnerIndex === 0 ? winningKey : otherKey;
        const winner = (
          winners[0] as PromiseFulfilledResult<
            Awaited<ReturnType<typeof confirmWithKey>>
          >
        ).value;
        const replay = await confirmWithKey(winnerKey);
        expect(replay).toEqual(winner);

        const [counts] = await client<{ reviews: number; jobs: number }[]>`
        SELECT
          (SELECT count(*)::int FROM publishing_reviews WHERE workspace_id=${fixture.workspaceId}::uuid AND placement_id=${fixture.reviewed.placementId}::uuid) AS reviews,
          (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${fixture.workspaceId}::uuid AND placement_id=${fixture.reviewed.placementId}::uuid) AS jobs
      `;
        expect(counts).toEqual({ reviews: 1, jobs: 1 });
      } finally {
        await cleanupFixture(fixture);
      }
    });
  },
);
