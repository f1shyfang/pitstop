import { z } from "zod";
import { PlanningError } from "./contracts";

const references = z
  .array(
    z.strictObject({
      mediaId: z.uuid().transform((id) => id.toLowerCase()),
      version: z.number().int().min(1).max(2147483647),
      kind: z.enum(["image", "video"]),
    }),
  )
  .min(1)
  .max(10)
  .refine(
    (rows) => new Set(rows.map((row) => row.mediaId)).size === rows.length,
  );
export type MessageMedia = z.output<typeof references>[number];

export function parseMessageMedia(input: unknown) {
  if (input === undefined) return undefined;
  const parsed = references.safeParse(input);
  if (!parsed.success)
    throw new PlanningError(
      "INVALID_INPUT",
      "Choose up to ten different Studio images or videos with their current versions.",
      422,
    );
  return parsed.data;
}
