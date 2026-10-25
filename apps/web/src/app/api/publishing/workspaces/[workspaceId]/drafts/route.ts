import { guardMutation, identityRoute } from "@/lib/api/route";
import { draftsHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(draftsHandler);
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  return draftsHandler(request);
});
