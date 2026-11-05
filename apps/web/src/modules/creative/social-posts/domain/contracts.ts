import { z } from "zod";

const key = z.string().min(1).max(200);
const instant = z.iso.datetime();
export const platformSchema = z.enum(["linkedin", "x"]);
export type Platform = z.infer<typeof platformSchema>;
export const refSchema = z.strictObject({
  id: key,
  revision: key,
  contentHash: key,
  permissionVersion: key,
});
export type Ref = z.infer<typeof refSchema>;
export const subjectSchema = z.strictObject({
  brandId: key,
  productId: key.nullable(),
  speakerId: key.nullable(),
});
export const factSchema = z.strictObject({
  ref: refSchema,
  kind: z.enum(["identity", "business_summary", "support"]),
  subject: subjectSchema,
  statement: z.string().min(1).max(12000),
  qualifiers: z.array(z.string().max(2000)).max(30),
  confirmedBy: key,
  processing: z.literal("allowed"),
  publicOutput: z.literal("allowed"),
  validFrom: instant.nullable(),
  validUntil: instant.nullable(),
});
export type Fact = z.infer<typeof factSchema>;
export const exampleSchema = z.strictObject({
  ref: refSchema,
  platform: platformSchema,
  body: z.string().min(1).max(10000),
  authorId: key.nullable(),
  canonicalId: key,
  patternIds: z.array(key).max(30),
  processing: z.literal("allowed"),
  publicOutput: z.literal("allowed"),
  relevant: z.literal(true),
});
export type Example = z.infer<typeof exampleSchema>;
export const ruleSchema = z.strictObject({
  ref: refSchema,
  mandatory: z.boolean(),
  // Local value may contain a secret. Only externalText may enter a prompt.
  literal: z.string().min(1).max(2000).nullable(),
  externalText: z.string().min(1).max(2000).nullable(),
  enforcement: z.enum(["require_literal", "forbid_literal", "semantic"]),
});
export type Rule = z.infer<typeof ruleSchema>;
export const briefSchema = z.strictObject({
  id: key,
  revision: key,
  headVersion: z.number().int().positive(),
  workspaceId: key,
  platform: platformSchema,
  subject: subjectSchema,
  audience: z.string().min(1).max(2000),
  topic: z.string().min(1).max(2000),
  objective: z.string().min(1).max(2000),
  takeaway: z.string().min(1).max(2000),
});
export const contextInputSchema = z.strictObject({
  id: key,
  use: z.enum(["generation", "revision_recovery"]),
  target: z
    .strictObject({
      variantId: key,
      revisionId: key,
      textHash: key,
      selectionVersion: z.number().int().nonnegative(),
    })
    .nullable(),
  brief: briefSchema,
  voice: z.string().max(1000).optional(),
  briefProcessing: z.literal("allowed"),
  mode: z.enum(["rag", "brand_only", "reference_adaptation"]),
  facts: z.array(factSchema).min(1).max(30),
  rules: z.array(ruleSchema).max(100),
  examples: z.array(exampleSchema).max(5),
  // A separately confirmed, single-anchor adaptation. Ordinary RAG still needs two examples.
  referenceAdaptation: z
    .strictObject({
      formatting: z
        .array(
          z.strictObject({ blank: z.boolean(), prefix: z.string().nullable() }),
        )
        .min(1)
        .max(10000)
        .optional(),
      anchorId: key,
      analysisId: key,
      analysisVersion: z.number().int().positive(),
      taxonomyVersion: key,
      structure: z
        .array(
          z.strictObject({
            role: z.enum([
              "hook",
              "setup",
              "problem",
              "insight",
              "evidence",
              "takeaway",
              "cta",
            ]),
            format: z.enum(["paragraph", "list", "line"]),
            purpose: z.string().min(1).max(1000),
          }),
        )
        .min(1)
        .max(7),
    })
    .optional(),
  exclusions: z.array(key).max(100),
  mandatoryRuleFingerprint: key,
  bindingVersion: key,
  policyVersion: key,
  modelManifestVersion: key,
  stagePlanVersion: key,
  confirmedAt: instant,
  generationAdmissionUntil: instant.nullable(),
});
export type ContextInput = z.infer<typeof contextInputSchema>;
export type Context = ContextInput & { signature: string };
export type DependencyState = {
  ref: Ref;
  permitted: boolean;
  eligible: boolean;
};
// Must come from live owner reads UNDER their guards in the supplied AppTx.
export type LiveContext = {
  workspaceId: string;
  briefRevision: string;
  briefHeadVersion: number;
  mandatoryRuleFingerprint: string;
  bindingVersion: string;
  requiredPolicyVersion: string;
  facts: DependencyState[];
  rules: DependencyState[];
  examples: DependencyState[];
  lineageQuarantined: boolean;
};

export const candidateSchema = z.strictObject({
  slot: z.number().int().min(1).max(3),
  text: z.string().min(1).max(24000),
  angle: z.string().min(1).max(500),
  rationale: z.string().min(1).max(1000),
  proposedFactRefs: z.array(key).max(30),
  proposedPatternRefs: z.array(key).max(30),
});
export const generationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  variants: z.array(candidateSchema).min(1).max(3),
});
export type Candidate = z.infer<typeof candidateSchema>;
export const preparationSchema = z.strictObject({
  conflictsCompleted: z.literal(true),
  conflicts: z
    .array(
      z.strictObject({
        factIds: z.array(key).min(1).max(30),
        verdict: z.enum(["conflict", "uncertain"]),
        reason: z.string().min(1).max(1000),
      }),
    )
    .max(30),
  relevanceCompleted: z.literal(true),
  relevance: z
    .array(
      z.strictObject({
        exampleId: key,
        topic: z.enum(["direct", "transferable", "unrelated", "uncertain"]),
        audience: z.enum(["same", "adjacent", "unrelated", "uncertain"]),
        objective: z.enum(["same", "compatible", "unrelated", "uncertain"]),
      }),
    )
    .max(10),
});
export type Preparation = z.infer<typeof preparationSchema>;
export const validationSchema = z.strictObject({
  claimsCompleted: z.literal(true),
  rulesCompleted: z.literal(true),
  originalityCompleted: z.literal(true),
  structureCompleted: z.literal(true),
  structure: z.strictObject({
    score: z.number().min(0).max(1),
    notes: z.array(z.string().max(500)).max(10),
    sections: z
      .array(
        z.strictObject({
          role: z.enum([
            "hook",
            "setup",
            "problem",
            "insight",
            "evidence",
            "takeaway",
            "cta",
          ]),
          format: z.enum(["paragraph", "list", "line"]),
          purpose: z.string().min(1).max(1000),
          start: z.number().int().nonnegative(),
          end: z.number().int().positive(),
          quote: z.string().min(1).max(6000),
        }),
      )
      .max(7)
      .optional(),
  }),
  claims: z
    .array(
      z.strictObject({
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
        quote: z.string().min(1).max(6000),
        subject: subjectSchema,
        factIds: z.array(key).max(30),
        verdict: z.enum(["supported", "unsupported", "uncertain", "opinion"]),
        reason: z.string().min(1).max(1000),
      }),
    )
    .max(100),
  rules: z
    .array(
      z.strictObject({
        ruleId: key,
        verdict: z.enum(["pass", "violation", "uncertain"]),
        reason: z.string().max(1000),
      }),
    )
    .max(100),
  originality: z
    .array(
      z.strictObject({
        exampleId: key,
        verdict: z.enum(["distinct", "copy", "uncertain"]),
        reason: z.string().max(1000),
      }),
    )
    .max(5),
});
export type ModelValidation = z.infer<typeof validationSchema>;

export class SocialPostError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 409,
  ) {
    // Never include prompts, source text or provider error messages.
    super(code);
    this.name = "SocialPostError";
  }
}
