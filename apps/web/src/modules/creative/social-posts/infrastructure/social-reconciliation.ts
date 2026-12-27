import "server-only";
import { createPublicKey, verify } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { findPendingSocialEffect } from "@/lib/jobs/social-reconciliation";
import { createSocialSettlement } from "@/modules/billing/infrastructure/social-settlement";
import type {
  SocialOperationId,
  SocialSettlementLocator,
} from "../application/ports";
import { canonical } from "../domain/context";
import { SocialPostError } from "../domain/contracts";
import {
  advanceSocialWatchdog,
  resolveLateSocialAttempt,
  type SocialLateChallenge,
} from "../domain/operations";
import { historicalSocialReceipts } from "./social-receipts";

type Effect = Awaited<ReturnType<typeof findPendingSocialEffect>>;
const identifier = z.string().regex(/^[\w.:/-]{1,200}$/);
const approver = z.strictObject({
  keyId: identifier,
  settlementPolicyVersion: identifier,
  modelVersion: identifier,
  platform: z.enum(["x", "linkedin"]),
  publicKey: z.string().max(512).startsWith("-----BEGIN PUBLIC KEY-----"),
});
const evidence = z.strictObject({
  purpose: z.literal("social-late-v1"),
  keyId: identifier,
  outcome: z.union([
    z.strictObject({ status: z.literal("known_not_submitted") }),
    z.strictObject({
      status: z.enum(["response", "invalid_response"]),
      observation: z.strictObject({
        modelId: identifier,
        servedModelId: identifier,
        responseId: identifier,
        inputTokens: z.int32().nonnegative().nullable(),
        outputTokens: z.int32().nonnegative().nullable(),
      }),
    }),
  ]),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
const envelope = evidence.extend({ binding: z.unknown() });
function invalid(): never {
  throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
}

function historical(effect: Effect) {
  return historicalSocialReceipts(
    effect.platform,
    effect.modelVersion,
    effect.planVersion,
    effect.settlementVersion,
  );
}

// Both at intake and after restart, use deployment-pinned independent
// verifiers. No caller-supplied key, live Gateway or dispatch grant is used.
function authenticate(
  effect: Effect,
  receipts: ReturnType<typeof historical>,
  binding: SocialLateChallenge,
  raw: unknown,
) {
  try {
    const record = evidence.parse(raw);
    const keys = z
      .array(approver)
      .max(64)
      .parse(JSON.parse(process.env.SOCIAL_LATE_EVIDENCE_KEYS ?? "[]"));
    const matches = keys.filter(
      (k) =>
        k.keyId === record.keyId &&
        k.platform === effect.platform &&
        k.modelVersion === effect.modelVersion &&
        k.settlementPolicyVersion === effect.settlementVersion,
    );
    if (matches.length !== 1) invalid();
    const key = createPublicKey(matches[0].publicKey);
    const { signature, ...signed } = record;
    const bytes = Buffer.from(signature, "base64");
    if (
      key.asymmetricKeyType !== "ed25519" ||
      bytes.toString("base64") !== signature ||
      !verify(null, Buffer.from(canonical({ ...signed, binding })), key, bytes)
    )
      invalid();
    const pin = receipts.approvedModel(binding.step);
    if (pin.requested !== binding.requestedModelId) invalid();
    if ("observation" in record.outcome) {
      const observation = record.outcome.observation;
      if (
        observation.modelId !== pin.requested ||
        observation.servedModelId !== pin.served
      )
        invalid();
    }
    return record;
  } catch {
    invalid();
  }
}

// Ask OPS for the exact locked challenge. Returning null from its verifier
// leaves the attempt, delivery receipt and hold unchanged.
async function inspect(
  tx: AppTx,
  service: ServiceCapability,
  locator: SocialSettlementLocator,
) {
  const effect = await findPendingSocialEffect(tx, service, locator);
  const receipts = historical(effect);
  let binding: SocialLateChallenge | undefined;
  await resolveLateSocialAttempt(
    tx,
    service,
    effect.locator,
    receipts,
    async (_, challenge) => {
      binding = challenge;
      return null;
    },
  );
  if (!binding) invalid();
  return { effect, receipts, binding };
}

export async function readSocialLateChallenge(
  tx: AppTx,
  service: ServiceCapability,
  locator: SocialSettlementLocator,
): Promise<SocialLateChallenge> {
  return (await inspect(tx, service, locator)).binding;
}

const action = "creative.social_late_evidence.received";
async function stored(
  tx: AppTx,
  { workspaceId, evidenceId, operationId }: SocialSettlementLocator,
) {
  const [row] = await tx.execute<{ metadata: unknown }>(sql`
  SELECT metadata FROM identity_audit_events
  WHERE id=${evidenceId} AND workspace_id=${workspaceId} AND actor_kind='system'
  AND action=${action} AND target_type='social_operation' AND target_id=${operationId}
  FOR SHARE`);
  return row;
}

export async function expirePendingSocialEffect(
  tx: AppTx,
  service: ServiceCapability,
  locator: SocialSettlementLocator,
  version: number,
  receipts: Pick<
    ReturnType<typeof historicalSocialReceipts>,
    "lockEvidence" | "recordAttempt" | "issue"
  >,
) {
  // Intake and expiry share the workspace and operation locks. Treat a
  // recorded signature as belonging to this receipt version until resolved.
  const effect = await findPendingSocialEffect(tx, service, locator);
  if (await stored(tx, effect.locator)) return false;
  const receipt = await receipts.lockEvidence(tx, effect.locator);
  if (receipt.operationVersion !== version) return false;
  const next = await advanceSocialWatchdog(
    tx,
    service,
    effect.locator,
    version,
    receipts,
  );
  return next.version !== version;
}

// One service audit event per globally unique delivery receipt. Retain the
// signature and noncontent observation only. Reconstruct the signed challenge
// from locked receipts every time, never persist the lease or provider output.
export async function ingestSocialLateEvidence(
  tx: AppTx,
  service: ServiceCapability,
  locator: SocialSettlementLocator,
  raw: unknown,
) {
  const { effect, receipts, binding } = await inspect(tx, service, locator);
  const parsed = envelope.safeParse(raw);
  if (!parsed.success || canonical(parsed.data.binding) !== canonical(binding))
    invalid();
  const { binding: _binding, ...proof } = parsed.data;
  const record = authenticate(effect, receipts, binding, proof);
  const prior = await stored(tx, effect.locator);
  if (prior) {
    if (canonical(prior.metadata) !== canonical(record)) invalid();
    return "duplicate" as const;
  }
  if ("observation" in record.outcome) {
    const [used] =
      await tx.execute(sql`SELECT 1 FROM creative_social_attempt_receipts
    WHERE workspace_id=${binding.workspaceId} AND actor_id=${binding.actorId}
      AND operation_id=${binding.operationId} AND provider_response_id=${record.outcome.observation.responseId}
    LIMIT 1`);
    if (used) invalid();
  }
  await tx.execute(sql`INSERT INTO identity_audit_events(id,workspace_id,actor_kind,action,target_type,target_id,metadata)
   VALUES (${binding.evidenceId},${binding.workspaceId},'system',${action},'social_operation',${binding.operationId},${JSON.stringify(record)}::jsonb)`);
  return "recorded" as const;
}

// OPS callback. Recheck the exact version and independently signed evidence
// before recording a new receipt. A Billing failure rolls back OPS as well.
export function createSocialReconciler(
  db: Pick<AppDb, "transaction">,
  service: ServiceCapability,
) {
  assertServiceCapability(service, "creative.jobs.run");
  return async (
    id: SocialOperationId,
    operationVersion: number,
  ): Promise<void> => {
    assertServiceCapability(service, "creative.jobs.run");
    await db.transaction(async (tx) => {
      const effect = await findPendingSocialEffect(tx, service, {
        ...id,
        operationVersion,
      });
      const receipts = historical(effect);
      const resolved = await resolveLateSocialAttempt(
        tx,
        service,
        effect.locator,
        receipts,
        async (inner, binding) => {
          const prior = await stored(inner, effect.locator);
          if (!prior) return null;
          const { outcome } = authenticate(
            effect,
            receipts,
            binding,
            prior.metadata,
          );
          return { binding, outcome };
        },
      );
      // With no proof, the original unknown receipt marks the hold for review.
      await createSocialSettlement(receipts).finish(tx, service, {
        ...effect.locator,
        evidenceId: resolved?.evidenceId ?? effect.locator.evidenceId,
      });
    });
  };
}

// Bounded, noncontent view for the settlement operator, including cancelled
// and expired attempts the ordinary dispatch queue no longer discovers.
// Include current receipts even before Billing can verify the historical
// policy and mark a reason. This view does not authorize a ledger decision.
export async function listSocialSettlementReviews(
  tx: AppTx,
  service: ServiceCapability,
  workspaceId: string,
  afterEvidenceId?: string,
) {
  assertServiceCapability(service, "creative.jobs.run");
  if (
    !z.uuid().safeParse(workspaceId).success ||
    (afterEvidenceId !== undefined &&
      !z.uuid().safeParse(afterEvidenceId).success)
  )
    invalid();
  return Array.from(
    await tx.execute<
      SocialSettlementLocator & {
        operationVersion: number;
        status:
          | "awaiting_proof"
          | "proof_received"
          | "policy_review"
          | "verification_pending";
      }
    >(sql`SELECT o.workspace_id AS "workspaceId",o.actor_id AS "actorId",
    o.operation_id AS "operationId",o.reservation_id AS "reservationId",
    r.evidence_id AS "evidenceId",r.operation_version AS "operationVersion",
    CASE WHEN o.state#>>'{admitted,-1,outcome}'='provider_unknown'
      THEN CASE WHEN a.id IS NULL THEN 'awaiting_proof' ELSE 'proof_received' END
      WHEN f.reconciliation_reason IS NULL AND r.outcome IN ('delivered','confirmed_failure') THEN 'verification_pending'
      ELSE 'policy_review' END AS status
    FROM creative_social_text_operations o
    JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
    JOIN creative_social_delivery_receipts r USING(workspace_id,actor_id,operation_id,reservation_id)
    JOIN billing_operations f ON f.id::text=o.reservation_id AND f.quote_id=b.quote_id
      AND f.workspace_id=o.workspace_id::text AND f.actor_id=o.actor_id::text
    LEFT JOIN identity_audit_events a ON a.id=r.evidence_id AND a.workspace_id=r.workspace_id
      AND a.actor_kind='system' AND a.action=${action} AND a.target_type='social_operation' AND a.target_id=r.operation_id
    WHERE o.workspace_id=${workspaceId} AND r.operation_version=(o.state->>'version')::integer
      AND f.state='reserved' AND f.action LIKE 'creative.social.%'
      ${afterEvidenceId ? sql`AND r.evidence_id>${afterEvidenceId}` : sql.empty()}
    ORDER BY r.evidence_id LIMIT 50`),
  );
}
