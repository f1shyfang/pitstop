import { z } from "zod";

export const analysisTaxonomyVersion = "post-library-v1" as const;
export const analysisContentTypes = [
  "informative",
  "educational",
  "personal_anecdote",
  "opinion",
  "case_study",
  "promotional",
  "announcement",
  "entertaining",
  "inspirational",
] as const;
export const librarySearchSchema = z.strictObject({
  workspaceId: z.uuid(),
  query: z.string().max(2000).default(""),
  mode: z.enum(["keyword", "semantic", "hybrid"]).default("keyword"),
  funnel: z
    .enum([
      "awareness",
      "consideration",
      "conversion",
      "unclear",
      "unclassified",
    ])
    .optional(),
  contentTypes: z
    .string()
    .max(250)
    .optional()
    .refine((value) => {
      if (value === undefined) return true;
      const tags = value.split(",");
      return (
        tags.length > 0 &&
        tags.length <= 10 &&
        new Set(tags).size === tags.length &&
        tags.every(
          (tag) =>
            tag === "unclassified" ||
            analysisContentTypes.includes(
              tag as (typeof analysisContentTypes)[number],
            ),
        )
      );
    }, "Invalid or duplicate content type filter."),
  topic: z.string().max(300).optional(),
  audience: z.string().max(300).optional(),
  hook: z.string().max(300).optional(),
  format: z.string().max(300).optional(),
  tone: z.string().max(300).optional(),
  narrative: z.string().max(300).optional(),
  emotion: z.string().max(300).optional(),
  cta: z.string().max(300).optional(),
  persuasion: z.string().max(300).optional(),
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(50).default(20),
});
export type LibrarySearch = z.input<typeof librarySearchSchema>;
const span = z.strictObject({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  quote: z.string().min(1).max(1000),
});
const explanation = z.string().min(1).max(2000);
export const analysisPayloadSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    taxonomyVersion: z.literal(analysisTaxonomyVersion),
    funnel: z.strictObject({
      stage: z.enum(["awareness", "consideration", "conversion", "unclear"]),
      explanation,
      evidence: z.array(span).max(20),
    }),
    contentTypes: z
      .array(
        z.strictObject({
          type: z.enum([
            "informative",
            "educational",
            "personal_anecdote",
            "opinion",
            "case_study",
            "promotional",
            "announcement",
            "entertaining",
            "inspirational",
          ]),
          explanation,
          evidence: z.array(span).max(20),
        }),
      )
      .max(9),
    sections: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(80),
          role: z.enum([
            "hook",
            "setup",
            "problem",
            "insight",
            "evidence",
            "takeaway",
            "cta",
          ]),
          start: z.number().int().nonnegative(),
          end: z.number().int().positive(),
          quote: z.string().min(1).max(5000),
          purpose: z.string().min(1).max(1000),
          format: z.enum(["paragraph", "list", "line"]),
        }),
      )
      .max(100),
    requires: z
      .array(z.enum(["personal_experience", "customer_result", "metric"]))
      .max(3),
  })
  .superRefine((payload, ctx) => {
    const spans = [
      ...payload.funnel.evidence,
      ...payload.contentTypes.flatMap((x) => x.evidence),
      ...payload.sections,
    ];
    for (const item of spans)
      if (item.end <= item.start)
        ctx.addIssue({
          code: "custom",
          message: "Span end must be greater than start.",
        });
    const sectionIds = payload.sections.map((section) => section.id);
    if (new Set(sectionIds).size !== sectionIds.length)
      ctx.addIssue({ code: "custom", message: "Section ids must be unique." });
    for (let i = 1; i < payload.sections.length; i++) {
      const previous = payload.sections[i - 1];
      const current = payload.sections[i];
      if (current.start < previous.start || current.start < previous.end)
        ctx.addIssue({
          code: "custom",
          message: "Sections must be ordered and non-overlapping.",
        });
    }
    const contentTypeIds = payload.contentTypes.map((item) => item.type);
    if (new Set(contentTypeIds).size !== contentTypeIds.length)
      ctx.addIssue({
        code: "custom",
        message: "Content types must be unique.",
      });
    if (new Set(payload.requires).size !== payload.requires.length)
      ctx.addIssue({ code: "custom", message: "Requirements must be unique." });
  });
export type AnalysisPayload = z.infer<typeof analysisPayloadSchema>;
export type AnalysisRecord = {
  id: string;
  postId: string;
  revisionId: string;
  version: number;
  payload: AnalysisPayload;
  origin: "model" | "human";
  actorId: string | null;
  model: string | null;
  promptVersion: string | null;
  createdAt: string;
};
export const validateAnalysisSpans = (
  payload: AnalysisPayload,
  body: string,
) => {
  const points = Array.from(body);
  const spans = [
    ...payload.funnel.evidence,
    ...payload.contentTypes.flatMap((x) => x.evidence),
    ...payload.sections,
  ];
  for (const item of spans) {
    if (
      item.end > points.length ||
      points.slice(item.start, item.end).join("") !== item.quote
    )
      return false;
  }
  return true;
};

/** Repair arithmetic offsets only when the exact returned quote occurs once.
 * Ambiguous or altered quotations remain invalid and cannot be silently grounded.
 */
export function groundAnalysisSpans(
  payload: AnalysisPayload,
  body: string,
): AnalysisPayload {
  const points = Array.from(body);
  const ground = <T extends { start: number; end: number; quote: string }>(
    span: T,
  ): T => {
    if (points.slice(span.start, span.end).join("") === span.quote) return span;
    const quote = Array.from(span.quote),
      matches: number[] = [];
    for (let i = 0; i <= points.length - quote.length; i++)
      if (points.slice(i, i + quote.length).join("") === span.quote)
        matches.push(i);
    return matches.length === 1
      ? { ...span, start: matches[0], end: matches[0] + quote.length }
      : span;
  };
  return {
    ...payload,
    funnel: {
      ...payload.funnel,
      evidence: payload.funnel.evidence.map(ground),
    },
    contentTypes: payload.contentTypes.map((tag) => ({
      ...tag,
      evidence: tag.evidence.map(ground),
    })),
    sections: payload.sections.map(ground),
  };
}
