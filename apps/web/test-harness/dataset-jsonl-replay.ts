import {
  type Observation,
  observationSchema,
  type Patterns,
  patternSchema,
} from "@repo/datasets";
import { z } from "zod";

const envelope = z.object({
  schemaVersion: z.literal(1),
  postId: z.uuid(),
  revisionId: z.uuid(),
  creativePatterns: patternSchema,
});
const extractionEnvelope = z.object({
  postId: z.uuid(),
  sourceRecording: z.literal("X_posts_only.mp4"),
  reviewState: z.enum(["needs_review", "approved", "rejected"]),
  observed: observationSchema,
  patterns: patternSchema,
});

export function parseDatasetJsonl(text: string) {
  if (Buffer.byteLength(text) > 8 * 1024 * 1024)
    throw new Error("JSONL replay is limited to 8 MiB.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const records: Array<{
    originalPostId: string;
    originalRevisionId: string | null;
    observed: Observation;
    patterns: Patterns;
  }> = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (records.length >= 1000)
      throw new Error("JSONL replay is limited to 1000 posts.");
    try {
      const raw = JSON.parse(line);
      const extraction = raw.observed ? extractionEnvelope.parse(raw) : null;
      const meta = extraction ?? envelope.parse(raw);
      const observed =
        extraction?.observed ??
        observationSchema.parse(
          Object.fromEntries(
            Object.keys(observationSchema.shape).map((field) => [
              field,
              raw[field],
            ]),
          ),
        );
      if (observed.platform !== "x" || observed.completeness !== "complete")
        throw new Error("Expected a complete X post.");
      if (records.some((record) => record.originalPostId === meta.postId))
        throw new Error("Duplicate exported post ID.");
      records.push({
        originalPostId: meta.postId,
        originalRevisionId: extraction ? null : envelope.parse(raw).revisionId,
        observed,
        patterns: extraction?.patterns ?? envelope.parse(raw).creativePatterns,
      });
    } catch (cause) {
      throw new Error(`Invalid dataset JSONL at line ${index + 1}.`, { cause });
    }
  }
  if (!records.length) throw new Error("Dataset JSONL has no records.");
  return records;
}
