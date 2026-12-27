import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { conflict } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";
import { identityMemberships } from "@/lib/db/schema";
import { decideAttempt } from "../domain/execution";
import { slotsForMode } from "../domain/model";
import {
  assertReviewReferences,
  canonicalGenerationFingerprint,
  checkGenerationShape,
  generationFingerprint,
  precedingRevisions,
  providerContext,
} from "../domain/policies";
import {
  conflictSchema,
  generationFingerprintSchema,
  generationOutputSchema,
  slotSchema,
} from "../domain/schemas";
import {
  advanceDraft,
  blockContext,
  digest,
  insertRevision,
  readDraft,
} from "../infrastructure/drafts";
import {
  outboundAttempts as attempts,
  outboundJobs as jobs,
  outboundReceipts as receipts,
  outboundStaging as staging,
} from "../infrastructure/schema";
import { type OutboundBilling, settle } from "./billing";
import type { OutboundFixture } from "./provider";

// A contradiction can stop a provider before any candidate is produced.
const outcomeSchema = z.union([
  generationOutputSchema,
  z.strictObject({
    conflicts: z.array(conflictSchema).min(1).max(20),
    candidates: z.array(z.never()).length(0),
  }),
]);
type Job = typeof jobs.$inferSelect;
const binding = z.strictObject({
  membershipId: z.uuid(),
  version: z.int().positive(),
  target: slotSchema.optional(),
});

async function dependencies(tx: AppTx, job: Job, version: string) {
  if (!job.draftId) return "discard_deleted";
  const [stage] = await tx
    .select()
    .from(staging)
    .where(
      and(
        eq(staging.jobId, job.id),
        eq(staging.workspaceId, job.workspaceId),
        eq(staging.actorId, job.actorId),
        eq(staging.draftId, job.draftId),
      ),
    );
  if (!stage) return "discard_deleted";
  const saved = binding.parse(stage.payload);
  const [member] = await tx
    .select()
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, job.workspaceId),
        eq(identityMemberships.userId, job.actorId),
        eq(identityMemberships.id, saved.membershipId),
      ),
    );
  if (!member) return "discard_access_revoked";
  const captured = generationFingerprintSchema.parse(stage.fingerprint);
  if (captured.generatorVersion !== version) return "discard_obsolete_context";
  const { context, draft } = await readDraft(
    tx,
    job.workspaceId,
    job.draftId,
    version,
  );
  if (context.status !== "clear") return "blocked";
  if (stage.contextId !== context.id) return "discard_obsolete_context";
  if (draft.version !== saved.version) return "discard_obsolete_text";
  const current = generationFingerprint(
    draft,
    context,
    version,
    saved.target ? [saved.target] : slotsForMode(draft.mode),
  );
  if (
    canonicalGenerationFingerprint(current) !==
    canonicalGenerationFingerprint(captured)
  )
    return "discard_obsolete_text";
  return { draft, context, target: saved.target };
}

export async function finish(
  tx: AppTx,
  billing: OutboundBilling,
  job: Job,
  disposition: string,
) {
  await settle(tx, billing.identity, job, disposition);
  await tx
    .delete(staging)
    .where(
      and(eq(staging.workspaceId, job.workspaceId), eq(staging.jobId, job.id)),
    );
  await tx
    .update(attempts)
    .set({
      state:
        disposition === "publish"
          ? "succeeded"
          : disposition === "expired"
            ? "expired"
            : "failed",
    })
    .where(
      and(
        eq(attempts.workspaceId, job.workspaceId),
        eq(attempts.jobId, job.id),
        eq(attempts.state, "dispatched"),
      ),
    );
}

// A local generation is attempted only once. Re-running the worker after
// lease expiry releases the hold and fences late results, without resending.
export function createOutboundWorker(
  db: AppDb,
  billing: OutboundBilling,
  fixture: OutboundFixture,
) {
  return async function processJob(jobId: string) {
    const locked = async <T>(run: (tx: AppTx, job: Job) => Promise<T>) =>
      db.transaction(async (tx) => {
        const [found] = await tx
          .select({ workspaceId: jobs.workspaceId })
          .from(jobs)
          .where(and(eq(jobs.id, jobId), eq(jobs.kind, "generation")));
        if (!found) throw conflict();
        await tx.execute(
          sql`select id from identity_workspaces where id=${found.workspaceId} for update`,
        );
        const [job] = await tx
          .select()
          .from(jobs)
          .where(
            and(eq(jobs.workspaceId, found.workspaceId), eq(jobs.id, jobId)),
          )
          .for("update");
        if (!job) throw conflict();
        return run(tx, job);
      });

    const claim = await locked(async (tx, job) => {
      if (job.state !== "queued" && job.state !== "running") return;
      const now = Date.now();
      if (
        job.deadline.getTime() <= now ||
        (job.state === "running" &&
          (!job.leaseUntil || job.leaseUntil.getTime() <= now))
      ) {
        await finish(tx, billing, job, "expired");
        return;
      }
      if (
        job.state !== "queued" ||
        job.attemptCount !== 0 ||
        job.availableAt.getTime() > now
      )
        return;
      const work = await dependencies(tx, job, fixture.version);
      if (typeof work === "string") {
        await finish(tx, billing, job, work);
        return;
      }
      const decision = decideAttempt({
        now,
        cycleStartedAt: job.createdAt.getTime(),
        attempts: [],
      });
      if (decision.action !== "dispatch") {
        await finish(tx, billing, job, "expired");
        return;
      }
      const fence = job.fence + 1,
        leaseToken = randomUUID(),
        attemptKey = randomUUID();
      const deadline = new Date(
        Math.min(job.deadline.getTime(), decision.deadline),
      );
      await tx
        .update(jobs)
        .set({
          state: "running",
          leaseToken,
          fence,
          leaseUntil: deadline,
          attemptCount: decision.ordinal,
        })
        .where(eq(jobs.id, job.id));
      await tx.insert(attempts).values({
        jobId,
        workspaceId: job.workspaceId,
        actorId: job.actorId,
        fence,
        ordinal: decision.ordinal,
        attemptKey,
        state: "dispatched",
        deadline,
      });
      return {
        leaseToken,
        fence,
        attemptKey,
        deadline,
        input: {
          context: providerContext(work.context),
          mode: work.draft.mode,
          selective: work.target
            ? {
                slot: work.target,
                current: work.draft.selected[work.target]?.text,
                preceding: precedingRevisions(work.draft, work.target).map(
                  (r) => r.text,
                ),
              }
            : undefined,
          attemptKey,
        },
      };
    });
    if (!claim) return;
    let outcome: unknown;
    try {
      outcome = await fixture.generate(claim.input);
    } catch {
      // The injected local generator has no external effects to reconcile.
      outcome = null;
    }
    await locked(async (tx, job) => {
      if (
        job.state !== "running" ||
        job.fence !== claim.fence ||
        job.leaseToken !== claim.leaseToken
      )
        return;
      const discard = (reason: string) => finish(tx, billing, job, reason);
      if (
        !job.leaseUntil ||
        Date.now() >=
          Math.min(
            claim.deadline.getTime(),
            job.leaseUntil.getTime(),
            job.deadline.getTime(),
          )
      )
        return discard("expired");
      const work = await dependencies(tx, job, fixture.version);
      if (typeof work === "string") return discard(work);
      const result = outcomeSchema.safeParse(outcome);
      if (!result.success) return discard("failed");
      const scope = { workspaceId: job.workspaceId, actorId: job.actorId };
      if (result.data.conflicts.length) {
        try {
          assertReviewReferences(work.context, {
            conflicts: result.data.conflicts,
            mappings: [],
          });
        } catch {
          return discard("failed");
        }
        await blockContext(tx, scope, work.context, result.data.conflicts);
        return discard("blocked");
      }
      try {
        checkGenerationShape(
          work.draft.mode,
          result.data.candidates,
          work.context,
          work.target,
        );
      } catch {
        return discard("failed");
      }
      for (const candidate of result.data.candidates) {
        const revisionId = await insertRevision(
          tx,
          scope,
          work.draft.id,
          candidate.slot,
          candidate.text,
          "generated",
        );
        // Keep a content-free link to the confirmed source snapshot after
        // staging is cleared. Reads require the live revision and workspace.
        await tx.insert(receipts).values({
          ...scope,
          operation: "candidate_context",
          requestKey: revisionId,
          resourceKind: "context",
          resourceId: work.context.id,
          bodyDigest: digest(
            JSON.stringify([job.id, revisionId, work.context.id]),
          ),
        });
      }
      await advanceDraft(tx, work.draft);
      await finish(tx, billing, job, "publish");
    });
  };
}
