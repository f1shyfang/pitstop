import "server-only";
import { randomUUID } from "node:crypto";
import type { AppTx } from "@/lib/db";
import { decideAttempt } from "../domain/execution";
import type { Disposition } from "../domain/model";
import {
  assertReviewReferences,
  checkGenerationShape,
  providerContext,
  reviewContext,
  structuralFindings,
} from "../domain/policies";
import { outboundJobRepository } from "../infrastructure/job-repository";
import { outboundWorkerPersistence } from "../infrastructure/worker-content-repository";
import type {
  BillingPort,
  Clock,
  DurableJob,
  GenerationProvider,
  IdSource,
  ProviderEvidence,
  SemanticReviewer,
  WorkspaceTransactions,
} from "./ports";

type JobRepository = ReturnType<typeof outboundJobRepository>;
type Worker = ReturnType<typeof outboundWorkerPersistence>;
type Work = Awaited<ReturnType<Worker["loadWork"]>>;
type Lease = Readonly<{
  workspaceId: string;
  jobId: string;
  fence: number;
  leaseToken: string;
}>;
type ServiceTransactions = Pick<
  WorkspaceTransactions<AppTx>,
  "serviceMutation"
>;
type WorkerFactory = (
  tx: AppTx,
  lease: Lease,
  versions?: Readonly<{ generatorVersion: string; validatorVersion: string }>,
) => Worker;

export type OutboundRunnerConfig = Readonly<{
  generationEnabled: boolean;
  generatorVersion: string;
  generationModelVersion: string;
  reviewerModelVersion: string;
  settingsVersion: string;
  promptVersion: string;
  schemaVersion: string;
  validatorVersion: string;
}>;

export type OutboundRunnerDependencies = Readonly<{
  discoverRunnableIds(maxJobs: 1 | 2, now: Date): Promise<readonly string[]>;
  transactions: ServiceTransactions;
  jobs?: JobRepository;
  worker?: WorkerFactory;
  generationProvider: GenerationProvider;
  semanticReviewer: SemanticReviewer;
  billing: BillingPort<AppTx>;
  clock: Clock;
  ids?: IdSource;
  config: OutboundRunnerConfig;
}>;

export type RunnerSummary = Readonly<{
  examined: number;
  claimed: number;
  completed: number;
  deferred: number;
  needsAttention: number;
}>;

type Claim = Readonly<{
  job: DurableJob;
  work?: Work;
  staged?: Awaited<ReturnType<Worker["readStagedGeneration"]>>;
}>;

const idSource: IdSource = { next: randomUUID };
const stableCommandKey = (requestId: string, action: string) =>
  `${requestId}:${action}`;

function leaseFor(job: DurableJob): Lease {
  if (!job.leaseToken) throw new Error("Claimed job has no lease token.");
  return {
    workspaceId: job.scope.workspaceId,
    jobId: job.id,
    fence: job.fence,
    leaseToken: job.leaseToken,
  };
}

function activeVersions(config: OutboundRunnerConfig) {
  return {
    generatorVersion: config.generatorVersion,
    validatorVersion: config.validatorVersion,
  } as const;
}

function abortAt(
  deadline: Date,
  now: number,
): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const wait = Math.max(0, deadline.getTime() - now);
  const timer = setTimeout(() => controller.abort(), wait);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function providerEvidence(
  requestKey: string,
  modelVersion: string,
  settingsVersion: string,
): ProviderEvidence {
  return { requestKey, modelVersion, settingsVersion };
}

/** Runs only previously admitted jobs. It never creates quotes or fixture data. */
export async function runOutboundJobs(
  dependencies: OutboundRunnerDependencies,
  maxJobs: 1 | 2,
): Promise<RunnerSummary> {
  const jobs =
    dependencies.jobs ?? outboundJobRepository(dependencies.ids ?? idSource);
  const workerFor = dependencies.worker ?? outboundWorkerPersistence;
  const now = dependencies.clock.now();
  const ids = await dependencies.discoverRunnableIds(maxJobs, now);
  const summary = {
    examined: ids.length,
    claimed: 0,
    completed: 0,
    deferred: 0,
    needsAttention: 0,
  };
  for (const id of ids.slice(0, maxJobs)) {
    const claim = await dependencies.transactions.serviceMutation(
      id,
      async (tx) => {
        const job = await jobs.claim(tx, id, dependencies.clock.now());
        if (!job) return null;
        if (
          job.kind === "generation" &&
          job.state !== "settling" &&
          !dependencies.config.generationEnabled
        )
          return { job, disabled: true as const };
        const worker = workerFor(
          tx,
          leaseFor(job),
          activeVersions(dependencies.config),
        );
        const staged =
          job.kind === "generation"
            ? await worker.readStagedGeneration()
            : null;
        if (job.state === "settling") return { job, staged };
        const work = staged ? undefined : await worker.loadWork();
        return { job, staged, work };
      },
    );
    if (!claim) continue;
    summary.claimed += 1;
    if ("disabled" in claim) {
      await dependencies.transactions.serviceMutation(id, async (tx) =>
        jobs.releaseLease(tx, claim.job, dependencies.clock.now()),
      );
      summary.deferred += 1;
      continue;
    }
    const result = await executeClaim(dependencies, jobs, workerFor, claim);
    if (result === "completed") summary.completed += 1;
    else if (result === "deferred") summary.deferred += 1;
    else summary.needsAttention += 1;
  }
  return summary;
}

async function executeClaim(
  dependencies: OutboundRunnerDependencies,
  jobs: JobRepository,
  workerFor: WorkerFactory,
  claim: Claim,
): Promise<"completed" | "deferred" | "attention"> {
  const { job } = claim;
  if (job.state === "settling") {
    if (job.disposition && job.disposition !== "publish")
      return compensateSettlingGeneration(
        dependencies,
        workerFor,
        job,
        asDiscardDisposition(job.disposition),
      );
    if (!claim.staged)
      return compensateSettlingGeneration(
        dependencies,
        workerFor,
        job,
        "failed",
      );
    return processStagedGeneration(dependencies, workerFor, job, claim.staged);
  }
  if (claim.staged)
    return processStagedGeneration(dependencies, workerFor, job, claim.staged);
  const work = claim.work;
  if (!work) return "attention";
  if (
    work.kind === "generation" &&
    work.fingerprint.generatorVersion !== dependencies.config.generatorVersion
  ) {
    await discardGenerationWithoutDispatch(
      dependencies,
      jobs,
      workerFor,
      job,
      "discard_obsolete_text",
    );
    return "completed";
  }
  if (
    work.kind === "generation" &&
    (work.context.status !== "clear" ||
      work.context.conflicts.length ||
      work.context.confirmedReviewVersion !== work.context.reviewVersion)
  ) {
    await discardGenerationWithoutDispatch(
      dependencies,
      jobs,
      workerFor,
      job,
      "blocked",
    );
    return "completed";
  }
  if (work.kind === "validation") {
    const findings = structuralFindings(work.text, work.identity.slot);
    if (findings.length) {
      await withWorker(dependencies, workerFor, job, (worker) =>
        worker.completeValidation({
          id: work.validationId,
          identity: work.identity,
          status: "block",
          findings,
          mappings: [],
        }),
      );
      return "completed";
    }
    if (
      work.identity.validatorVersion !== dependencies.config.validatorVersion
    ) {
      await failJob(dependencies, jobs, job, work);
      return "attention";
    }
  }
  const records = await dependencies.transactions.serviceMutation(
    job.id,
    (tx) => jobs.attemptRecords(tx, job.id),
  );
  const last = records.at(-1);
  if (last && (last.state === "dispatched" || last.state === "unknown")) {
    const evidence = last.providerEvidence;
    const reconciliation = evidence
      ? work.kind === "generation"
        ? await dependencies.generationProvider.reconcile(evidence)
        : await dependencies.semanticReviewer.reconcile(evidence)
      : "unknown";
    const at = dependencies.clock.now();
    if (reconciliation === "completed") {
      if (work.kind === "generation") {
        const staged = await withWorker(
          dependencies,
          workerFor,
          job,
          (worker) => worker.readStagedGeneration(),
        );
        if (staged)
          return finalizeStagedGeneration(dependencies, workerFor, job);
      }
      await failJob(dependencies, jobs, job, work);
      return "attention";
    }
    if (reconciliation === "absent") {
      if (evidence && work.kind === "generation")
        await dependencies.generationProvider
          .cancel(evidence)
          .catch(() => undefined);
      await markAttempt(dependencies, jobs, job, last.key, "expired");
    } else if (at >= new Date(last.deadline)) {
      // Fencing prevents stale local writes, but an unknown remote outcome is
      // not proof that another provider request is safe to dispatch.
      await markAttempt(dependencies, jobs, job, last.key, "expired");
      await failJob(dependencies, jobs, job, work);
      return "attention";
    } else {
      await markAttempt(dependencies, jobs, job, last.key, "unknown");
      await requeue(dependencies, jobs, job, new Date(last.deadline));
      return "deferred";
    }
  }

  for (;;) {
    const at = dependencies.clock.now();
    const history = await dependencies.transactions.serviceMutation(
      job.id,
      (tx) => jobs.attemptRecords(tx, job.id),
    );
    const decision = decideAttempt({
      now: at.getTime(),
      cycleStartedAt: job.deadline.getTime() - 120_000,
      attempts: history,
    });
    if (decision.action === "failed" || decision.action === "blocked") {
      await failJob(dependencies, jobs, job, work);
      return "attention";
    }
    if (decision.action === "succeeded") {
      if (work.kind === "generation") {
        const staged = await withWorker(
          dependencies,
          workerFor,
          job,
          (worker) => worker.readStagedGeneration(),
        );
        if (staged)
          return finalizeStagedGeneration(dependencies, workerFor, job);
      }
      await failJob(dependencies, jobs, job, work);
      return "attention";
    }
    if (decision.action === "wait") {
      await requeue(dependencies, jobs, job, new Date(decision.until));
      return "deferred";
    }
    if (decision.action === "reconcile") return "deferred";
    if (decision.action === "expire_and_fence") {
      const lastAttempt = history.at(-1);
      if (lastAttempt)
        await markAttempt(dependencies, jobs, job, lastAttempt.key, "expired");
      continue;
    }

    const prepared = await dependencies.transactions.serviceMutation(
      job.id,
      async (tx) => {
        if (
          !job.leaseToken ||
          !(await jobs.renewLease(tx, job.id, job.fence, job.leaseToken, at))
        )
          return null;
        const attempt = await jobs.prepareAttempt(tx, job, at);
        if (!attempt) return null;
        const marked = await jobs.markDispatched(tx, job, attempt.key);
        if (!marked) return null;
        const worker = workerFor(
          tx,
          leaseFor(job),
          activeVersions(dependencies.config),
        );
        const model =
          work.kind === "generation"
            ? dependencies.config.generationModelVersion
            : dependencies.config.reviewerModelVersion;
        const proof = providerEvidence(
          attempt.key,
          model,
          dependencies.config.settingsVersion,
        );
        await worker.saveProviderEvidence(attempt.key, proof);
        return { ...attempt, proof };
      },
    );
    if (!prepared) return "deferred";
    const timeout = abortAt(prepared.deadline, at.getTime());
    let outcome:
      | Awaited<ReturnType<GenerationProvider["generate"]>>
      | Awaited<ReturnType<SemanticReviewer["review"]>>;
    try {
      if (work.kind === "generation") {
        const providerSlots =
          work.operation === "whole_set" &&
          work.draft.mode === "connection_request"
            ? (["note", "note", "note"] as const)
            : work.fingerprint.slots;
        outcome = await dependencies.generationProvider.generate({
          context: providerContext(work.context),
          mode: work.draft.mode,
          slots: providerSlots,
          precedingTexts: work.precedingTexts,
          promptVersion: work.promptVersion,
          schemaVersion: work.schemaVersion,
          attemptKey: prepared.key,
          deadline: prepared.deadline,
          signal: timeout.signal,
        });
      } else {
        const input = {
          context: reviewContext(work.context),
          confirmedFacts: work.context.facts.filter(
            (fact) => fact.classification === "confirmed",
          ),
          precedingTexts: work.kind === "validation" ? work.precedingTexts : [],
          validatorVersion: dependencies.config.validatorVersion,
          attemptKey: prepared.key,
          deadline: prepared.deadline,
          signal: timeout.signal,
        };
        outcome = await dependencies.semanticReviewer.review(
          work.kind === "validation" ? { ...input, text: work.text } : input,
        );
      }
    } catch {
      outcome = {
        ok: false as const,
        failure: {
          kind: "unknown" as const,
          safeCode: "PROVIDER_OUTCOME_UNKNOWN",
          evidence: prepared.proof,
        },
      };
    } finally {
      timeout.clear();
    }
    await withWorker(dependencies, workerFor, job, async (worker) => {
      if (outcome.ok)
        await worker.saveProviderEvidence(prepared.key, outcome.evidence);
      else if (outcome.failure.evidence)
        await worker.saveProviderEvidence(
          prepared.key,
          outcome.failure.evidence,
        );
    });
    if (!outcome.ok) {
      await markAttempt(
        dependencies,
        jobs,
        job,
        prepared.key,
        outcome.failure.kind === "unknown" ? "unknown" : "failed",
      );
      if (outcome.failure.kind === "conflict") {
        await failJob(dependencies, jobs, job, work);
        return "attention";
      }
      if (outcome.failure.kind === "unknown") {
        await requeue(dependencies, jobs, job, prepared.deadline);
        return "deferred";
      }
      if (outcome.failure.kind === "terminal") {
        await failJob(dependencies, jobs, job, work);
        return "attention";
      }
      continue;
    }
    if (work.kind === "context_review") {
      const reviewResult = outcome.value;
      if (!("findings" in reviewResult)) {
        await markAttempt(dependencies, jobs, job, prepared.key, "failed");
        continue;
      }
      try {
        assertReviewReferences(work.context, reviewResult);
      } catch {
        await markAttempt(dependencies, jobs, job, prepared.key, "failed");
        continue;
      }
      await markAttempt(dependencies, jobs, job, prepared.key, "succeeded");
      await withWorker(dependencies, workerFor, job, (worker) =>
        worker.completeContextReview({
          conflicts: reviewResult.conflicts,
          findings: reviewResult.findings,
          mappings: reviewResult.mappings,
        }),
      );
      return "completed";
    }
    if (work.kind === "validation" && "findings" in outcome.value) {
      try {
        assertReviewReferences(work.context, outcome.value);
      } catch {
        await markAttempt(dependencies, jobs, job, prepared.key, "failed");
        continue;
      }
      const result = {
        id: work.validationId,
        identity: work.identity,
        status: outcome.value.findings.some(
          (finding) => finding.severity === "blocking",
        )
          ? ("block" as const)
          : ("pass" as const),
        findings: outcome.value.findings,
        mappings: outcome.value.mappings,
      };
      await markAttempt(dependencies, jobs, job, prepared.key, "succeeded");
      await withWorker(dependencies, workerFor, job, (worker) =>
        worker.completeValidation(result, outcome.value.conflicts),
      );
      return "completed";
    }
    if (work.kind !== "generation" || !("candidates" in outcome.value))
      return "attention";
    const candidates = [...outcome.value.candidates].map((candidate) => ({
      ...candidate,
      factIds: [...candidate.factIds],
    }));
    try {
      checkGenerationShape(
        work.draft.mode,
        candidates,
        work.context,
        work.operation === "slot" ? work.fingerprint.slots[0] : undefined,
      );
    } catch {
      await markAttempt(dependencies, jobs, job, prepared.key, "failed");
      continue;
    }
    await markAttempt(dependencies, jobs, job, prepared.key, "succeeded");
    await withWorker(dependencies, workerFor, job, (worker) =>
      worker.bindSuccessfulProviderEvidence(prepared.key),
    );
    await withWorker(dependencies, workerFor, job, (worker) =>
      worker.stageGeneration(
        {
          candidates,
          conflicts: [...outcome.value.conflicts].map((conflict) => ({
            ...conflict,
            factIds: [...conflict.factIds],
          })),
        },
        outcome.evidence,
      ),
    );
    const staged = await withWorker(dependencies, workerFor, job, (worker) =>
      worker.readStagedGeneration(),
    );
    if (!staged) return "attention";
    return processStagedGeneration(dependencies, workerFor, job, staged);
  }
}

async function finalizeStagedGeneration(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
): Promise<"completed" | "deferred" | "attention"> {
  const obligation = await withWorker(
    dependencies,
    workerFor,
    job,
    async (worker) => {
      if (job.state !== "settling") await worker.beginSettlement();
      return worker.getObligation();
    },
  );
  const settled = await dependencies.transactions.serviceMutation(
    job.id,
    async (tx) =>
      dependencies.billing.settle(
        tx,
        obligation,
        stableCommandKey(obligation.generationRequestId, "settle"),
      ),
  );
  if (settled === "unknown") return "deferred";
  const published = await withWorker(dependencies, workerFor, job, (worker) =>
    worker.publishCandidates(),
  );
  if (published.published) return "completed";
  if (published.disposition === "publish") return "deferred";
  const currentObligation = await withWorker(
    dependencies,
    workerFor,
    job,
    (worker) =>
      worker
        .markUndeliverable(published.disposition)
        .then(() => worker.getObligation()),
  );
  const reversed = await dependencies.transactions.serviceMutation(
    job.id,
    (tx) =>
      dependencies.billing.reverse(
        tx,
        currentObligation,
        stableCommandKey(currentObligation.generationRequestId, "reverse"),
      ),
  );
  if (reversed === "unknown") return "deferred";
  await withWorker(dependencies, workerFor, job, (worker) =>
    worker.finishDiscardedGeneration(published.disposition),
  );
  return published.disposition === "blocked" ? "completed" : "attention";
}

async function processStagedGeneration(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
  staged: NonNullable<Awaited<ReturnType<Worker["readStagedGeneration"]>>>,
): Promise<"completed" | "deferred" | "attention"> {
  if (
    staged.fingerprint.generatorVersion !== dependencies.config.generatorVersion
  )
    return discardStagedGeneration(
      dependencies,
      workerFor,
      job,
      "discard_obsolete_text",
    );
  const disposition = await withWorker(dependencies, workerFor, job, (worker) =>
    worker.blockStagedGenerationConflicts(),
  );
  if (disposition)
    return discardStagedGeneration(dependencies, workerFor, job, disposition);
  return finalizeStagedGeneration(dependencies, workerFor, job);
}

async function discardStagedGeneration(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
  disposition: Exclude<Disposition, "publish">,
): Promise<"completed" | "deferred" | "attention"> {
  const obligation = await withWorker(
    dependencies,
    workerFor,
    job,
    async (worker) => {
      await worker.markUndeliverable(disposition);
      if (job.state !== "settling") await worker.beginSettlement();
      return worker.getObligation();
    },
  );
  return compensateObligation(
    dependencies,
    workerFor,
    job,
    obligation,
    disposition,
  );
}

function asDiscardDisposition(value: string): Exclude<Disposition, "publish"> {
  const allowed: readonly string[] = [
    "discard_obsolete_text",
    "discard_obsolete_context",
    "discard_deleted",
    "discard_access_revoked",
    "blocked",
    "failed",
  ];
  if (!allowed.includes(value))
    throw new Error("Persisted discard disposition is invalid.");
  return value as Exclude<Disposition, "publish">;
}

async function compensateSettlingGeneration(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
  disposition: Exclude<Disposition, "publish">,
): Promise<"completed" | "deferred" | "attention"> {
  const obligation = await withWorker(
    dependencies,
    workerFor,
    job,
    async (worker) => {
      await worker.markUndeliverable(disposition);
      return worker.getObligation();
    },
  );
  return compensateObligation(
    dependencies,
    workerFor,
    job,
    obligation,
    disposition,
  );
}

async function compensateObligation(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
  obligation: Awaited<ReturnType<Worker["getObligation"]>>,
  disposition: Exclude<Disposition, "publish">,
): Promise<"completed" | "deferred" | "attention"> {
  const released = await dependencies.transactions.serviceMutation(
    job.id,
    (tx) =>
      dependencies.billing.release(
        tx,
        obligation,
        stableCommandKey(obligation.generationRequestId, "release"),
      ),
  );
  if (released === "released") {
    await withWorker(dependencies, workerFor, job, (worker) =>
      worker.finishDiscardedGeneration(disposition),
    );
    return disposition === "blocked" ? "completed" : "attention";
  }
  const reversed = await dependencies.transactions.serviceMutation(
    job.id,
    (tx) =>
      dependencies.billing.reverse(
        tx,
        obligation,
        stableCommandKey(obligation.generationRequestId, "reverse"),
      ),
  );
  if (reversed === "reversed") {
    await withWorker(dependencies, workerFor, job, (worker) =>
      worker.finishDiscardedGeneration(disposition),
    );
    return disposition === "blocked" ? "completed" : "attention";
  }
  return "deferred";
}

async function failJob(
  dependencies: OutboundRunnerDependencies,
  jobs: JobRepository,
  job: DurableJob,
  work: Work,
): Promise<void> {
  if (work.kind === "generation") {
    await discardGenerationWithoutDispatch(
      dependencies,
      jobs,
      dependencies.worker ?? outboundWorkerPersistence,
      job,
      "failed",
    );
    return;
  }
  if (work.kind === "validation") {
    await withWorker(
      dependencies,
      dependencies.worker ?? outboundWorkerPersistence,
      job,
      (worker) =>
        worker.completeValidation({
          id: work.validationId,
          identity: work.identity,
          status: "unavailable",
          findings: [
            {
              id: "unavailable",
              code: "UNAVAILABLE",
              severity: "blocking",
              message: "Validation unavailable.",
            },
          ],
          mappings: [],
        }),
    );
    return;
  }
  await withWorker(
    dependencies,
    dependencies.worker ?? outboundWorkerPersistence,
    job,
    (worker) => worker.completeContextReviewUnavailable(),
  );
}

async function discardGenerationWithoutDispatch(
  dependencies: OutboundRunnerDependencies,
  jobs: JobRepository,
  workerFor: WorkerFactory,
  job: DurableJob,
  disposition:
    | "blocked"
    | "failed"
    | "discard_obsolete_text"
    | "discard_obsolete_context",
): Promise<void> {
  await dependencies.transactions.serviceMutation(job.id, async (tx) => {
    await jobs.transition(tx, job, "settling", undefined, disposition);
  });
  const obligation = await withWorker(dependencies, workerFor, job, (worker) =>
    worker.markUndeliverable(disposition).then(() => worker.getObligation()),
  );
  const released = await dependencies.transactions.serviceMutation(
    job.id,
    (tx) =>
      dependencies.billing.release(
        tx,
        obligation,
        stableCommandKey(obligation.generationRequestId, "release"),
      ),
  );
  if (released === "released")
    await withWorker(dependencies, workerFor, job, (worker) =>
      worker.finishDiscardedGeneration(disposition),
    );
}

async function markAttempt(
  dependencies: OutboundRunnerDependencies,
  jobs: JobRepository,
  job: DurableJob,
  key: string,
  state: "unknown" | "succeeded" | "failed" | "expired",
): Promise<void> {
  await dependencies.transactions.serviceMutation(job.id, (tx) =>
    jobs.recordAttemptState(tx, job, key, state).then(() => undefined),
  );
}

async function requeue(
  dependencies: OutboundRunnerDependencies,
  jobs: JobRepository,
  job: DurableJob,
  at: Date,
): Promise<void> {
  await dependencies.transactions.serviceMutation(job.id, (tx) =>
    jobs.transition(tx, job, "queued", at),
  );
}

async function withWorker<T>(
  dependencies: OutboundRunnerDependencies,
  workerFor: WorkerFactory,
  job: DurableJob,
  run: (worker: Worker) => Promise<T>,
): Promise<T> {
  return dependencies.transactions.serviceMutation(job.id, (tx) =>
    run(workerFor(tx, leaseFor(job), activeVersions(dependencies.config))),
  );
}
