import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { connectionDisconnectHandler } from "@/modules/publishing/presentation/handlers";

export const DELETE = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return connectionDisconnectHandler(request);
  }),
);
