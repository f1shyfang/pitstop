import { guardMutation, identityRoute } from "@/lib/api/route";
import { platformRequestHandler } from "@/modules/publishing/presentation/handlers";

export const POST = identityRoute(async (request) => {
  guardMutation(request);
  return platformRequestHandler(request);
});
