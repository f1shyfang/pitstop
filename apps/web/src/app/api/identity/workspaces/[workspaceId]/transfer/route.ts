import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { transferOwnership } from "@/modules/identity/application/workspaces";

const body = z
  .object({
    targetUserId: z.string().uuid(),
    version: z.number().int().positive(),
  })
  .strict();
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const { targetUserId, version } = await readJson(request, body);
  const id = new URL(request.url).pathname.split("/").at(-2);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return transferOwnership(await requireActor(), id, targetUserId, version);
});
