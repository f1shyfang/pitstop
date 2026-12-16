import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { tiktokCreatorReviewHandler } from "@/modules/publishing/presentation/tiktok-creator-handler";
export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return tiktokCreatorReviewHandler(request);
  }),
);
