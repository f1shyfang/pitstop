import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import { requestTikTokCreatorReview } from "../infrastructure/tiktok-creator-reviews";
export async function tiktokCreatorReviewHandler(request: Request) {
  const match = new URL(request.url).pathname.match(
      /^\/api\/publishing\/workspaces\/([^/]+)\/accounts\/([^/]+)\/tiktok-creator-review$/u,
    ),
    path = z
      .tuple([z.uuid(), z.uuid()])
      .safeParse(match ? [match[1], match[2]] : null);
  if (!path.success)
    throw new IdentityError("NOT_FOUND", "Publishing account not found.");
  const input = await readJson(
    request,
    z.strictObject({
      requestKey: z.uuid(),
      expectedAccountRevision: z.string().regex(/^[1-9][0-9]{0,15}$/u),
    }),
  );
  return requestTikTokCreatorReview(path.data[0], path.data[1], input, {
    signal: request.signal,
  });
}
