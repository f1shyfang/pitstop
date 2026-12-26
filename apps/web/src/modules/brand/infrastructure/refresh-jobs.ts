import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt, gte, lt, or, sql } from "drizzle-orm";
import { identityMemberships } from "@/lib/db/schema";
import { conflictError, notFoundError } from "../domain/errors";
import {
  classifyRefreshJobCleanup,
  defaultRefreshAdmissionLimits,
  evaluateRefreshAdmission,
  initialRefreshQueueMaxAgeMs,
  type RefreshAdmissionDecision,
  type RefreshJobStatus,
} from "../domain/refresh-admission";
import type {
  BrandDatabase,
  BrandDbTransaction,
} from "./drizzle-brand-repository";
import type { WebsiteExtraction } from "./safe-website-extractor";
import {
  brandCommandReceipts,
  brandProfiles,
  brandRefreshJobs,
} from "./schema";

export type RefreshJobRecord = {
  id: string;
  workspaceId: string;
  profileId: string;
  initiatedBy: string;
  websiteSnapshot: string;
  baseKnowledgeRevision: number;
  jobRevision: number;
  status: string;
  attemptCount: number;
  claimToken: string | null;
  leaseExpiresAt: Date | null;
};

export type CreateRefreshInput = {
  workspaceId: string;
  actorId: string;
  expectedRevision: number;
  idempotencyKey: string;
  transaction: object;
};

export type RefreshCleanupReason = "QUEUE_EXPIRED" | "AUTHORIZATION_LOST";
export type RefreshEnqueueResult =
  | {
      jobId: string;
      replayed: boolean;
      decision: { admitted: true };
      cleanupReasons: RefreshCleanupReason[];
    }
  | {
      jobId: null;
      replayed: false;
      decision: Exclude<RefreshAdmissionDecision, { admitted: true }>;
      cleanupReasons: RefreshCleanupReason[];
    };

const activeRefreshStatuses = or(
  eq(brandRefreshJobs.status, "queued"),
  eq(brandRefreshJobs.status, "running"),
);

function asDatabaseDate(value: Date): Date {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime()))
    throw new Error("Database clock returned an invalid timestamp.");
  return result;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
    .join(",")}}`;
}

export function hashRefreshCommand(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

export class BrandRefreshJobs {
  constructor(
    private readonly db: BrandDatabase,
    private readonly now = () => new Date(),
  ) {}

  async enqueue(input: CreateRefreshInput): Promise<RefreshEnqueueResult> {
    const tx = input.transaction as BrandDbTransaction;
    const operation = "refresh.create";
    const payloadHash = hashRefreshCommand({
      operation,
      expectedRevision: input.expectedRevision,
      payload: {},
    });
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${input.workspaceId}:${input.actorId}:${input.idempotencyKey}`}, 0))`,
    );
    const [receiptClock] = await tx
      .select({ now: sql<Date>`clock_timestamp()` })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, input.workspaceId),
          eq(identityMemberships.userId, input.actorId),
        ),
      )
      .limit(1);
    if (!receiptClock)
      throw new Error("Unable to read database clock for authorized member.");
    const receiptNow = asDatabaseDate(receiptClock.now);
    const [receipt] = await tx
      .select()
      .from(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          eq(brandCommandReceipts.actorId, input.actorId),
          eq(brandCommandReceipts.key, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (
      receipt &&
      receipt.createdAt.getTime() >= receiptNow.getTime() - 24 * 60 * 60 * 1000
    ) {
      if (
        receipt.operation !== operation ||
        receipt.payloadHash !== payloadHash
      )
        throw conflictError(
          "Idempotency key was already used with a different command.",
        );
      const result = receipt.response as { jobId: string };
      return {
        jobId: result.jobId,
        replayed: true,
        decision: { admitted: true },
        cleanupReasons: [],
      };
    }
    await tx
      .insert(brandProfiles)
      .values({ workspaceId: input.workspaceId })
      .onConflictDoNothing();
    const [profile] = await tx
      .select()
      .from(brandProfiles)
      .where(eq(brandProfiles.workspaceId, input.workspaceId))
      .for("update")
      .limit(1);
    if (!profile) throw new Error("Brand profile bootstrap failed.");
    const [databaseClock] = await tx
      .select({ now: sql<Date>`clock_timestamp()` })
      .from(brandProfiles)
      .where(eq(brandProfiles.id, profile.id))
      .limit(1);
    if (!databaseClock) throw new Error("Unable to read database clock.");
    const databaseNow = asDatabaseDate(databaseClock.now);
    if (profile.revision !== input.expectedRevision)
      throw conflictError(
        "Brand profile changed. Reload it before refreshing.",
      );
    const website = profile.website as { value?: unknown } | null;
    if (typeof website?.value !== "string")
      throw conflictError("Save a website before refreshing Brand knowledge.");

    const cleanupReasons: RefreshCleanupReason[] = [];
    const activeJobs = await tx
      .select()
      .from(brandRefreshJobs)
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, input.workspaceId),
          activeRefreshStatuses,
        ),
      )
      .orderBy(asc(brandRefreshJobs.createdAt), asc(brandRefreshJobs.id))
      .for("update");
    for (const job of activeJobs) {
      const [membership] = await tx
        .select({ userId: identityMemberships.userId })
        .from(identityMemberships)
        .where(
          and(
            eq(identityMemberships.workspaceId, input.workspaceId),
            eq(identityMemberships.userId, job.initiatedBy),
          ),
        )
        .limit(1);
      const cleanup = classifyRefreshJobCleanup({
        now: databaseNow,
        job: {
          status: job.status as RefreshJobStatus,
          attemptCount: job.attemptCount,
          createdAt: job.createdAt,
        },
        initiatorIsActiveMember: Boolean(membership),
      });
      if (cleanup.action === "retain") continue;
      const [updated] = await tx
        .update(brandRefreshJobs)
        .set({
          status: "failed",
          jobRevision: job.jobRevision + 1,
          claimToken: null,
          leaseExpiresAt: null,
          errorCode: cleanup.errorCode,
          updatedAt: databaseNow,
        })
        .where(
          and(
            eq(brandRefreshJobs.id, job.id),
            eq(brandRefreshJobs.workspaceId, input.workspaceId),
            eq(brandRefreshJobs.status, job.status),
            eq(brandRefreshJobs.jobRevision, job.jobRevision),
          ),
        )
        .returning({ id: brandRefreshJobs.id });
      if (!updated)
        throw conflictError("Refresh job changed while admission was checked.");
      cleanupReasons.push(cleanup.errorCode);
    }

    const rollingStart = new Date(
      databaseNow.getTime() - defaultRefreshAdmissionLimits.rollingWindowMs,
    );
    const admissionJobs = await tx
      .select({
        id: brandRefreshJobs.id,
        status: brandRefreshJobs.status,
        createdAt: brandRefreshJobs.createdAt,
      })
      .from(brandRefreshJobs)
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, input.workspaceId),
          or(
            gte(brandRefreshJobs.createdAt, rollingStart),
            activeRefreshStatuses,
          ),
        ),
      );
    const decision = evaluateRefreshAdmission({
      now: databaseNow,
      jobs: admissionJobs.map((job) => ({
        ...job,
        status: job.status as RefreshJobStatus,
      })),
    });
    if (!decision.admitted)
      return {
        jobId: null,
        replayed: false,
        decision,
        cleanupReasons,
      };

    const receiptExpiry = new Date(databaseNow.getTime() - 24 * 60 * 60 * 1000);
    if (receipt)
      await tx
        .delete(brandCommandReceipts)
        .where(eq(brandCommandReceipts.id, receipt.id));
    await tx
      .delete(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          lt(brandCommandReceipts.createdAt, receiptExpiry),
        ),
      );
    const jobId = randomUUID();
    await tx.insert(brandRefreshJobs).values({
      id: jobId,
      workspaceId: input.workspaceId,
      profileId: profile.id,
      initiatedBy: input.actorId,
      websiteSnapshot: website.value,
      baseKnowledgeRevision: profile.revision,
      status: "queued",
      jobRevision: 1,
      attemptCount: 0,
      createdAt: databaseNow,
      updatedAt: databaseNow,
    });
    await tx.insert(brandCommandReceipts).values({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      key: input.idempotencyKey,
      operation,
      payloadHash,
      response: { jobId },
      createdAt: databaseNow,
    });
    return {
      jobId,
      replayed: false,
      decision,
      cleanupReasons,
    };
  }

  async get(workspaceId: string, jobId: string, transaction?: object) {
    const [job] = transaction
      ? await (transaction as BrandDbTransaction)
          .select()
          .from(brandRefreshJobs)
          .where(
            and(
              eq(brandRefreshJobs.workspaceId, workspaceId),
              eq(brandRefreshJobs.id, jobId),
            ),
          )
          .limit(1)
      : await this.db
          .select()
          .from(brandRefreshJobs)
          .where(
            and(
              eq(brandRefreshJobs.workspaceId, workspaceId),
              eq(brandRefreshJobs.id, jobId),
            ),
          )
          .limit(1);
    if (!job) throw notFoundError();
    return {
      id: job.id,
      status: job.status,
      jobRevision: job.jobRevision,
      baseKnowledgeRevision: job.baseKnowledgeRevision,
      websiteSnapshot: job.websiteSnapshot,
      suggestions: job.suggestions,
      errorCode: job.errorCode,
    };
  }

  async getInTransaction(
    transaction: object,
    workspaceId: string,
    jobId: string,
  ) {
    const tx = transaction as BrandDbTransaction;
    const [job] = await tx
      .select()
      .from(brandRefreshJobs)
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, workspaceId),
          eq(brandRefreshJobs.id, jobId),
        ),
      )
      .limit(1);
    if (!job) throw notFoundError();
    return job;
  }

  async findReceipt(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      operation: string;
      expectedRevision: number;
      payload: unknown;
    },
  ) {
    const tx = transaction as BrandDbTransaction;
    const scopeKey = `${input.workspaceId}:${input.actorId}:${input.idempotencyKey}`;
    const cutoff = new Date(this.now().getTime() - 24 * 60 * 60 * 1000);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${scopeKey}, 0))`,
    );
    const [receipt] = await tx
      .select()
      .from(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          eq(brandCommandReceipts.actorId, input.actorId),
          eq(brandCommandReceipts.key, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return undefined;
    if (receipt.createdAt < cutoff) {
      await tx
        .delete(brandCommandReceipts)
        .where(
          and(
            eq(brandCommandReceipts.workspaceId, input.workspaceId),
            eq(brandCommandReceipts.actorId, input.actorId),
            eq(brandCommandReceipts.key, input.idempotencyKey),
            lt(brandCommandReceipts.createdAt, cutoff),
          ),
        );
      await tx
        .delete(brandCommandReceipts)
        .where(
          and(
            eq(brandCommandReceipts.workspaceId, input.workspaceId),
            lt(brandCommandReceipts.createdAt, cutoff),
          ),
        );
      return undefined;
    }
    const payloadHash = hashRefreshCommand({
      operation: input.operation,
      expectedRevision: input.expectedRevision,
      payload: input.payload,
    });
    if (
      receipt.operation !== input.operation ||
      receipt.payloadHash !== payloadHash
    )
      throw conflictError(
        "Idempotency key was already used with a different command.",
      );
    return receipt.response;
  }

  async storeReceipt(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      operation: string;
      expectedRevision: number;
      payload: unknown;
      response: unknown;
    },
  ) {
    const tx = transaction as BrandDbTransaction;
    const scopeKey = `${input.workspaceId}:${input.actorId}:${input.idempotencyKey}`;
    const cutoff = new Date(this.now().getTime() - 24 * 60 * 60 * 1000);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${scopeKey}, 0))`,
    );
    await tx
      .delete(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          eq(brandCommandReceipts.actorId, input.actorId),
          eq(brandCommandReceipts.key, input.idempotencyKey),
          lt(brandCommandReceipts.createdAt, cutoff),
        ),
      );
    await tx
      .delete(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          lt(brandCommandReceipts.createdAt, cutoff),
        ),
      );
    const [existing] = await tx
      .select({ id: brandCommandReceipts.id })
      .from(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          eq(brandCommandReceipts.actorId, input.actorId),
          eq(brandCommandReceipts.key, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing)
      throw conflictError(
        "Idempotency key was already used with a different command.",
      );
    const payloadHash = hashRefreshCommand({
      operation: input.operation,
      expectedRevision: input.expectedRevision,
      payload: input.payload,
    });
    await tx.insert(brandCommandReceipts).values({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      key: input.idempotencyKey,
      operation: input.operation,
      payloadHash,
      response: input.response,
    });
  }

  async markApplied(
    transaction: object,
    input: { workspaceId: string; jobId: string; jobRevision: number },
  ) {
    const tx = transaction as BrandDbTransaction;
    const [updated] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "applied",
        jobRevision: input.jobRevision + 1,
        updatedAt: this.now(),
      })
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, input.workspaceId),
          eq(brandRefreshJobs.id, input.jobId),
          eq(brandRefreshJobs.jobRevision, input.jobRevision),
          eq(brandRefreshJobs.status, "succeeded"),
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    if (!updated)
      throw conflictError("Refresh result is no longer available to apply.");
  }

  async dismiss(
    transaction: object,
    input: { workspaceId: string; jobId: string; jobRevision: number },
  ) {
    const tx = transaction as BrandDbTransaction;
    const [updated] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "dismissed",
        jobRevision: input.jobRevision + 1,
        claimToken: null,
        leaseExpiresAt: null,
        updatedAt: this.now(),
      })
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, input.workspaceId),
          eq(brandRefreshJobs.id, input.jobId),
          eq(brandRefreshJobs.jobRevision, input.jobRevision),
          or(
            eq(brandRefreshJobs.status, "queued"),
            eq(brandRefreshJobs.status, "running"),
            eq(brandRefreshJobs.status, "succeeded"),
            eq(brandRefreshJobs.status, "failed"),
          ),
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    if (!updated) throw conflictError("Refresh job is already terminal.");
  }

  /** One aggregate under a short, transaction-local budget. Include abandoned
   * jobs in active, but only count work eligible for the scheduler as runnable. */
  async queueMetrics() {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = '500ms'`);
      const jobs = brandRefreshJobs;
      const runnable = sql`${identityMemberships.userId} is not null and (
        (${jobs.status} = 'queued' and ${jobs.attemptCount} < 2) or
        (${jobs.status} = 'running' and ${jobs.leaseExpiresAt} < statement_timestamp())
      )`;
      const [metrics] = await tx
        .select({
          active: sql<number>`count(*)`.mapWith(Number),
          runnable: sql<number>`count(*) filter (where ${runnable})`.mapWith(
            Number,
          ),
          delayed:
            sql<number>`count(*) filter (where ${runnable} and ${jobs.createdAt} < statement_timestamp() - interval '5 minutes')`.mapWith(
              Number,
            ),
          oldestRunnableMs:
            sql<number>`greatest(0, floor(extract(epoch from (statement_timestamp() - min(${jobs.createdAt}) filter (where ${runnable}))) * 1000))`.mapWith(
              Number,
            ),
        })
        .from(jobs)
        .leftJoin(
          identityMemberships,
          and(
            eq(identityMemberships.workspaceId, jobs.workspaceId),
            eq(identityMemberships.userId, jobs.initiatedBy),
          ),
        )
        .where(activeRefreshStatuses);
      if (!metrics) throw new Error("Refresh queue metrics unavailable.");
      return metrics;
    });
  }

  async candidates(
    limit: number,
  ): Promise<
    Array<{ id: string; workspaceId: string; initiatorUserId: string }>
  > {
    const now = this.now();
    const rows = await this.db
      .select({
        id: brandRefreshJobs.id,
        workspaceId: brandRefreshJobs.workspaceId,
        initiatorUserId: brandRefreshJobs.initiatedBy,
      })
      .from(brandRefreshJobs)
      .innerJoin(
        identityMemberships,
        and(
          eq(identityMemberships.workspaceId, brandRefreshJobs.workspaceId),
          eq(identityMemberships.userId, brandRefreshJobs.initiatedBy),
        ),
      )
      .where(
        or(
          and(
            eq(brandRefreshJobs.status, "queued"),
            lt(brandRefreshJobs.attemptCount, 2),
          ),
          and(
            eq(brandRefreshJobs.status, "running"),
            lt(brandRefreshJobs.attemptCount, 2),
            lt(brandRefreshJobs.leaseExpiresAt, now),
          ),
          and(
            eq(brandRefreshJobs.status, "running"),
            sql`${brandRefreshJobs.attemptCount} >= 2`,
            lt(brandRefreshJobs.leaseExpiresAt, now),
          ),
        ),
      )
      .orderBy(asc(brandRefreshJobs.createdAt))
      .limit(limit);
    return rows;
  }

  async claimInTransaction(
    transaction: object,
    candidate: { id: string; workspaceId: string; initiatorUserId: string },
  ): Promise<{ job: RefreshJobRecord | null; expired: boolean }> {
    const tx = transaction as BrandDbTransaction;
    const [clock] = await tx
      .select({ now: sql<Date>`clock_timestamp()` })
      .from(brandRefreshJobs)
      .where(
        and(
          eq(brandRefreshJobs.id, candidate.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.initiatedBy, candidate.initiatorUserId),
        ),
      )
      .limit(1);
    if (!clock) return { job: null, expired: false };
    const databaseNow = asDatabaseDate(clock.now);
    const now = this.now();
    const [exhausted] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "failed",
        jobRevision: sql`${brandRefreshJobs.jobRevision} + 1`,
        claimToken: null,
        leaseExpiresAt: null,
        errorCode: "LEASE_EXPIRED",
        updatedAt: now,
      })
      .where(
        and(
          eq(brandRefreshJobs.id, candidate.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.initiatedBy, candidate.initiatorUserId),
          eq(brandRefreshJobs.status, "running"),
          sql`${brandRefreshJobs.attemptCount} >= 2`,
          lt(brandRefreshJobs.leaseExpiresAt, now),
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    if (exhausted) return { job: null, expired: true };
    const [expiredQueue] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "failed",
        jobRevision: sql`${brandRefreshJobs.jobRevision} + 1`,
        claimToken: null,
        leaseExpiresAt: null,
        errorCode: "QUEUE_EXPIRED",
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(brandRefreshJobs.id, candidate.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.initiatedBy, candidate.initiatorUserId),
          eq(brandRefreshJobs.status, "queued"),
          eq(brandRefreshJobs.attemptCount, 0),
          sql`${brandRefreshJobs.createdAt} <= clock_timestamp() - (${initialRefreshQueueMaxAgeMs} * interval '1 millisecond')`,
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    if (expiredQueue) return { job: null, expired: true };
    const [job] = await tx
      .select()
      .from(brandRefreshJobs)
      .where(
        and(
          eq(brandRefreshJobs.id, candidate.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.initiatedBy, candidate.initiatorUserId),
          or(
            and(
              eq(brandRefreshJobs.status, "queued"),
              lt(brandRefreshJobs.attemptCount, 2),
            ),
            and(
              eq(brandRefreshJobs.status, "running"),
              lt(brandRefreshJobs.attemptCount, 2),
              lt(brandRefreshJobs.leaseExpiresAt, now),
            ),
          ),
        ),
      )
      .for("update", { skipLocked: true })
      .limit(1);
    if (!job) return { job: null, expired: false };
    const claimToken = randomUUID();
    const [claimed] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "running",
        jobRevision: job.jobRevision + 1,
        attemptCount: job.attemptCount + 1,
        claimToken,
        leaseExpiresAt: new Date(now.getTime() + 60_000),
        updatedAt: now,
        errorCode: null,
      })
      .where(
        and(
          eq(brandRefreshJobs.id, job.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.jobRevision, job.jobRevision),
          eq(brandRefreshJobs.status, job.status),
          eq(brandRefreshJobs.attemptCount, job.attemptCount),
          or(
            eq(brandRefreshJobs.status, "running"),
            gt(brandRefreshJobs.attemptCount, 0),
            sql`${brandRefreshJobs.createdAt} > clock_timestamp() - (${initialRefreshQueueMaxAgeMs} * interval '1 millisecond')`,
          ),
        ),
      )
      .returning();
    if (claimed) return { job: this.toRecord(claimed), expired: false };

    // Recheck after the locked selection: a fresh queue can cross the age
    // boundary while waiting for its row lock. The final claim update above
    // also has the database-time predicate, so an expired row cannot start.
    const [expiredAfterLock] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "failed",
        jobRevision: sql`${brandRefreshJobs.jobRevision} + 1`,
        claimToken: null,
        leaseExpiresAt: null,
        errorCode: "QUEUE_EXPIRED",
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(brandRefreshJobs.id, job.id),
          eq(brandRefreshJobs.workspaceId, candidate.workspaceId),
          eq(brandRefreshJobs.initiatedBy, candidate.initiatorUserId),
          eq(brandRefreshJobs.jobRevision, job.jobRevision),
          eq(brandRefreshJobs.status, "queued"),
          eq(brandRefreshJobs.attemptCount, 0),
          sql`${brandRefreshJobs.createdAt} <= clock_timestamp() - (${initialRefreshQueueMaxAgeMs} * interval '1 millisecond')`,
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    return { job: null, expired: Boolean(expiredAfterLock) };
  }

  async completeInTransaction(
    transaction: object,
    job: RefreshJobRecord,
    extraction: WebsiteExtraction,
  ): Promise<boolean> {
    const tx = transaction as BrandDbTransaction;
    const [updated] = await tx
      .update(brandRefreshJobs)
      .set({
        status: "succeeded",
        suggestions: extraction.suggestions,
        adapterVersion: extraction.adapterVersion,
        jobRevision: job.jobRevision + 1,
        claimToken: null,
        leaseExpiresAt: null,
        updatedAt: this.now(),
        errorCode: null,
      })
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, job.workspaceId),
          eq(brandRefreshJobs.id, job.id),
          eq(brandRefreshJobs.claimToken, job.claimToken!),
          eq(brandRefreshJobs.status, "running"),
          sql`${brandRefreshJobs.leaseExpiresAt} > ${this.now().toISOString()}::timestamptz`,
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    return Boolean(updated);
  }

  async failInTransaction(
    transaction: object,
    job: RefreshJobRecord,
    code: string,
  ): Promise<boolean> {
    const tx = transaction as BrandDbTransaction;
    const [updated] = await tx
      .update(brandRefreshJobs)
      .set({
        status: job.attemptCount < 2 ? "queued" : "failed",
        jobRevision: job.jobRevision + 1,
        claimToken: null,
        leaseExpiresAt: null,
        updatedAt: this.now(),
        errorCode: code.slice(0, 80),
      })
      .where(
        and(
          eq(brandRefreshJobs.workspaceId, job.workspaceId),
          eq(brandRefreshJobs.id, job.id),
          eq(brandRefreshJobs.claimToken, job.claimToken!),
          eq(brandRefreshJobs.status, "running"),
          sql`${brandRefreshJobs.leaseExpiresAt} > ${this.now().toISOString()}::timestamptz`,
        ),
      )
      .returning({ id: brandRefreshJobs.id });
    return Boolean(updated);
  }

  private toRecord(
    row: typeof brandRefreshJobs.$inferSelect,
  ): RefreshJobRecord {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      profileId: row.profileId,
      initiatedBy: row.initiatedBy,
      websiteSnapshot: row.websiteSnapshot,
      baseKnowledgeRevision: row.baseKnowledgeRevision,
      jobRevision: row.jobRevision,
      status: row.status,
      attemptCount: row.attemptCount,
      claimToken: row.claimToken,
      leaseExpiresAt: row.leaseExpiresAt,
    };
  }
}

export class DurableBrandExtractionPort {
  readonly adapterVersion = "public-metadata-v1";
  constructor(private readonly jobs: BrandRefreshJobs) {}

  enqueue(input: CreateRefreshInput) {
    return this.jobs.enqueue(input);
  }

  get(workspaceId: string, jobId: string, transaction: object) {
    return this.jobs.get(workspaceId, jobId, transaction);
  }

  findReceipt(
    transaction: object,
    input: Parameters<BrandRefreshJobs["findReceipt"]>[1],
  ) {
    return this.jobs.findReceipt(transaction, input);
  }

  storeReceipt(
    transaction: object,
    input: Parameters<BrandRefreshJobs["storeReceipt"]>[1],
  ) {
    return this.jobs.storeReceipt(transaction, input);
  }

  markApplied(
    transaction: object,
    input: Parameters<BrandRefreshJobs["markApplied"]>[1],
  ) {
    return this.jobs.markApplied(transaction, input);
  }

  dismiss(
    transaction: object,
    input: Parameters<BrandRefreshJobs["dismiss"]>[1],
  ) {
    return this.jobs.dismiss(transaction, input);
  }
}
