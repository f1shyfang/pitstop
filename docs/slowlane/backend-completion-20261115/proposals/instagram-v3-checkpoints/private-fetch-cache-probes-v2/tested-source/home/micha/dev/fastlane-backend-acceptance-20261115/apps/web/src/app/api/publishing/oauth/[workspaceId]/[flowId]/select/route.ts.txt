import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { oauthSelectHandler } from "@/modules/publishing/presentation/handlers";

export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return oauthSelectHandler(request);
  }),
);
