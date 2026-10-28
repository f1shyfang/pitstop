import { readFile } from "node:fs/promises";
import { evaluate } from "@repo/datasets/evaluation";
import { z } from "zod";

const box = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});
const post = z.object({
  id: z.string(),
  platform: z.enum(["linkedin", "x"]),
  frameId: z.string(),
  box,
  ranges: z.array(
    z.object({ start: z.number().nonnegative(), end: z.number().positive() }),
  ),
  text: z.string().nullable(),
  readable: z.boolean(),
});
const schema = z.array(
  z.object({
    recordingId: z.string(),
    gold: z.array(post).max(500),
    predictions: z.array(post).max(500),
  }),
);
const [filename] = process.argv.slice(2);
if (!filename)
  throw new Error("Supply a local annotated evaluation JSON filename.");
const corpus = schema.parse(JSON.parse(await readFile(filename, "utf8")));
const results = corpus.flatMap((record) =>
  ["linkedin", "x"].map((platform) => ({
    recordingId: record.recordingId,
    platform,
    ...evaluate(
      record.gold.filter((p) => p.platform === platform),
      record.predictions.filter((p) => p.platform === platform),
    ),
  })),
);
// Print scores and identifiers only, never the permissioned body text.
console.log(JSON.stringify({ schemaVersion: 1, recordings: results }, null, 2));
