import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { draftEditHandler } from "@/modules/publishing/presentation/handlers";

export const PATCH = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return draftEditHandler(request);
  }),
);
