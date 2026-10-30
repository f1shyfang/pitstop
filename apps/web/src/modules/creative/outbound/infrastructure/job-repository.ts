import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  DurableJob,
  IdSource,
  ProviderEvidence,
} from "../application/ports";
import type { Attempt } from "../domain/execution";
import { outboundAttempts, outboundJobs } from "./schema";

const LEASE_MS = 45_000;
const ATTEMPT_MS = 30_000;
const MAX_ATTEMPTS = 3;

export type PersistedAttemptState =
  | "prepared"
  | "dispatched"
  | "unknown"
  | "succeeded"
  | "failed"
  | "expired";
export type AttemptRecord = Attempt &
  Readonly<{ providerEvidence?: ProviderEvidence }>;

function date(value: Date): number {
  const milliseconds = value.getTime();
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0)
    throw new Error("Invalid clock value.");
  return milliseconds;
}

function toDurableJob(row: typeof outboundJobs.$inferSelect): DurableJob {
  return {
    id: row.id,
    scope: { workspaceId: row.workspaceId, actorId: row.actorId },
    kind: row.kind as DurableJob["kind"],
    state: row.state as DurableJob["state"],
    cycle: row.cycle,
    attemptCount: row.attemptCount,
    fence: row.fence,
    leaseToken: row.leaseToken,
    deadline: row.deadline,
    disposition: row.disposition,
  };
}

function isCurrentLease(
  row: typeof outboundJobs.$inferSelect | undefined,
  fence: number,
  leaseToken: string,
): row is typeof outboundJobs.$inferSelect {
  return (
    !!row &&
    row.state === "running" &&
    row.fence === fence &&
    row.leaseToken === leaseToken
  );
}

/**
 * Durable worker lease and attempt operations. Call every mutating method inside
 * the workspace transaction supplied by the trusted runner.
 */
export function outboundJobRepository(ids: IdSource = { next: randomUUID }) {
  return {
    async runnableIds(tx: AppTx, maxJobs: 1 | 2, now: Date): Promise<string[]> {
      date(now);
      const rows = await tx
        .select({ id: outboundJobs.id })
        .from(outboundJobs)
        .where(
          and(
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
            lte(outboundJobs.availableAt, now),
            lte(outboundJobs.createdAt, now),
            or(
              isNull(outboundJobs.leaseUntil),
              lte(outboundJobs.leaseUntil, now),
            ),
          ),
        )
        .orderBy(asc(outboundJobs.availableAt), asc(outboundJobs.createdAt))
        .limit(maxJobs);
      return rows.map((row) => row.id);
    },

    async claim(
      tx: AppTx,
      jobId: string,
      now: Date,
    ): Promise<DurableJob | null> {
      date(now);
      const [row] = await tx
        .select()
        .from(outboundJobs)
        .where(eq(outboundJobs.id, jobId))
        .for("update");
      if (
        !row ||
        !["queued", "running", "settling"].includes(row.state) ||
        row.availableAt > now ||
        (row.leaseUntil && row.leaseUntil > now)
      )
        return null;
      const leaseToken = ids.next();
      const recoveringSettlement = row.state === "settling";
      const [claimed] = await tx
        .update(outboundJobs)
        .set({
          state: recoveringSettlement ? "settling" : "running",
          fence: recoveringSettlement ? row.fence : row.fence + 1,
          leaseToken,
          leaseUntil: new Date(now.getTime() + LEASE_MS),
        })
        .where(
          and(eq(outboundJobs.id, row.id), eq(outboundJobs.fence, row.fence)),
        )
        .returning();
      return claimed ? toDurableJob(claimed) : null;
    },

    async renewLease(
      tx: AppTx,
      jobId: string,
      fence: number,
      leaseToken: string,
      now: Date,
    ): Promise<boolean> {
      date(now);
      const [updated] = await tx
        .update(outboundJobs)
        .set({ leaseUntil: new Date(now.getTime() + LEASE_MS) })
        .where(
          and(
            eq(outboundJobs.id, jobId),
            eq(outboundJobs.state, "running"),
            eq(outboundJobs.fence, fence),
            eq(outboundJobs.leaseToken, leaseToken),
            gt(outboundJobs.deadline, now),
          ),
        )
        .returning({ id: outboundJobs.id });
      return !!updated;
    },

    async attempts(tx: AppTx, jobId: string): Promise<Attempt[]> {
      const rows = await tx
        .select()
        .from(outboundAttempts)
        .where(eq(outboundAttempts.jobId, jobId))
        .orderBy(asc(outboundAttempts.ordinal));
      return rows.map((row) => ({
        ordinal: row.ordinal,
        fence: row.fence,
        key: row.attemptKey,
        deadline: date(row.deadline),
        state: attemptState(row.state),
      }));
    },

    async attemptRecords(tx: AppTx, jobId: string): Promise<AttemptRecord[]> {
      const rows = await tx
        .select()
        .from(outboundAttempts)
        .where(eq(outboundAttempts.jobId, jobId))
        .orderBy(asc(outboundAttempts.ordinal));
      return rows.map((row) => ({
        ordinal: row.ordinal,
        fence: row.fence,
        key: row.attemptKey,
        deadline: date(row.deadline),
        state: attemptState(row.state),
        ...(row.providerEvidence
          ? { providerEvidence: row.providerEvidence }
          : {}),
      }));
    },

    async prepareAttempt(
      tx: AppTx,
      job: DurableJob,
      now: Date,
    ): Promise<{
      ordinal: number;
      key: string;
      fence: number;
      deadline: Date;
    } | null> {
      date(now);
      const [row] = await tx
        .select()
        .from(outboundJobs)
        .where(eq(outboundJobs.id, job.id))
        .for("update");
      if (!isCurrentLease(row, job.fence, job.leaseToken ?? "")) return null;
      const previous = await this.attempts(tx, job.id);
      if (previous.length >= MAX_ATTEMPTS) return null;
      const ordinal = previous.length + 1;
      const key = ids.next();
      const deadline = new Date(
        Math.min(job.deadline.getTime(), now.getTime() + ATTEMPT_MS),
      );
      await tx.insert(outboundAttempts).values({
        workspaceId: job.scope.workspaceId,
        actorId: job.scope.actorId,
        jobId: job.id,
        ordinal,
        fence: job.fence,
        attemptKey: key,
        state: "prepared",
        deadline,
      });
      await tx
        .update(outboundJobs)
        .set({ attemptCount: ordinal })
        .where(
          and(eq(outboundJobs.id, job.id), eq(outboundJobs.fence, job.fence)),
        );
      return { ordinal, key, fence: job.fence, deadline };
    },

    async markDispatched(
      tx: AppTx,
      job: DurableJob,
      attemptKey: string,
    ): Promise<boolean> {
      const [updated] = await tx
        .update(outboundAttempts)
        .set({ state: "dispatched" })
        .where(
          and(
            eq(outboundAttempts.workspaceId, job.scope.workspaceId),
            eq(outboundAttempts.jobId, job.id),
            eq(outboundAttempts.fence, job.fence),
            eq(outboundAttempts.attemptKey, attemptKey),
            eq(outboundAttempts.state, "prepared"),
          ),
        )
        .returning({ id: outboundAttempts.id });
      return !!updated;
    },

    async saveProviderEvidence(
      tx: AppTx,
      job: DurableJob,
      attemptKey: string,
      evidence: ProviderEvidence,
    ): Promise<boolean> {
      const [updated] = await tx
        .update(outboundAttempts)
        .set({ providerEvidence: evidence })
        .where(
          and(
            eq(outboundAttempts.workspaceId, job.scope.workspaceId),
            eq(outboundAttempts.jobId, job.id),
            eq(outboundAttempts.fence, job.fence),
            eq(outboundAttempts.attemptKey, attemptKey),
            inArray(outboundAttempts.state, ["dispatched", "unknown"]),
          ),
        )
        .returning({ id: outboundAttempts.id });
      return !!updated;
    },

    async recordAttempt(
      tx: AppTx,
      job: DurableJob,
      attemptKey: string,
      state: Extract<
        PersistedAttemptState,
        "unknown" | "succeeded" | "failed" | "expired"
      >,
    ): Promise<boolean> {
      const [updated] = await tx
        .update(outboundAttempts)
        .set({ state })
        .where(
          and(
            eq(outboundAttempts.workspaceId, job.scope.workspaceId),
            eq(outboundAttempts.jobId, job.id),
            eq(outboundAttempts.fence, job.fence),
            eq(outboundAttempts.attemptKey, attemptKey),
            inArray(outboundAttempts.state, [
              "prepared",
              "dispatched",
              "unknown",
            ]),
          ),
        )
        .returning({ id: outboundAttempts.id });
      return !!updated;
    },

    async recordAttemptState(
      tx: AppTx,
      job: DurableJob,
      attemptKey: string,
      state: Extract<
        PersistedAttemptState,
        "unknown" | "succeeded" | "failed" | "expired"
      >,
    ): Promise<boolean> {
      const [current] = await tx
        .select({ id: outboundJobs.id })
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.state, "running"),
            eq(outboundJobs.fence, job.fence),
            eq(outboundJobs.leaseToken, job.leaseToken ?? ""),
          ),
        )
        .limit(1);
      if (!current) return false;
      const [updated] = await tx
        .update(outboundAttempts)
        .set({ state })
        .where(
          and(
            eq(outboundAttempts.workspaceId, job.scope.workspaceId),
            eq(outboundAttempts.jobId, job.id),
            eq(outboundAttempts.attemptKey, attemptKey),
            inArray(outboundAttempts.state, [
              "prepared",
              "dispatched",
              "unknown",
            ]),
          ),
        )
        .returning({ id: outboundAttempts.id });
      return !!updated;
    },

    async transition(
      tx: AppTx,
      job: DurableJob,
      state: "queued" | "settling" | "failed" | "blocked" | "cancelled",
      availableAt?: Date,
      disposition?: string,
    ): Promise<boolean> {
      if (availableAt) date(availableAt);
      const active = state === "settling";
      const [updated] = await tx
        .update(outboundJobs)
        .set({
          state,
          ...(state === "queued" ? { availableAt } : {}),
          ...(active ? {} : { leaseToken: null, leaseUntil: null }),
          ...(disposition ? { disposition } : {}),
        })
        .where(
          and(
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.state, "running"),
            eq(outboundJobs.fence, job.fence),
            eq(outboundJobs.leaseToken, job.leaseToken ?? ""),
          ),
        )
        .returning({ id: outboundJobs.id });
      return !!updated;
    },

    async releaseLease(
      tx: AppTx,
      job: DurableJob,
      availableAt: Date,
    ): Promise<boolean> {
      date(availableAt);
      const [updated] = await tx
        .update(outboundJobs)
        .set({
          state: "queued",
          leaseToken: null,
          leaseUntil: null,
          availableAt,
        })
        .where(
          and(
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.state, "running"),
            eq(outboundJobs.fence, job.fence),
            eq(outboundJobs.leaseToken, job.leaseToken ?? ""),
          ),
        )
        .returning({ id: outboundJobs.id });
      return !!updated;
    },

    async fenceCompletion(
      tx: AppTx,
      jobId: string,
      fence: number,
      leaseToken: string,
    ): Promise<boolean> {
      const [row] = await tx
        .select({ id: outboundJobs.id })
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.id, jobId),
            eq(outboundJobs.state, "running"),
            eq(outboundJobs.fence, fence),
            eq(outboundJobs.leaseToken, leaseToken),
          ),
        )
        .limit(1);
      return !!row;
    },
  };
}

function attemptState(value: string): Attempt["state"] {
  switch (value) {
    case "prepared":
    case "dispatched":
    case "unknown":
    case "succeeded":
      return value;
    case "failed":
      return "transient_failed";
    case "expired":
      return "timed_out_fenced";
    default:
      throw new Error("Invalid persisted attempt state.");
  }
}
