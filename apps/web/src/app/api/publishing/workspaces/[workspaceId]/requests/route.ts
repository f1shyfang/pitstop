import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { platformRequestHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(withPublishingErrors(platformRequestHandler));

export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return platformRequestHandler(request);
  }),
);
