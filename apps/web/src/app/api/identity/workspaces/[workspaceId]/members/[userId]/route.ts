import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { removeMember } from "@/modules/identity/application/workspaces";
export const runtime = "nodejs";
export const DELETE = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.object({}).strict());
  const p = new URL(request.url).pathname.split("/");
  const w = p.at(-3),
    u = p.at(-1);
  if (
    !w ||
    !u ||
    !z.string().uuid().safeParse(w).success ||
    !z.string().uuid().safeParse(u).success
  )
    throw new IdentityError("NOT_FOUND", "Member not found.");
  return removeMember(await requireActor(), w, u);
});
