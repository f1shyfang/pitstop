import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { policiesHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(withPublishingErrors(policiesHandler));
export const PUT = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return policiesHandler(request);
  }),
);
