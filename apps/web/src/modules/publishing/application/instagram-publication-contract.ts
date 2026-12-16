import { z } from "zod";
import { instagramQuotaSchema } from "./instagram-review-contract";

const id = z.string().regex(/^[1-9][0-9]{0,63}$/u);
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const stage = z.enum(["before_initialize", "before_publish"]);
export type InstagramPreflightStage = z.infer<typeof stage>;
export const instagramPhaseSchema = z.enum([
  "preflight",
  "initialize",
  "probe",
  "publish",
  "verify",
  "recover",
]);
export type InstagramPublicationPhase = z.infer<typeof instagramPhaseSchema>;
export const instagramPreflightReceiptSchema = z.strictObject({
  protocol: z.literal("instagram_preflight_v1"),
  stage,
  credentialFingerprint: sha,
  checkedPrerequisitesDigest: sha,
  quota: instagramQuotaSchema,
  observedAt: z.iso.datetime({ offset: true }),
});
const container = z.strictObject({
  protocol: z.literal("instagram_container_v1"),
  containerId: id,
});
const containerStatus = z.strictObject({
  protocol: z.literal("instagram_container_status_v1"),
  containerId: id,
  status: z.enum(["IN_PROGRESS", "FINISHED", "PUBLISHED", "ERROR", "EXPIRED"]),
});
const media = z.strictObject({
  protocol: z.literal("instagram_media_v1"),
  containerId: id,
  mediaId: id,
});
const publicRef = z.strictObject({
  protocol: z.literal("instagram_public_v1"),
  receiptId: z.uuid(),
});
const uniqueIds = z
  .array(id)
  .max(100)
  .refine((values) => new Set(values).size === values.length);
const conflict = z
  .strictObject({
    protocol: z.literal("instagram_locator_conflict_v1"),
    containerIds: uniqueIds,
    mediaIds: uniqueIds,
  })
  .refine(
    (value) => value.containerIds.length > 1 || value.mediaIds.length > 1,
  );
export const instagramPublicationOutcomeSchema = z.union([
  z.strictObject({
    kind: z.literal("prerequisites"),
    providerReceipt: instagramPreflightReceiptSchema,
  }),
  z.strictObject({ kind: z.literal("container"), providerReceipt: container }),
  z.strictObject({
    kind: z.literal("container_status"),
    providerReceipt: containerStatus,
  }),
  z
    .strictObject({
      kind: z.literal("media"),
      remoteId: id,
      providerReceipt: media,
    })
    .refine((value) => value.remoteId === value.providerReceipt.mediaId),
  z
    .strictObject({
      kind: z.literal("public"),
      remoteId: id,
      evidenceHash: sha,
      publicReceiptId: z.uuid(),
      providerReceipt: publicRef,
    })
    .refine(
      (value) => value.publicReceiptId === value.providerReceipt.receiptId,
    ),
  z.strictObject({
    kind: z.literal("unknown"),
    reason: z.enum([
      "request_uncertain",
      "evidence_unavailable",
      "provider_failed",
      "authority_unavailable",
      "configuration_unavailable",
    ]),
  }),
  z.strictObject({
    kind: z.literal("unknown"),
    reason: z.literal("original_locator_conflict"),
    providerReceipt: conflict,
  }),
  z.strictObject({
    kind: z.literal("nonsubmitted"),
    reason: z.enum([
      "deadline_before_dispatch",
      "local_precondition_before_dispatch",
    ]),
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
export type InstagramPublicationOutcome = z.infer<
  typeof instagramPublicationOutcomeSchema
>;
const matrix: Readonly<
  Record<
    InstagramPublicationPhase | "none",
    readonly InstagramPublicationOutcome["kind"][]
  >
> = {
  preflight: ["prerequisites", "unknown", "nonsubmitted"],
  initialize: ["container", "unknown", "nonsubmitted"],
  probe: ["container_status", "unknown", "nonsubmitted"],
  publish: ["media", "unknown", "nonsubmitted"],
  verify: ["public", "unknown", "nonsubmitted"],
  recover: ["container", "media", "public", "unknown"],
  none: ["cancelled", "unsent"],
};
export function assertInstagramPhaseOutcome(
  phase: InstagramPublicationPhase | null,
  outcome: InstagramPublicationOutcome,
) {
  if (
    !matrix[phase ?? "none"].includes(outcome.kind) ||
    (phase === "recover" &&
      outcome.kind === "unknown" &&
      outcome.reason !== "original_locator_conflict")
  )
    throw new Error("instagram_phase_outcome_mismatch");
}
export const instagramLateReceiptSchema = z
  .strictObject({
    protocol: z.literal("pilot_publication_late_v3"),
    operationId: z.uuid(),
    phaseId: z.uuid(),
    sourceKind: z.enum(["initialize", "publish", "verify"]),
    sourceRequestDigest: sha,
    outcome: instagramPublicationOutcomeSchema,
  })
  .superRefine((value, ctx) => {
    const legal =
      value.sourceKind === "initialize"
        ? value.outcome.kind === "container"
        : value.sourceKind === "publish"
          ? value.outcome.kind === "media"
          : value.outcome.kind === "public" ||
            (value.outcome.kind === "unknown" &&
              value.outcome.reason === "original_locator_conflict");
    if (!legal)
      ctx.addIssue({
        code: "custom",
        message: "Late evidence must be a known exact original source result.",
      });
  });
