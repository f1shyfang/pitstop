import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  pilotRelayCapabilitySchema,
  pilotRelayOriginalSchema,
  pilotRelayPreparationSchema,
} from "./pilot-relay-contract";

const sha = z.string().regex(/^[0-9a-f]{64}$/u),
  time = z.iso.datetime({ offset: true });
/** Closed wire data ONLY. Neither a parsed shape nor its hash is dispatch,
 * no-execution or economic authority; the actual original executor must issue
 * a private source-bound observation, then the native verifier reloads it. */
export const fundedPilotRelayOriginalSchema = pilotRelayOriginalSchema.extend({
  operationId: z.uuid(),
  preparationId: z.uuid(),
});
export type FundedPilotRelayOriginal = z.infer<
  typeof fundedPilotRelayOriginalSchema
>;
export const pilotRelayExecutionCapabilitySchema =
  pilotRelayCapabilitySchema.extend({
    preparedExecutionProtocol: z.literal("slowlane-relay-single-use-v1"),
    callerPreallocatedPreparation: z.literal(true),
    originalKeyCoalescing: z.literal(true),
    permanentNoExecutionSeal: z.literal(true),
    originalStatus: z.literal(true),
    maximumProviderInvocations: z.literal(1),
    fullModelRenderingCounted: z.literal(true),
    overLimitPermanentSeal: z.literal(true),
    originalSealBeforePreparation: z.literal(true),
  });
export type PilotRelayExecutionCapability = z.infer<
  typeof pilotRelayExecutionCapabilitySchema
>;
export const fundedPilotRelayPreparationSchema =
  pilotRelayPreparationSchema.extend({
    original: fundedPilotRelayOriginalSchema,
  });
export type FundedPilotRelayPreparation = z.infer<
  typeof fundedPilotRelayPreparationSchema
>;
/** Permanently sealed originals retain an actual over-limit input count, or
 * NULL when the remote atomically seals a previously absent original intent.
 * This integrity-only data cannot pass the fresh preparation validator. */
export const pilotRelayOriginalPlanSchema =
  fundedPilotRelayPreparationSchema.extend({
    inputTokens: z.number().int().min(1).max(262144).nullable(),
  });
export type PilotRelayOriginalPlan = z.infer<
  typeof pilotRelayOriginalPlanSchema
>;
function hash(value: unknown) {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}
function own<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) own(child);
    Object.freeze(value);
  }
  return value;
}
export function pilotRelayExecutionCapabilityHash(
  value: Omit<PilotRelayExecutionCapability, "capabilityVersion">,
) {
  return hash(value);
}
export function fundedPilotRelayPreparationHash(
  value: Omit<PilotRelayOriginalPlan, "preparationHash">,
) {
  return hash(value);
}
/** Integrity binding only. Expired/sealed original facts remain reconcilable;
 * callers must use the separate fresh-preparation validator before dispatch. */
export function assertPilotRelayOriginalPlan(
  raw: unknown,
  originalInput: FundedPilotRelayOriginal,
  capabilityInput: PilotRelayExecutionCapability,
  promptSha256: string,
  deadlineAtMs: number,
) {
  const p = pilotRelayOriginalPlanSchema.parse(raw),
    o = fundedPilotRelayOriginalSchema.parse(originalInput),
    c = pilotRelayExecutionCapabilitySchema.parse(capabilityInput),
    { capabilityVersion, ...cp } = c,
    { preparationHash, ...pp } = p;
  if (
    capabilityVersion !== pilotRelayExecutionCapabilityHash(cp) ||
    preparationHash !== fundedPilotRelayPreparationHash(pp) ||
    canonicalJson(p.original) !== canonicalJson(o) ||
    p.preparationId !== o.preparationId ||
    p.promptSha256 !== promptSha256 ||
    p.capabilityVersion !== capabilityVersion ||
    p.model !== c.model ||
    p.modelVersion !== c.modelVersion ||
    canonicalJson(p.tokenizer) !== canonicalJson(c.tokenizer) ||
    p.promptFormat !== c.promptFormat ||
    !Number.isFinite(deadlineAtMs) ||
    Date.parse(p.expiresAt) > deadlineAtMs
  )
    throw new Error("planning_original_plan_binding_mismatch");
  return own(p);
}
export function assertFundedPilotRelayPreparation(
  raw: unknown,
  originalInput: FundedPilotRelayOriginal,
  capabilityInput: PilotRelayExecutionCapability,
  promptSha256: string,
  deadlineAtMs: number,
  nowMs: number,
) {
  const p = fundedPilotRelayPreparationSchema.parse(raw),
    o = fundedPilotRelayOriginalSchema.parse(originalInput),
    c = pilotRelayExecutionCapabilitySchema.parse(capabilityInput),
    { capabilityVersion, ...cp } = c,
    { preparationHash, ...pp } = p;
  if (
    c.capabilityVersion !== pilotRelayExecutionCapabilityHash(cp) ||
    p.preparationHash !== fundedPilotRelayPreparationHash(pp) ||
    canonicalJson(p.original) !== canonicalJson(o) ||
    p.preparationId !== o.preparationId ||
    p.promptSha256 !== promptSha256 ||
    p.capabilityVersion !== capabilityVersion ||
    p.model !== c.model ||
    p.modelVersion !== c.modelVersion ||
    canonicalJson(p.tokenizer) !== canonicalJson(c.tokenizer) ||
    p.promptFormat !== c.promptFormat ||
    !Number.isFinite(deadlineAtMs) ||
    !Number.isFinite(nowMs) ||
    Date.parse(p.createdAt) > nowMs ||
    Date.parse(p.expiresAt) > deadlineAtMs ||
    Date.parse(p.expiresAt) <= nowMs ||
    Date.parse(p.createdAt) >= Date.parse(p.expiresAt)
  )
    throw new Error("planning_funded_preparation_binding_mismatch");
  return own(p);
}
const statusBase = {
  protocol: z.literal("planning_relay_original_status_v1"),
  original: fundedPilotRelayOriginalSchema,
  preparationHash: sha,
  capabilityVersion: sha,
  promptSha256: sha,
  model: z.string().min(1).max(120),
  modelVersion: z.string().min(1).max(120),
  inputTokens: z.number().int().min(1).max(8192),
  maximumOutputTokens: z.literal(2048),
  recordedAt: time,
  statusVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  statusHash: sha,
};
const answer = z.strictObject({ text: z.string().min(1).max(16000) });
export const pilotRelayOriginalStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({
    ...statusBase,
    state: z.literal("prepared"),
    providerInvocations: z.literal(0),
    completionCount: z.literal(0),
    permanentlyDisabled: z.literal(false),
  }),
  z.strictObject({
    ...statusBase,
    state: z.literal("running"),
    providerInvocations: z.literal(1),
    completionCount: z.null(),
    permanentlyDisabled: z.literal(false),
  }),
  z.strictObject({
    ...statusBase,
    state: z.literal("unknown"),
    providerInvocations: z.union([z.literal(0), z.literal(1), z.null()]),
    completionCount: z.null(),
    permanentlyDisabled: z.literal(false),
    reason: z.enum(["provider_outcome_unknown", "response_incomplete"]),
  }),
  z.strictObject({
    ...statusBase,
    state: z.literal("sealed_no_execution"),
    inputTokens: z.number().int().min(1).max(262144).nullable(),
    providerInvocations: z.literal(0),
    completionCount: z.literal(0),
    permanentlyDisabled: z.literal(true),
    sealId: z.uuid(),
    reason: z.enum([
      "expired_before_execution",
      "cancelled_before_execution",
      "input_token_limit",
    ]),
  }),
  z.strictObject({
    ...statusBase,
    state: z.literal("completed"),
    providerInvocations: z.literal(1),
    completionCount: z.literal(1),
    permanentlyDisabled: z.literal(true),
    completionId: z.uuid(),
    startedAt: time,
    outputTokens: z.number().int().min(0).max(2048),
    outputStatus: z.enum(["valid", "invalid"]),
    output: answer.nullable(),
  }),
]);
export type PilotRelayOriginalStatus = z.infer<
  typeof pilotRelayOriginalStatusSchema
>;
type WithoutStatusHash<T> = T extends { statusHash: string }
  ? Omit<T, "statusHash">
  : never;
export function pilotRelayOriginalStatusHash(
  value: WithoutStatusHash<PilotRelayOriginalStatus>,
) {
  return hash(value);
}
/** Terminal records can be reconciled AFTER original expiry. Expiry is a
 * fresh-execution gate, not a reason to erase an actual original completion.
 * Remote timestamps are not fresh-execution authority and cannot erase a
 * genuinely obtained original completion; dispatch gates belong to the real
 * private executor/native phase. Validation does not create that authority. */
export function assertPilotRelayOriginalStatus(
  raw: unknown,
  preparationInput: PilotRelayOriginalPlan,
) {
  const s = pilotRelayOriginalStatusSchema.parse(raw),
    p = pilotRelayOriginalPlanSchema.parse(preparationInput),
    { statusHash, ...body } = s,
    { preparationHash, ...preparationBody } = p;
  if (
    preparationHash !== fundedPilotRelayPreparationHash(preparationBody) ||
    p.preparationId !== p.original.preparationId ||
    statusHash !== hash(body) ||
    canonicalJson(s.original) !== canonicalJson(p.original) ||
    s.preparationHash !== p.preparationHash ||
    s.capabilityVersion !== p.capabilityVersion ||
    s.promptSha256 !== p.promptSha256 ||
    s.model !== p.model ||
    s.modelVersion !== p.modelVersion ||
    s.inputTokens !== p.inputTokens
  )
    throw new Error("planning_original_status_binding_mismatch");
  if (
    s.state === "sealed_no_execution" &&
    s.reason === "input_token_limit" &&
    (s.inputTokens === null || s.inputTokens <= 8192)
  )
    throw new Error("planning_original_rejection_binding_mismatch");
  if (
    s.state === "completed" &&
    (s.outputStatus === "valid") !== (s.output !== null)
  )
    throw new Error("planning_original_completion_binding_mismatch");
  return own(s);
}
/** A useful classification for the real private verifier, never caller proof.
 * In particular prepared0/running/unknown/absent never mean release. */
export function pilotRelayStatusDecision(status: PilotRelayOriginalStatus) {
  return status.state === "completed"
    ? "capture"
    : status.state === "sealed_no_execution"
      ? "release"
      : "held";
}
