import { z } from "zod";
import {
  tiktokCreatorInfoSchema,
  tiktokStatusReceiptSchema,
} from "./tiktok-publication-contract";

const publishId = z.string().min(1).max(64),
  sha = z.string().regex(/^[a-f0-9]{64}$/u);
export const tiktokSessionReceiptSchema = z.strictObject({
  protocol: z.literal("tiktok_direct_session_v1"),
  publishId,
  sourceTokenDigest: sha,
  sourceExpiresAtMs: z.number().int().safe(),
});
export const tiktokCreatorCheckReceiptSchema = z.strictObject({
  protocol: z.literal("tiktok_creator_check_v1"),
  creator: tiktokCreatorInfoSchema,
  eligible: z.boolean(),
});
export const tiktokPublicationOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("creator"),
    providerReceipt: tiktokCreatorCheckReceiptSchema,
  }),
  z.strictObject({
    kind: z.literal("session"),
    sealedSession: z.instanceof(Uint8Array),
    sessionKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u),
    providerReceipt: tiktokSessionReceiptSchema,
  }),
  z
    .strictObject({
      kind: z.literal("processing"),
      providerReceipt: tiktokStatusReceiptSchema,
    })
    .superRefine((v, ctx) => {
      if (v.providerReceipt.status !== "PROCESSING_DOWNLOAD")
        ctx.addIssue({
          code: "custom",
          message:
            "Server-held videos use original PULL_FROM_URL processing only.",
        });
    }),
  z
    .strictObject({
      kind: z.literal("public"),
      remoteId: z.string().regex(/^[0-9]{1,20}$/u),
      evidenceHash: sha,
      providerReceipt: tiktokStatusReceiptSchema,
    })
    .superRefine((v, ctx) => {
      if (
        v.providerReceipt.status !== "PUBLISH_COMPLETE" ||
        v.providerReceipt.publicIds.length !== 1 ||
        v.providerReceipt.publicIds[0] !== v.remoteId
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Public outcome requires all exact original public IDs and the actual first public ID.",
        });
    }),
  z
    .strictObject({
      kind: z.literal("unknown"),
      reason: z.enum([
        "request_uncertain",
        "evidence_unavailable",
        "provider_failed",
        "authority_unavailable",
        "configuration_unavailable",
        "public_cardinality_unavailable",
      ]),
      providerReceipt: tiktokStatusReceiptSchema.optional(),
    })
    .superRefine((v, ctx) => {
      if (
        (v.reason === "public_cardinality_unavailable" &&
          (!v.providerReceipt ||
            v.providerReceipt.status !== "PUBLISH_COMPLETE" ||
            v.providerReceipt.publicIds.length < 1)) ||
        (v.reason !== "public_cardinality_unavailable" &&
          v.providerReceipt !== undefined)
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Known cardinality attention must preserve the exact actual public receipt.",
        });
    }),
  z.strictObject({
    kind: z.literal("nonsubmitted"),
    reason: z.literal("deadline_before_dispatch"),
  }),
  z.strictObject({
    kind: z.literal("cancelled"),
    reason: z.literal("cancelled_before_content"),
  }),
  z.strictObject({
    kind: z.literal("unsent"),
    reason: z.enum(["authority_revoked", "grant_revoked", "schedule_overdue"]),
  }),
]);
export type TikTokPublicationOutcome = z.infer<
  typeof tiktokPublicationOutcomeSchema
>;
export type TikTokPublicationPhase =
  | "creator_check"
  | "initialize"
  | "probe"
  | "verify"
  | "recover";
export function assertTikTokPhaseOutcome(
  phase: TikTokPublicationPhase | null,
  outcome: TikTokPublicationOutcome,
) {
  const allowed =
    phase === "creator_check"
      ? ["creator", "unknown", "nonsubmitted"]
      : phase === "initialize"
        ? ["session", "unknown", "nonsubmitted"]
        : phase === "probe" || phase === "verify"
          ? ["processing", "public", "unknown", "nonsubmitted"]
          : phase === "recover"
            ? ["session", "public", "unknown"]
            : ["cancelled", "unsent"];
  if (
    !allowed.includes(outcome.kind) ||
    (phase === "recover" &&
      outcome.kind === "unknown" &&
      outcome.reason !== "public_cardinality_unavailable")
  )
    throw new Error("tiktok_phase_outcome_mismatch");
}
