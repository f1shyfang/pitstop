import { z } from "zod";
import type { PilotConnectionBinding } from "@/modules/billing/application/pilot-publishing-connection-contract";

const uuid = z.uuid();
const revision = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/u)
  .pipe(
    z.string().refine((value) => BigInt(value) <= BigInt("9000000000000000")),
  );
export const pilotConnectionStartSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("connect"),
    requestKey: z.string().regex(/^[\x21-\x7e]{16,128}$/u),
  }),
  z.strictObject({
    mode: z.literal("reconnect"),
    accountId: uuid,
    expectedRevision: revision,
    requestKey: z.string().regex(/^[\x21-\x7e]{16,128}$/u),
  }),
]);
export const pilotConnectionSelectionSchema = z.strictObject({
  providerSubject: z.string().min(1).max(512),
  expectedFlowRevision: revision,
});
export const pilotConnectionDisconnectSchema = z.strictObject({
  expectedAccountRevision: revision,
  requestKey: z.string().regex(/^[\x21-\x7e]{16,128}$/u),
});

const knownOutcome = {
  exchangeFence: uuid,
  providerOutcomeHash: z.string().regex(/^[0-9a-f]{64}$/u),
};
const neverSubmitted = {
  exchangeFence: z.null(),
  providerOutcomeHash: z.null(),
};
/** Internal persisted-result semantics only. Parsing this DTO does not mint a
 * provider handle, authorize a public completion endpoint or prove an HTTP call. */
export const pilotConnectionResultSemanticsSchema = z.union([
  z.strictObject({
    kind: z.literal("attach"),
    reason: z.literal("connected"),
    sourceFlowStatus: z.literal("selecting"),
    ...knownOutcome,
  }),
  z.strictObject({
    kind: z.literal("restore"),
    reason: z.literal("restored"),
    sourceFlowStatus: z.literal("selecting"),
    ...knownOutcome,
  }),
  z.strictObject({
    kind: z.literal("refresh"),
    reason: z.literal("refreshed"),
    sourceFlowStatus: z.literal("selecting"),
    ...knownOutcome,
  }),
  z.strictObject({
    kind: z.literal("disconnect"),
    reason: z.enum(["local_disconnected", "known_cleanup"]),
    sourceFlowStatus: z.null(),
    ...neverSubmitted,
  }),
  z.strictObject({
    kind: z.enum(["fail", "refresh_failed"]),
    reason: z.enum(["user_denied", "pending_expired", "known_cleanup"]),
    sourceFlowStatus: z.literal("pending"),
    ...neverSubmitted,
  }),
  z.strictObject({
    kind: z.enum(["fail", "refresh_failed"]),
    reason: z.enum(["provider_rejected", "no_accounts", "known_cleanup"]),
    sourceFlowStatus: z.enum(["exchanging", "exchange_unknown"]),
    ...knownOutcome,
  }),
  z.strictObject({
    kind: z.enum(["fail", "refresh_failed"]),
    reason: z.enum(["selection_expired", "known_cleanup"]),
    sourceFlowStatus: z.literal("selecting"),
    ...knownOutcome,
  }),
]);
export type PilotConnectionResultSemantics = z.infer<
  typeof pilotConnectionResultSemanticsSchema
>;

declare const acknowledgedClaim: unique symbol;
declare const actualProviderOutcome: unique symbol;
export type AcknowledgedPilotOAuthClaim = Readonly<{
  [acknowledgedClaim]: true;
  binding: PilotConnectionBinding;
  provider: "tiktok" | "instagram" | "youtube" | "linkedin";
  originalSessionHash: string;
  sessionBindingKeyId: string;
  flowRevision: string;
  exchangeFence: string;
  exchangeLeaseUntil: string;
}>;
/** Only the server adapter that owns the acknowledged claim and actual provider
 * invocation may mint this in-process handle. No public completion endpoint or
 * JSON-deserializable provider receipt is accepted. A lost handle stays unknown. */
export type KnownPilotOAuthOutcome = Readonly<{
  [actualProviderOutcome]: true;
}>;
export type PilotOAuthOutcomeView =
  | Readonly<{
      state: "candidates";
      flowId: string;
      flowRevision: string;
      candidateCount: number;
    }>
  | Readonly<{
      state: "definite_no_effect";
      flowId: string;
      reason: "provider_rejected" | "no_accounts";
    }>
  | Readonly<{ state: "unknown"; flowId: string }>;
export type PilotConnectionResultDTO = Readonly<{
  connectionId: string;
  revision: string;
  resultId: string;
  state: "connected" | "disabled" | "abandoned";
  replayed: boolean;
}>;
export interface PilotOAuthProviderOutcomeOwner {
  /** The implementation first checks the live deadline/current owner/session
   * under the flow fence. Provider work occurs only after acknowledged COMMIT. */
  exchangeClaim(
    claim: AcknowledgedPilotOAuthClaim,
    input: { code: string; deadline: number; signal: AbortSignal },
  ): Promise<KnownPilotOAuthOutcome>;
  inspectOutcome(outcome: KnownPilotOAuthOutcome): PilotOAuthOutcomeView;
}
