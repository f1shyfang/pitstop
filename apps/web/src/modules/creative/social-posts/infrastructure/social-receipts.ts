import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import type { SocialBillingEvidence } from "@/modules/billing/application/consumer-contracts";
import {
  type SocialAttemptReceipt,
  type SocialDeliveryReceipt,
  type SocialMode,
  type SocialOperationId,
  type SocialSettlementLocator,
  socialStageBudget,
} from "../application/ports";
import { canonical } from "../domain/context";
import { SocialPostError } from "../domain/contracts";
import type { Operation } from "../domain/operations";
import type { ResponseObservation } from "./ai";
import {
  socialAttemptReceipts as attempts,
  socialDeliveryReceipts as deliveries,
  socialDeliveryAttempts as links,
} from "./schema";

// A server-approved version names this delivery policy. There is deliberately
// no fallback when the deployment has no settlement or served-model approvals.
export type SocialReceiptPolicy = {
  platform?: "x" | "linkedin";
  settlementPolicyVersion: string;
  stagePlanVersion: string;
  manifest: {
    version: string;
    generationId: string;
    generationServedId: string;
    checkerId: string;
    checkerServedId: string;
    embeddingId?: string;
    embeddingServedId?: string;
  };
};
type Entry = {
  step: string;
  attempt: number;
  observation?: ResponseObservation;
};
type Snapshot = SocialOperationId & {
  reservationId: string;
  inputHash: string;
  requestHash: string;
  mode: SocialMode;
  state: Operation;
  observations: Entry[];
  prepared: boolean | null;
  positive: boolean | null;
  hasResult: boolean;
  erased: boolean;
  validation: Check | null;
  variants: Check[] | null;
};
type Check = { id?: string; signature: string | null; findings: number | null };
type Row = typeof attempts.$inferSelect;
type Guard = "write" | "share" | "read";
function requireProof(value: unknown): asserts value {
  if (!value) throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
}
const identifier = z
  .string()
  .max(200)
  .regex(/^[\w.:/-]+$/);
// Only deployment-approved identities can verify historical evidence. Never
// derive trusted model IDs from the receipt or the worker observations.
const historicalPolicy = z.strictObject({
  platform: z.enum(["x", "linkedin"]),
  settlementPolicyVersion: identifier,
  stagePlanVersion: z.literal("social-text-v1"),
  manifest: z.strictObject({
    version: identifier,
    generationId: identifier,
    generationServedId: identifier,
    checkerId: identifier,
    checkerServedId: identifier,
    embeddingId: identifier.optional(),
    embeddingServedId: identifier.optional(),
  }),
});

export function historicalSocialReceipts(
  platform: string,
  modelVersion: string,
  planVersion: string,
  settlementVersion: string,
) {
  let raw: unknown;
  try {
    raw = JSON.parse(process.env.SOCIAL_SETTLEMENT_HISTORY ?? "[]");
  } catch {
    throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
  }
  const policies = z.array(historicalPolicy).max(32).safeParse(raw);
  requireProof(policies.success);
  const matches = policies.data.filter(
    (p) =>
      p.platform === platform &&
      p.manifest.version === modelVersion &&
      p.stagePlanVersion === planVersion &&
      p.settlementPolicyVersion === settlementVersion,
  );
  requireProof(matches.length === 1);
  requireProof(
    Boolean(matches[0].manifest.embeddingId) ===
      Boolean(matches[0].manifest.embeddingServedId),
  );
  const { manifest, stagePlanVersion, settlementPolicyVersion } = matches[0];
  return createSocialReceipts({
    platform: matches[0].platform,
    manifest,
    stagePlanVersion,
    settlementPolicyVersion,
  });
}

function identity(policy: SocialReceiptPolicy, step: string) {
  const model = policy.manifest;
  requireProof(
    step === "embedding:query" ||
      step === "generator:full" ||
      step === "generator:refine" ||
      /^checker:.+$/.test(step),
  );
  const kind = step.split(":")[0];
  const [requested, served] =
    kind === "generator"
      ? [model.generationId, model.generationServedId]
      : kind === "checker"
        ? [model.checkerId, model.checkerServedId]
        : [model.embeddingId, model.embeddingServedId];
  return {
    requested: identifier.parse(requested),
    served: identifier.parse(served),
  };
}

function scope(
  table: typeof attempts | typeof deliveries | typeof links,
  id: SocialOperationId,
) {
  return and(
    eq(table.workspaceId, id.workspaceId),
    eq(table.actorId, id.actorId),
    eq(table.operationId, id.operationId),
  );
}

// Legacy preparations might not have a negative stage marker. Recheck the
// positive decision using only the noncontent projection. Two distinct
// relevant canonicals meet the generation threshold even for one author.
// Recovery requires every candidate to survive both diversity limits.
const erasedOperation = sql`EXISTS (
    SELECT 1 FROM creative_social_replay_tombstones t
    WHERE (t.workspace_id,t.actor_id,t.operation_id)=(o.workspace_id,o.actor_id,o.operation_id) AND t.erased)`;
const positivePreparation = sql`NOT (${erasedOperation})
  AND o.result#>'{preparation,conflicts}'='[]'::jsonb AND CASE WHEN b.mode='rag' THEN (
    WITH candidates AS (
      SELECT c#>>'{ref,id}' AS id,c->>'canonicalId' AS canonical,c->>'authorId' AS author
      FROM jsonb_array_elements(o.result->'candidates') c
    ), scores AS (
      SELECT r->>'exampleId' AS id, r->>'topic' IN ('direct','transferable')
        AND (r->>'audience' IN ('same','adjacent') OR r->>'objective' IN ('same','compatible')) AS relevant
      FROM jsonb_array_elements(o.result#>'{preparation,relevance}') r
    )
    SELECT count(*)=count(distinct c.id) AND count(*)=count(distinct s.id)
      AND count(*)=count(c.canonical) AND count(*)<=10
      AND count(distinct c.canonical) FILTER (WHERE s.relevant)>=2
      AND (b.purpose<>'recovery_prepare' OR (
        count(*)<=5 AND count(*)=count(distinct c.canonical) FILTER (WHERE s.relevant)
        AND NOT EXISTS(SELECT 1 FROM candidates WHERE author IS NOT NULL GROUP BY author HAVING count(*)>2)))
    FROM candidates c FULL JOIN scores s ON c.id=s.id
  ) ELSE o.result#>'{preparation,relevance}'='[]'::jsonb END`;

// Project validation metadata, never the draft, source text or checker reasons.
// The 0060 worker state and 0061 binding must describe the same frozen request.
async function load(
  tx: AppTx,
  id: SocialOperationId,
  policy: SocialReceiptPolicy,
  guard: Guard,
) {
  const lock =
    guard === "read"
      ? sql``
      : guard === "share"
        ? sql`FOR SHARE OF o, b`
        : sql`FOR UPDATE OF o, b`;
  const result = await tx.execute<Snapshot>(sql`
    SELECT o.workspace_id AS "workspaceId",o.actor_id AS "actorId",o.operation_id AS "operationId",
      o.reservation_id AS "reservationId", b.input_hash AS "inputHash", b.request_hash AS "requestHash",
      b.mode,o.state,o.observations, o.result IS NOT NULL AS "hasResult",
      (${positivePreparation}) AS positive, (${erasedOperation}) AS erased,
      (o.result->'preparation' @> '{"conflictsCompleted":true,"relevanceCompleted":true}'::jsonb
        AND jsonb_typeof(o.result#>'{preparation,conflicts}')='array'
        AND jsonb_typeof(o.result#>'{preparation,relevance}')='array') AS prepared,
      jsonb_build_object('signature',o.result#>>'{validation,signature}',
        'findings',jsonb_array_length(o.result#>'{validation,findings}')) AS validation,
      (SELECT jsonb_agg(jsonb_build_object('id',v->>'revisionId',
        'signature',v#>>'{validation,signature}', 'findings',jsonb_array_length(v#>'{validation,findings}')))
        FROM jsonb_array_elements(o.result->'variants') v) AS variants
    FROM creative_social_text_operations o
    JOIN creative_social_operation_bindings b USING(workspace_id, actor_id, operation_id, reservation_id)
    WHERE o.workspace_id=${id.workspaceId} AND o.actor_id=${id.actorId} AND o.operation_id=${id.operationId}
      AND o.request->>'inputHash'=b.input_hash AND o.request->>'purpose'=b.purpose
      AND o.request->>'contextId'=b.context_id AND o.request->>'operationId'=b.operation_id
      AND o.request->>'use'=b."use" AND o.request->'target'=coalesce(b.target,'null'::jsonb)
      AND o.state->>'id'=o.operation_id AND o.state->>'purpose'=b.purpose
      AND b.model_manifest_version=${policy.manifest.version}
      AND b.stage_plan_version=${policy.stagePlanVersion}
      ${policy.platform ? sql`AND b.platform=${policy.platform}` : sql.empty()}
      AND NOT EXISTS (
        SELECT 1 FROM creative_social_delivery_receipts prior
        WHERE (prior.workspace_id,prior.actor_id,prior.operation_id)=(o.workspace_id,o.actor_id,o.operation_id)
        AND (prior.settlement_policy_version<>${policy.settlementPolicyVersion}
          OR prior.operation_version>(o.state->>'version')::integer))
      ${lock}`);
  const [job] = Array.isArray(result)
    ? result
    : (result as { rows: Snapshot[] }).rows;
  requireProof(
    job &&
      Array.isArray(job.state.admitted) &&
      Array.isArray(job.observations) &&
      Number.isSafeInteger(job.state.version) &&
      job.state.version > 0 &&
      (!policy.platform ||
        job.mode !== "rag" ||
        (policy.manifest.embeddingId && policy.manifest.embeddingServedId)),
  );
  const query = tx
    .select()
    .from(attempts)
    .where(scope(attempts, id))
    .orderBy(attempts.operationVersion);
  const rows = await (guard === "read" ? query : query.for("share"));
  return { job, rows };
}

function proof(policy: SocialReceiptPolicy, job: Snapshot, rows: Row[]) {
  const { state } = job;
  const latest: Row[] = [];
  const plan = socialStageBudget(state.purpose, job.mode);
  const initial = plan.embeddings
    ? "embedding:query"
    : plan.generators
      ? `generator:${state.purpose}`
      : null;
  const preparation =
    state.purpose === "prepare" || state.purpose === "recovery_prepare";
  const expected = preparation
    ? ["checker:prepare"]
    : Object.keys(state.checks).map((id) => `checker:${id}`);
  const success = new Set<string>();
  const responses = new Set<string>();
  const recovered = new Set<string>();
  let index = 0;
  for (const entry of state.admitted) {
    const { step, attempt, recovery, outcome } = entry;
    const kind = step.split(":")[0];
    const previous = latest.at(-1);
    requireProof(
      step === initial ||
        (expected.includes(step) && (!initial || success.has(initial))),
    );
    requireProof(
      !previous ||
        !["submission_intent", "provider_unknown"].includes(previous.outcome),
    );
    if (recovery) {
      requireProof(
        attempt === 2 &&
          previous?.step === step &&
          previous.attempt === 1 &&
          ["known_invalid_response", "known_not_submitted"].includes(
            previous.outcome,
          ) &&
          kind !== "embedding" &&
          !recovered.has(kind),
      );
      recovered.add(kind);
    } else
      requireProof(attempt === 1 && !latest.some((row) => row.step === step));
    const intent = rows[index++];
    requireProof(
      intent?.outcome === "submission_intent" &&
        intent.lease &&
        intent.step === step &&
        intent.attempt === attempt &&
        intent.recovery === recovery &&
        !latest.some(
          (r) => r.attemptId === intent.attemptId || r.lease === intent.lease,
        ),
    );
    const pin = identity(policy, step);
    let row = intent;
    while (true) {
      requireProof(
        row.reservationId === job.reservationId &&
          row.step === step &&
          row.attempt === attempt &&
          row.recovery === recovery &&
          row.lease === intent.lease &&
          row.operationVersion <= state.version &&
          row.operationVersion > (rows[index - 2]?.operationVersion ?? 0) &&
          row.requestedModelId === pin.requested,
      );
      if (
        row.outcome === "response" ||
        row.outcome === "known_invalid_response"
      ) {
        const responseId = identifier.parse(row.providerResponseId);
        requireProof(
          row.servedModelId === pin.served && !responses.has(responseId),
        );
        responses.add(responseId);
        const matches = job.observations.filter(
          (o) => o.step === step && o.attempt === attempt,
        );
        requireProof(
          matches.length === 1 &&
            canonical(matches[0].observation) ===
              canonical({
                modelId: pin.requested,
                servedModelId: pin.served,
                responseId,
                inputTokens: row.inputTokens,
                outputTokens: row.outputTokens,
              }),
        );
      } else
        requireProof(
          row.servedModelId === null &&
            row.providerResponseId === null &&
            row.inputTokens === null &&
            row.outputTokens === null,
        );
      const next = rows[index];
      if (!next || next.attemptId !== intent.attemptId) break;
      requireProof(
        next.outcome !== "submission_intent" &&
          (row.outcome === "submission_intent" ||
            (row.outcome === "provider_unknown" &&
              next.outcome !== "provider_unknown")),
      );
      row = next;
      index++;
    }
    requireProof(row.outcome === outcome);
    latest.push(row);
    if (outcome === "response") success.add(step);
  }
  requireProof(
    index === rows.length &&
      responses.size === job.observations.length &&
      (!latest.length || latest.at(-1)?.lease === state.lease),
  );
  return {
    latest,
    success,
    initial,
    expected,
    preparation,
    plan,
    late: rows.some((r) => r.outcome === "provider_unknown"),
  };
}

function outcome(
  job: Snapshot,
  trace: ReturnType<typeof proof>,
): SocialBillingEvidence["outcome"] {
  const { state } = job;
  const { latest, initial, success, expected, preparation, plan } = trace;
  if (
    latest.some(
      (a) =>
        a.outcome === "submission_intent" || a.outcome === "provider_unknown",
    )
  )
    return "unknown";
  if (["failed", "cancelled", "expired"].includes(state.phase))
    return "confirmed_failure";
  if (
    state.phase !== "completed" ||
    (initial && !success.has(initial)) ||
    expected.length !== plan.checkers ||
    !expected.every((step) => success.has(step))
  )
    return "unknown";
  if (preparation) return job.prepared ? "delivered" : "unknown";
  const checks = plan.generators ? job.variants : [job.validation];
  if (!checks || checks.length !== plan.checkers) return "unknown";
  const ids = new Set<string>();
  for (const check of checks) {
    const id = plan.generators ? check?.id : Object.keys(state.checks)[0];
    if (
      !id ||
      ids.has(id) ||
      !check?.signature ||
      !/^[a-f0-9]{64}$/.test(check.signature) ||
      check.findings === null ||
      state.checks[id] !== (check.findings ? "blocked" : "valid")
    )
      return "unknown";
    ids.add(id);
  }
  return "delivered";
}

// Delivery receipts are immutable records of what the worker published. A
// completed negative check or a failed publication after a paid call does
// not itself authorize a ledger transition. There is no commercial approval
// for exceptional outcomes. Keep the original receipt and hold for review.
function billingOutcome(
  job: Snapshot,
  trace: ReturnType<typeof proof>,
  delivery: SocialDeliveryReceipt["outcome"],
): SocialBillingEvidence["outcome"] {
  const reasons = Object.entries(job.state.stageEvidence ?? {});
  const checks = Object.values(job.state.checks);
  if (delivery === "confirmed_failure") {
    // Recorded preflight failures and verified non-submissions can only
    // release when no other call produced a response or partial output.
    // A worker that skipped dispatch can prove non-submission before the
    // watchdog records an unknown outcome.
    if (
      job.hasResult ||
      trace.latest.some((row) => row.outcome !== "known_not_submitted") ||
      checks.some((check) => check === "blocked" || check === "valid") ||
      reasons.some(
        ([step, reason]) =>
          reason !== "local_preflight_failure" &&
          !(
            reason === "late_evidence" &&
            trace.latest.some(
              (row) =>
                row.step === step && row.outcome === "known_not_submitted",
            )
          ),
      )
    )
      return "unknown";
    return "confirmed_failure";
  }
  if (
    delivery !== "delivered" ||
    trace.late ||
    reasons.length ||
    checks.some((check) => check !== "valid")
  )
    return "unknown";
  if (trace.preparation && !job.positive) return "unknown";
  return "delivered";
}

export function createSocialReceipts(input: SocialReceiptPolicy) {
  const policy = { ...input, manifest: { ...input.manifest } };
  identifier.parse(policy.settlementPolicyVersion);
  requireProof(policy.stagePlanVersion === "social-text-v1");
  identifier.parse(policy.manifest.version);
  identity(policy, "generator:full");
  identity(policy, "checker:prepare");
  const guarded = new WeakMap<AppTx, Map<string, SocialSettlementLocator>>();

  async function recordAttempt(
    tx: AppTx,
    id: SocialOperationId,
    version: number,
    entry: Entry,
  ): Promise<SocialAttemptReceipt> {
    const { job, rows } = await load(tx, id, policy, "write");
    const current = job.state.admitted.at(-1);
    requireProof(
      job.state.version === version &&
        current?.step === entry.step &&
        current.attempt === entry.attempt,
    );
    const prior = rows.find(
      (r) => r.step === entry.step && r.attempt === entry.attempt,
    );
    const observation = entry.observation;
    const pin = identity(policy, entry.step);
    requireProof(!observation || observation.modelId === pin.requested);
    const row: Row = {
      workspaceId: job.workspaceId,
      actorId: job.actorId,
      operationId: job.operationId,
      step: current.step,
      attempt: current.attempt,
      recovery: current.recovery,
      outcome: current.outcome,
      reservationId: job.reservationId,
      lease: job.state.lease,
      operationVersion: version,
      attemptId: prior?.attemptId ?? randomUUID(),
      requestedModelId: pin.requested,
      servedModelId: observation?.servedModelId ?? null,
      providerResponseId: observation?.responseId ?? null,
      inputTokens: observation?.inputTokens ?? null,
      outputTokens: observation?.outputTokens ?? null,
      createdAt: new Date(),
    };
    const existing = rows.find((r) => r.operationVersion === version);
    if (existing)
      requireProof(
        canonical({ ...existing, createdAt: null }) ===
          canonical({ ...row, createdAt: null }),
      );
    proof(policy, job, existing ? rows : [...rows, row]);
    if (!existing) await tx.insert(attempts).values(row);
    return row;
  }

  async function verify(
    tx: AppTx,
    locator: SocialSettlementLocator,
    guard: Guard,
  ): Promise<{
    receipt: SocialDeliveryReceipt;
    decision: SocialBillingEvidence["outcome"];
  }> {
    const { job, rows } = await load(tx, locator, policy, guard);
    const trace = proof(policy, job, rows);
    const query = tx
      .select()
      .from(deliveries)
      .where(
        and(
          scope(deliveries, job),
          eq(deliveries.operationVersion, job.state.version),
        ),
      );
    const records = await (guard === "read" ? query : query.for("share"));
    const [receipt] = records;
    requireProof(
      [
        "completed",
        "cancelled",
        "expired",
        "failed",
        "reconciliation_pending",
      ].includes(job.state.phase) &&
        records.length === 1 &&
        receipt.evidenceId === locator.evidenceId &&
        receipt.reservationId === locator.reservationId &&
        receipt.reservationId === job.reservationId &&
        receipt.operationVersion === job.state.version &&
        receipt.settlementPolicyVersion === policy.settlementPolicyVersion &&
        receipt.purpose === job.state.purpose &&
        receipt.requestHash === job.requestHash &&
        receipt.inputHash === job.inputHash &&
        receipt.outcome === outcome(job, trace),
    );
    const refs = tx
      .select()
      .from(links)
      .where(and(scope(links, job), eq(links.evidenceId, receipt.evidenceId)));
    const linked = await (guard === "read" ? refs : refs.for("share"));
    requireProof(
      linked.length === trace.latest.length &&
        trace.latest.every((r) =>
          linked.some(
            (l) =>
              l.attemptId === r.attemptId &&
              l.operationVersion === r.operationVersion,
          ),
        ),
    );
    const {
      billingOutcome: frozen,
      hadResult: _hadResult,
      ...delivery
    } = receipt;
    return {
      receipt: {
        ...delivery,
        attemptIds: trace.latest.map((a) => a.attemptId),
      },
      // A legacy run that made a provider attempt can lack its original result
      // after cleanup. A never-dispatched run still has its complete proof.
      decision:
        frozen ??
        (job.erased || (!job.hasResult && trace.latest.length > 0)
          ? "unknown"
          : billingOutcome(job, trace, delivery.outcome)),
    };
  }

  async function lockEvidence(tx: AppTx, locator: SocialSettlementLocator) {
    const { receipt } = await verify(tx, locator, "share");
    const entries = guarded.get(tx) ?? new Map();
    entries.set(locator.evidenceId, { ...locator });
    guarded.set(tx, entries);
    return receipt;
  }
  async function issue(tx: AppTx, id: SocialOperationId, version: number) {
    const { job, rows } = await load(tx, id, policy, "write");
    requireProof(
      job.state.version === version &&
        [
          "completed",
          "cancelled",
          "expired",
          "failed",
          "reconciliation_pending",
        ].includes(job.state.phase),
    );
    const trace = proof(policy, job, rows);
    const [existing] = await tx
      .select()
      .from(deliveries)
      .where(
        and(scope(deliveries, id), eq(deliveries.operationVersion, version)),
      );
    const scopeId = {
      workspaceId: job.workspaceId,
      actorId: job.actorId,
      operationId: job.operationId,
    };
    const evidenceId = existing?.evidenceId ?? randomUUID();
    if (!existing) {
      const [prior] = await tx
        .select({ hadResult: deliveries.hadResult })
        .from(deliveries)
        .where(
          and(scope(deliveries, id), lt(deliveries.operationVersion, version)),
        )
        .orderBy(desc(deliveries.operationVersion))
        .limit(1);
      // A late verifier advances the receipt version without creating output.
      // Carry forward the previous observation if cleanup removed the result.
      const hadResult = job.hasResult
        ? true
        : prior
          ? prior.hadResult
          : job.erased
            ? null
            : false;
      const delivery = outcome(job, trace);
      await tx.insert(deliveries).values({
        ...scopeId,
        evidenceId,
        reservationId: job.reservationId,
        inputHash: job.inputHash,
        requestHash: job.requestHash,
        purpose: job.state.purpose,
        operationVersion: version,
        settlementPolicyVersion: policy.settlementPolicyVersion,
        outcome: delivery,
        billingOutcome:
          hadResult === null
            ? "unknown"
            : billingOutcome({ ...job, hasResult: hadResult }, trace, delivery),
        hadResult,
      });
      if (trace.latest.length)
        await tx.insert(links).values(
          trace.latest.map((a) => ({
            ...scopeId,
            evidenceId,
            attemptId: a.attemptId,
            operationVersion: a.operationVersion,
          })),
        );
    }
    return lockEvidence(tx, {
      ...scopeId,
      reservationId: job.reservationId,
      evidenceId,
    });
  }

  // Billing calls this *after* its own guards. Never acquire Creative locks
  // here, or reuse evidence locked in an earlier owner transaction.
  async function resolveEvidence(
    tx: AppTx,
    evidenceId: string,
  ): Promise<SocialBillingEvidence | null> {
    const locator = guarded.get(tx)?.get(evidenceId);
    if (!locator) return null;
    try {
      const {
        receipt: { reservationId, requestHash },
        decision: outcome,
      } = await verify(tx, locator, "read");
      return { evidenceId, reservationId, requestHash, outcome };
    } catch (error) {
      if (error instanceof SocialPostError || error instanceof z.ZodError)
        return null;
      throw error;
    }
  }
  return {
    recordAttempt,
    issue,
    lockEvidence,
    resolveEvidence,
    approvedModel: (step: string) => identity(policy, step),
  };
}
