import { z } from "zod";
import { DatasetError, observationSchema, patternSchema } from "./index";

const recordSchema = z.object({
  postId: z.uuid(),
  sourceRecording: z.string().min(1).max(255),
  reviewState: z.enum(["needs_review", "approved", "rejected"]),
  observed: observationSchema,
  patterns: patternSchema,
  modelVersions: z.record(z.string().max(100), z.string().max(300)),
});
export type CorpusRecord = z.infer<typeof recordSchema>;

export function parseCorpus(text: string): CorpusRecord[] {
  if (new TextEncoder().encode(text).length > 8 * 1024 * 1024)
    throw new DatasetError(
      "CORPUS_TOO_LARGE",
      413,
      "Corpus must be at most 8 MiB.",
    );
  const records: CorpusRecord[] = [];
  const identities = new Set<string>();
  for (const [line, value] of text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .entries()) {
    if (!value.trim()) continue;
    if (records.length >= 1000)
      throw new DatasetError(
        "CORPUS_TOO_LARGE",
        413,
        "Corpus must have at most 1000 posts.",
      );
    try {
      const record = recordSchema.parse(JSON.parse(value));
      if (
        record.observed.platform !== "x" ||
        record.observed.completeness !== "complete" ||
        identities.has(record.postId)
      )
        throw new Error("Not a distinct complete X observation");
      identities.add(record.postId);
      records.push(record);
    } catch {
      throw new DatasetError(
        "INVALID_CORPUS",
        422,
        `Invalid complete X corpus record at line ${line + 1}.`,
      );
    }
  }
  if (!records.length)
    throw new DatasetError("INVALID_CORPUS", 422, "Corpus has no posts.");
  return records;
}
