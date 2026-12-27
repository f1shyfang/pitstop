import { z } from "zod";
import { slotsForMode } from "./model";

export const normalizeText = (value: string): string =>
  value.replace(/\r\n?/g, "\n");
export const codePointCount = (value: string): number =>
  [...normalizeText(value)].length;
const bounded = (max: number, required = false) =>
  z
    .string()
    .transform(normalizeText)
    .refine((v) => codePointCount(v) <= max, `Maximum ${max} characters.`)
    .refine((v) => !required || v.trim().length > 0, "Required.");
const reference = bounded(2048).refine((v) => {
  try {
    return ["https:", "http:"].includes(new URL(v).protocol);
  } catch {
    return false;
  }
}, "Use an HTTP or HTTPS reference URL.");
export const modeSchema = z.enum(["connection_request", "existing_connection"]);
export const slotSchema = z.enum([
  "note",
  "initial",
  "follow_up_1",
  "follow_up_2",
]);
export const factSchema = z.strictObject({
  id: z.uuid(),
  subject: bounded(200, true),
  attribute: bounded(200, true).optional(),
  text: bounded(1000, true),
  classification: z.enum(["confirmed", "hypothesis", "excluded"]),
  sourceLabel: bounded(200).optional(),
  sourceUrl: reference.optional(),
});
export const factsSchema = z
  .array(factSchema)
  .max(20)
  .refine(
    (facts) => new Set(facts.map((f) => f.id)).size === facts.length,
    "Fact IDs must be unique.",
  );
export const briefSchema = z
  .strictObject({
    sender: bounded(200, true),
    offer: bounded(1000, true),
    audience: bounded(1000).default(""),
    cta: bounded(1000, true),
    tone: bounded(200).default("concise, professional, conversational"),
    language: z.literal("en").default("en"),
    facts: factsSchema.default([]),
  })
  .superRefine((v, ctx) => {
    if (
      codePointCount(
        [
          v.sender,
          v.offer,
          v.audience,
          v.cta,
          v.tone,
          ...v.facts.map(
            (f) =>
              `${f.subject}${f.attribute ?? ""}${f.text}${f.sourceLabel ?? ""}${f.sourceUrl ?? ""}`,
          ),
        ].join(""),
      ) > 8000
    )
      ctx.addIssue({
        code: "custom",
        message: "Context exceeds 8,000 characters.",
      });
  });
export const prospectSchema = z
  .strictObject({
    name: bounded(200, true),
    role: bounded(200).default(""),
    company: bounded(200).default(""),
    profileUrl: reference.optional(),
    facts: factsSchema.default([]),
  })
  .refine((v) => v.role.trim().length > 0 || v.company.trim().length > 0, {
    path: ["role"],
    message: "Add recipient role or company context.",
  });
export const savedTextSchema = bounded(10000);
export const findingSchema = z.strictObject({
  id: bounded(200, true),
  code: bounded(200, true),
  severity: z.enum(["blocking", "advisory"]),
  message: bounded(1000, true),
  factIds: z.array(z.uuid()).max(20).optional(),
});
export const conflictSchema = z.strictObject({
  id: bounded(200, true),
  factIds: z.array(z.uuid()).min(2).max(20),
  reason: bounded(1000, true),
});
export const semanticReviewSchema = z.strictObject({
  conflicts: z.array(conflictSchema).max(20),
  findings: z.array(findingSchema).max(50),
  mappings: z
    .array(
      z.strictObject({
        claim: bounded(1000, true),
        factIds: z.array(z.uuid()).min(1).max(20),
      }),
    )
    .max(50),
});
export const generationOutputSchema = z.strictObject({
  candidates: z
    .array(
      z.strictObject({
        slot: slotSchema,
        text: bounded(800, true),
        factIds: z.array(z.uuid()).max(20),
      }),
    )
    .min(1)
    .max(3),
  conflicts: z.array(conflictSchema).max(20),
});

export const resolutionSchema = z.discriminatedUnion("choice", [
  z.strictObject({
    conflictId: bounded(200, true),
    choice: z.literal("select"),
    selectedFactId: z.uuid(),
  }),
  z.strictObject({
    conflictId: bounded(200, true),
    choice: z.literal("exclude_all"),
  }),
  z.strictObject({
    conflictId: bounded(200, true),
    choice: z.literal("replace"),
    replacement: factSchema,
  }),
]);
export const contextSchema = z
  .strictObject({
    id: z.uuid(),
    workspaceId: z.uuid(),
    prospectId: z.uuid(),
    briefRevisionId: z.uuid(),
    prospectRevisionId: z.uuid(),
    briefSnapshot: briefSchema,
    prospectSnapshot: prospectSchema,
    requiredFactIds: z.array(z.uuid()).max(20),
    fieldBindings: z.strictObject({
      sender: z.uuid().optional(),
      offer: z.uuid().optional(),
      audience: z.uuid().optional(),
      cta: z.uuid().optional(),
      tone: z.uuid().optional(),
      recipient_name: z.uuid().optional(),
      recipient_role: z.uuid().optional(),
      recipient_company: z.uuid().optional(),
    }),
    reviewVersion: z.number().int().positive(),
    reviewerVersion: bounded(200, true),
    status: z.enum([
      "pending",
      "clear",
      "blocked",
      "unavailable",
      "incomplete",
    ]),
    confirmedReviewVersion: z.number().int().positive().nullable(),
    facts: factsSchema,
    conflicts: z.array(conflictSchema).max(20),
    reviewFindings: z.array(findingSchema).max(50).optional().default([]),
    parentContextId: z.uuid().optional(),
    resolutions: z.array(resolutionSchema).max(20).optional(),
  })
  .superRefine((value, ctx) => {
    const ids = new Set(value.facts.map((fact) => fact.id));
    if (
      value.requiredFactIds.some((id) => !ids.has(id)) ||
      Object.values(value.fieldBindings).some((id) => !ids.has(id)) ||
      value.conflicts.some((conflict) =>
        conflict.factIds.some((id) => !ids.has(id)),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Context references unknown facts.",
      });
    if (
      value.confirmedReviewVersion !== null &&
      value.confirmedReviewVersion !== value.reviewVersion
    )
      ctx.addIssue({
        code: "custom",
        message: "Confirmation must match the context review version.",
      });
    if (
      value.facts.reduce(
        (count, fact) =>
          count +
          codePointCount(
            fact.subject +
              (fact.attribute ?? "") +
              fact.text +
              (fact.sourceLabel ?? "") +
              (fact.sourceUrl ?? ""),
          ),
        0,
      ) > 8000
    )
      ctx.addIssue({
        code: "custom",
        message: "Context exceeds 8,000 characters.",
      });
  });
export const validationIdentitySchema = z.strictObject({
  workspaceId: z.uuid(),
  draftId: z.uuid(),
  slot: slotSchema,
  textRevisionId: z.uuid(),
  contextId: z.uuid(),
  contextReviewVersion: z.number().int().positive(),
  precedingRevisionIds: z.array(z.uuid()).max(2),
  validatorVersion: bounded(200, true),
});
export const validationResultSchema = z.strictObject({
  id: z.uuid(),
  identity: validationIdentitySchema,
  status: z.enum(["pending", "pass", "block", "unavailable"]),
  findings: z.array(findingSchema).max(50),
  mappings: z
    .array(
      z.strictObject({
        claim: bounded(1000, true),
        factIds: z.array(z.uuid()).min(1).max(20),
      }),
    )
    .max(50),
});
export const textRevisionSchema = z.strictObject({
  id: z.uuid(),
  candidateId: z.uuid(),
  draftId: z.uuid(),
  slot: slotSchema,
  text: savedTextSchema,
});
export const acceptanceSchema = z.strictObject({
  id: z.uuid(),
  identity: validationIdentitySchema,
  validationId: z.uuid(),
  acknowledgedWarningIds: z.array(bounded(200, true)).max(50),
});
export const draftSchema = z.strictObject({
  id: z.uuid(),
  workspaceId: z.uuid(),
  prospectId: z.uuid(),
  mode: modeSchema,
  version: z.number().int().positive(),
  contextId: z.uuid(),
  contextEpoch: z.number().int().positive(),
  selected: z.partialRecord(slotSchema, textRevisionSchema),
  acceptances: z.partialRecord(slotSchema, acceptanceSchema),
});
export const contextReviewIdentitySchema = z.strictObject({
  contextId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reviewerVersion: bounded(200, true),
});
export const savedConflictSchema = z.strictObject({
  id: bounded(200, true),
  factIds: z.array(z.uuid()).min(2).max(20),
  reason: bounded(1000, true),
});
export const pageCursorSchema = z.strictObject({
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});
export const providerEvidenceSchema = z.strictObject({
  requestKey: bounded(200, true),
  providerRequestId: bounded(200).optional(),
  modelVersion: bounded(200, true),
  settingsVersion: bounded(200, true),
  safeCode: z
    .string()
    .regex(/^[A-Z_]{1,80}$/)
    .optional(),
});
export const generationFingerprintSchema = z
  .strictObject({
    draftId: z.uuid(),
    prospectId: z.uuid(),
    mode: modeSchema,
    contextId: z.uuid(),
    contextReviewVersion: z.number().int().positive(),
    contextEpoch: z.number().int().positive(),
    generatorVersion: bounded(200, true),
    slots: z.array(slotSchema).min(1).max(3),
    targetRevisionIds: z.array(z.uuid().nullable()).min(1).max(3),
    precedingRevisionIds: z.array(z.uuid()).max(2),
  })
  .superRefine((value, ctx) => {
    // Selective regeneration depends on every preceding step. A complete
    // sequence instead binds all three targets in their canonical order.
    const order = slotsForMode(value.mode);
    const selective = value.slots.length === 1;
    if (
      value.slots.length !== value.targetRevisionIds.length ||
      (selective
        ? order.indexOf(value.slots[0]) !== value.precedingRevisionIds.length
        : value.precedingRevisionIds.length !== 0 ||
          value.slots.length !== order.length ||
          value.slots.some((slot, index) => slot !== order[index]))
    )
      ctx.addIssue({
        code: "custom",
        message: "Generation fingerprint is inconsistent.",
      });
  });
export const generationRequestPayloadSchema = z.strictObject({
  kind: z.literal("generation_request"),
  operation: z.enum(["whole_set", "slot"]),
  promptVersion: bounded(200, true),
  schemaVersion: bounded(200, true),
  precedingTexts: z.array(savedTextSchema).max(2),
});
export const generationStagingPayloadSchema = z.strictObject({
  kind: z.literal("generation_staging"),
  request: generationRequestPayloadSchema,
  result: z.strictObject({
    candidates: generationOutputSchema.shape.candidates,
    conflicts: generationOutputSchema.shape.conflicts,
    evidence: providerEvidenceSchema,
  }),
});
