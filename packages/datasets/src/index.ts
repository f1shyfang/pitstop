import { z } from "zod";

export const roles = [
  "consumer",
  "curator",
  "reviewer",
  "administrator",
] as const;
export type Role = (typeof roles)[number];
export function permits(actual: Role, required: Role) {
  return roles.indexOf(actual) >= roles.indexOf(required);
}
export class DatasetError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    public retryable = false,
  ) {
    super(message);
  }
}
export const id = z.uuid();
export const permissionSchema = z.strictObject({
  internalReview: z.enum(["unknown", "allowed", "denied"]),
  externalModel: z.enum(["unknown", "allowed", "denied"]),
  downstreamUse: z.enum(["unknown", "allowed", "denied"]),
});
export type Permissions = z.infer<typeof permissionSchema>;
const label = z.string().max(300).nullable();
export const patternSchema = z.strictObject({
  hook: label,
  topic: label,
  niche: label,
  audience: label,
  tone: label,
  narrative: label,
  emotion: label,
  cta: label,
  format: label,
  persuasion: label,
  explanation: z.string().max(2000),
});
export type Patterns = z.infer<typeof patternSchema>;
export const metricSchema = z
  .strictObject({
    kind: z.enum(["likes", "comments", "reposts", "views"]),
    raw: z.string().max(100),
    value: z.number().nonnegative().finite().nullable(),
    precision: z.enum(["exact", "approximate", "unknown"]),
  })
  .superRefine((metric, ctx) => {
    if (metric.precision === "unknown" && metric.value !== null)
      ctx.addIssue({
        code: "custom",
        message: "Unknown metrics cannot carry an inferred numeric value.",
      });
    if (metric.precision !== "unknown" && metric.value === null)
      ctx.addIssue({
        code: "custom",
        message: "A numeric interpretation requires a value.",
      });
  });
export const observationSchema = z
  .strictObject({
    platform: z.enum(["linkedin", "x"]),
    postType: z.enum(["text", "article_preview", "thread", "quote", "repost"]),
    platformId: z.string().max(500).nullable(),
    author: label,
    handle: label,
    body: z.string().max(50000).nullable(),
    publicationLabel: label,
    hashtags: z.array(z.string().max(300)).max(100),
    links: z.array(z.string().max(2000)).max(100),
    metrics: z.array(metricSchema).max(4),
    mediaType: z.enum(["none", "image", "video", "document", "unknown"]),
    completeness: z.enum(["complete", "partial", "unreadable"]),
    incompleteReasons: z.array(z.string().max(500)).max(20),
    threadComplete: z.boolean().nullable(),
    relationship: z
      .strictObject({
        kind: z.enum(["reply", "quote", "repost"]),
        visibleTarget: z.string().max(500),
      })
      .nullable(),
    evidence: z
      .array(
        z.strictObject({
          frameId: z.string().max(100),
          field: z.string().max(100),
          confidence: z.number().min(0).max(1).nullable(),
          box: z
            .strictObject({
              x: z.number().min(0).max(1),
              y: z.number().min(0).max(1),
              width: z.number().positive().max(1),
              height: z.number().positive().max(1),
            })
            .nullable(),
        }),
      )
      .min(1)
      .max(200),
  })
  .superRefine((post, ctx) => {
    if (
      post.completeness === "complete" &&
      (!post.body?.trim() || post.postType === "article_preview")
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Complete bodies must be readable; article previews are partial.",
      });
    if (new Set(post.metrics.map((m) => m.kind)).size !== post.metrics.length)
      ctx.addIssue({
        code: "custom",
        message: "Duplicate metric kinds in one observation.",
      });
  });
export type Observation = z.infer<typeof observationSchema>;
export const extractionSchema = z.strictObject({
  posts: z.array(observationSchema).max(40),
});
export const frameSchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  timestampMs: z.number().int().nonnegative(),
});
export type Frame = z.infer<typeof frameSchema>;
export const stages = [
  "validate",
  "sample",
  "extract",
  "classify",
  "embed",
  "export",
  "delete",
] as const;
export type Stage = (typeof stages)[number];
export const uploadSchema = z.strictObject({
  workspaceId: id,
  filename: z.string().min(1).max(255),
  bytes: z
    .number()
    .int()
    .positive()
    .max(1024 ** 3),
  mediaType: z.enum(["video/mp4", "video/quicktime"]),
  capturedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  declaration: z.string().min(10).max(4000),
});
export const patchSchema = z.strictObject({
  expectedRevision: id,
  observed: observationSchema,
  patterns: patternSchema.nullable(),
});
export const reviewSchema = z.strictObject({
  expectedRevision: id,
  action: z.enum(["approve", "reject", "reopen", "restore"]),
  reason: z.string().max(2000).default(""),
});
export const filterSchema = z.strictObject({
  platform: z.enum(["linkedin", "x"]).optional(),
  topic: z.string().max(300).optional(),
  audience: z.string().max(300).optional(),
  hook: z.string().max(300).optional(),
  format: z.string().max(300).optional(),
});
export const searchSchema = z.strictObject({
  workspaceId: id,
  query: z.string().max(2000).default(""),
  mode: z.enum(["keyword", "semantic", "hybrid"]).default("keyword"),
  filters: filterSchema.default({}),
  limit: z.number().int().min(1).max(50).default(10),
});
export type Filters = z.infer<typeof filterSchema>;
export type Search = z.infer<typeof searchSchema>;
export const answerRequestSchema = z.strictObject({
  workspaceId: id,
  question: z.string().trim().min(1).max(2000),
  platform: z.enum(["x", "linkedin"]).default("x"),
  mode: z.enum(["keyword", "hybrid"]).default("keyword"),
});
export const answerDraftSchema = z.strictObject({
  status: z.enum(["answered", "insufficient_evidence"]),
  statements: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(2000),
        sourceIds: z.array(z.string().min(1).max(20)).min(1).max(5),
      }),
    )
    .max(6),
});
export type AnswerDraft = z.infer<typeof answerDraftSchema>;
export type AnswerSource = {
  sourceId: string;
  postId: string;
  revisionId: string;
  platform: "x" | "linkedin";
  author: string | null;
  body: string;
  truncated: boolean;
};
export type CorpusSummary = {
  sourceId: string;
  name: string;
  imported: number;
  eligible: number;
  indexed: number;
  indexingModel: string;
  sourceRef: string;
  callsUsed: number;
  callLimit: number;
};
export type DatasetAnswer = AnswerDraft & {
  sources: AnswerSource[];
  model: string | null;
  promptVersion: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
};
export type ModelResult<T> = { value: T; model: string; promptVersion: string };
export const relayPlanSchema = z.strictObject({
  intent: z.enum(["general", "library"]),
  response: z.string().max(6000),
  query: z.string().max(500),
  purpose: z.enum(["answer", "draft"]),
  reusePrevious: z.boolean(),
});
export type RelayPlan = z.infer<typeof relayPlanSchema>;
export type AnswerContext = {
  purpose: "answer" | "draft";
  conversation?: string;
};
export interface Intelligence {
  forWorkspace?: (workspace: string) => Intelligence;
  planChat?(history: string, signal?: AbortSignal): Promise<RelayPlan>;
  analysisModel?: string;
  analysisPromptVersion?: string;
  analyzeAnalysis?(
    observed: Observation,
    signal?: AbortSignal,
  ): Promise<ModelResult<import("./analysis").AnalysisPayload>>;
  embedMany?(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<{ vectors: number[][]; model: string }>;
  answer?(
    question: string,
    sources: AnswerSource[],
    signal?: AbortSignal,
    context?: AnswerContext,
  ): Promise<
    ModelResult<AnswerDraft> & {
      usage: { inputTokens: number; outputTokens: number };
    }
  >;
  extract(
    frames: Array<Frame & { bytes: Uint8Array }>,
    signal?: AbortSignal,
  ): Promise<ModelResult<Observation[]>>;
  classify(
    observed: Observation,
    signal?: AbortSignal,
  ): Promise<ModelResult<Patterns>>;
  embed(
    text: string,
    signal?: AbortSignal,
  ): Promise<{ vector: number[]; model: string }>;
}
export type EligibleInput = {
  approved: boolean;
  current: boolean;
  complete: boolean;
  canonical: boolean;
  suspended: boolean;
  deleted: boolean;
  evidence: boolean;
  permitted: boolean;
  classified: boolean;
  openDuplicates: boolean;
};
export function eligible(p: EligibleInput) {
  return (
    p.approved &&
    p.current &&
    p.complete &&
    p.canonical &&
    !p.suspended &&
    !p.deleted &&
    p.evidence &&
    p.permitted &&
    p.classified &&
    !p.openDuplicates
  );
}
export function inspiration(observed: Observation, patterns: Patterns) {
  return `${observed.body ?? ""}\n${JSON.stringify(patterns)}`;
}
export function csv(records: Record<string, unknown>[]) {
  const columns = [
    "schemaVersion",
    "generatedAt",
    "workspaceId",
    "postId",
    "revisionId",
    "platform",
    "postType",
    "author",
    "handle",
    "body",
    "publicationLabel",
    "completeness",
    "engagementObservations",
    "creativePatterns",
    "modelVersions",
    "provenance",
  ];
  const cell = (value: unknown) => {
    let s =
      value == null
        ? "\\N"
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value).replaceAll("\\", "\\\\");
    if (typeof value === "string" && /^[\s]*[=+@-]/.test(s)) s = `'${s}`;
    return `"${s.replaceAll('"', '""')}"`;
  };
  return `${columns.join(",")}\r\n${records.map((r) => columns.map((c) => cell(r[c])).join(",")).join("\r\n")}\r\n`;
}
export function diversify<
  T extends {
    id: string;
    author: string | null;
    canonicalId?: string;
    threadId?: string | null;
  },
>(rows: T[], limit: number) {
  const authors = new Map<string, number>();
  const groups = new Set<string>();
  return rows
    .filter((row) => {
      const group = row.threadId ?? row.canonicalId ?? row.id;
      if (
        groups.has(group) ||
        (row.author && (authors.get(row.author) ?? 0) >= 2)
      )
        return false;
      groups.add(group);
      if (row.author)
        authors.set(row.author, (authors.get(row.author) ?? 0) + 1);
      return true;
    })
    .slice(0, limit);
}
