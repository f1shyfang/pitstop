import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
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
