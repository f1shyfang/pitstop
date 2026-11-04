import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { placementRescheduleReviewHandler } from "@/modules/publishing/presentation/scheduling-handlers";

export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return placementRescheduleReviewHandler(request);
  }),
);
