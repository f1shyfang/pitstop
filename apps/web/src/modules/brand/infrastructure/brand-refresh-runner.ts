import "server-only";
import type { AppTx } from "@/lib/db";
import {
  requireServiceCapability,
  type ServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { appendBrandSystemAudit } from "../presentation/audit";
import type { BrandRefreshRunnerPort } from "../presentation/runtime";
import { emitBrandEvent } from "../presentation/telemetry";
import type { BrandRefreshJobs } from "./refresh-jobs";
import type { WebsiteExtraction } from "./safe-website-extractor";

const BATCH_BUDGET_MS = 18_000;
const MAX_JOBS_PER_INVOCATION = 1;

export type BrandRefreshRunnerAuth = {
  requireCapability(request: Request): ServiceCapability;
  withWorkspaceMutation<T>(
    capability: ServiceCapability,
    job: { workspaceId: string; initiatorUserId: string },
    required: "member",
    run: (transaction: AppTx) => Promise<T>,
  ): Promise<T>;
};

/**
 * Authenticates each internal invocation before looking up work. Every claim
 * and every result write is fenced by a fresh workspace lock and membership
 * check; extraction itself runs after the claim transaction commits.
 */
export class DurableBrandRefreshRunner implements BrandRefreshRunnerPort {
  constructor(
    private readonly jobs: BrandRefreshJobs,
    private readonly extract: (website: string) => Promise<WebsiteExtraction>,
    private readonly now = () => Date.now(),
    private readonly auth: BrandRefreshRunnerAuth = {
      requireCapability: (request) =>
        requireServiceCapability(request, "brand.jobs.run"),
      withWorkspaceMutation: (capability, job, required, run) =>
        withServiceWorkspaceMutation(capability, job, required, (transaction) =>
          run(transaction),
        ),
    },
    private readonly audit: typeof appendBrandSystemAudit = appendBrandSystemAudit,
  ) {}

  async run(request: Request, requestedMaxJobs: number) {
    const capability = this.auth.requireCapability(request);
    // The route currently accepts this field for compatibility, but a Brand
    // invocation deliberately claims at most one job. A scheduler tick must
    // not fan out into multiple unbounded public fetches.
    const requestedLimit = Number.isSafeInteger(requestedMaxJobs)
      ? requestedMaxJobs
      : MAX_JOBS_PER_INVOCATION;
    const maxJobs = Math.min(
      MAX_JOBS_PER_INVOCATION,
      Math.max(1, requestedLimit),
    );
    const result = { claimed: 0, succeeded: 0, failed: 0, fenced: 0 };
    const startedAt = this.now();

    try {
      emitBrandEvent({
        event: "refresh_queue",
        ...(await this.jobs.queueMetrics()),
      });
    } catch {
      emitBrandEvent({ event: "refresh_queue_unavailable" });
    }
    let candidates: Awaited<ReturnType<BrandRefreshJobs["candidates"]>>;
    try {
      candidates = await this.jobs.candidates(maxJobs);
    } catch (error) {
      emitBrandEvent({
        event: "refresh_sweep",
        outcome: "unavailable",
        ...result,
      });
      throw error;
    }
    let offeredSuggestionCount: number | undefined;
    for (const candidate of candidates) {
      if (this.now() - startedAt >= BATCH_BUDGET_MS) break;
      let claimed: Awaited<ReturnType<BrandRefreshJobs["claimInTransaction"]>>;
      try {
        claimed = await this.auth.withWorkspaceMutation(
          capability,
          {
            workspaceId: candidate.workspaceId,
            initiatorUserId: candidate.initiatorUserId,
          },
          "member",
          async (transaction) => {
            const claim = await this.jobs.claimInTransaction(
              transaction,
              candidate,
            );
            if (claim.expired)
              await this.audit(transaction, {
                workspaceId: candidate.workspaceId,
                action: "refresh.job_updated",
              });
            else if (claim.job)
              await this.audit(transaction, {
                workspaceId: candidate.workspaceId,
                action: "refresh.job_updated",
              });
            return claim;
          },
        );
      } catch {
        result.fenced++;
        continue;
      }
      if (claimed.expired) {
        result.failed++;
        continue;
      }
      if (!claimed.job) continue;
      const claimedJob = claimed.job;
      result.claimed++;

      let extracted: WebsiteExtraction;
      try {
        extracted = await this.extract(claimedJob.websiteSnapshot);
      } catch {
        try {
          const failed = await this.auth.withWorkspaceMutation(
            capability,
            {
              workspaceId: claimedJob.workspaceId,
              initiatorUserId: claimedJob.initiatedBy,
            },
            "member",
            async (transaction) => {
              const failed = await this.jobs.failInTransaction(
                transaction,
                claimedJob,
                "EXTRACTION_FAILED",
              );
              if (failed)
                await this.audit(transaction, {
                  workspaceId: claimedJob.workspaceId,
                  action: "refresh.job_updated",
                });
              return failed;
            },
          );
          result[failed ? "failed" : "fenced"]++;
        } catch {
          result.fenced++;
        }
        break;
      }

      try {
        const completed = await this.auth.withWorkspaceMutation(
          capability,
          {
            workspaceId: claimedJob.workspaceId,
            initiatorUserId: claimedJob.initiatedBy,
          },
          "member",
          async (transaction) => {
            const completed = await this.jobs.completeInTransaction(
              transaction,
              claimedJob,
              extracted,
            );
            if (completed)
              await this.audit(transaction, {
                workspaceId: claimedJob.workspaceId,
                action: "refresh.job_updated",
              });
            return completed;
          },
        );
        result[completed ? "succeeded" : "fenced"]++;
        if (completed) offeredSuggestionCount = extracted.suggestions.length;
      } catch {
        result.fenced++;
      }
      break;
    }
    emitBrandEvent({
      event: "refresh_sweep",
      outcome: "completed",
      ...result,
      offeredSuggestionCount,
    });
    return result;
  }
}
