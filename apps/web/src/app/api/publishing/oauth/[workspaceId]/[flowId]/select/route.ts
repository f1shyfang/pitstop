import { guardMutation, identityRoute } from "@/lib/api/route";
import { oauthSelectHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const POST = identityRoute(withPublishingErrors(async (request) => {
  guardMutation(request);
  return oauthSelectHandler(request);
}));
