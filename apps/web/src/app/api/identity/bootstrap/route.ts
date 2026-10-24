import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { bootstrap } from "@/modules/identity/application/core";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.object({}).strict());
  return bootstrap();
});
