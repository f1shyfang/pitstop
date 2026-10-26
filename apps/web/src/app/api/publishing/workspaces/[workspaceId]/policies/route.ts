import { guardMutation, identityRoute } from "@/lib/api/route";
import { policiesHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const GET = identityRoute(withPublishingErrors(policiesHandler));
export const PUT = identityRoute(withPublishingErrors(async (request) => {
  guardMutation(request);
  return policiesHandler(request);
}));
