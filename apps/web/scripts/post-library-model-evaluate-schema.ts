import { z } from "zod";

export const postLibraryDraftSchema = z.object({
  posts: z
    .array(
      z.object({
        text: z.string().min(1).max(1200),
        sourceIds: z.array(z.string()),
      }),
    )
    .length(3),
});
