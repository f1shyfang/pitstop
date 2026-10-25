import { guardMutation, identityRoute } from "@/lib/api/route";
import { connectionDisconnectHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const DELETE = identityRoute(withPublishingErrors(async (request) => {
  guardMutation(request);
  return connectionDisconnectHandler(request);
}));
