import { guardMutation, identityRoute } from "@/lib/api/route";
import { draftsHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const GET = identityRoute(withPublishingErrors(draftsHandler));
export const POST = identityRoute(withPublishingErrors(async (request) => {
  guardMutation(request);
  return draftsHandler(request);
}));
