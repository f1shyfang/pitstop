import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { leaveWorkspace } from "@/modules/identity/application/workspaces";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.object({}).strict());
  const id = new URL(request.url).pathname.split("/").at(-2);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return leaveWorkspace(await requireActor(), id);
});
