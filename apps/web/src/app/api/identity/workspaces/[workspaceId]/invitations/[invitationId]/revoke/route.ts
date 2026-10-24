import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { revokeInvitation } from "@/modules/identity/application/invitations";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.object({}).strict());
  const parts = new URL(request.url).pathname.split("/");
  const wid = parts.at(-4),
    iid = parts.at(-2);
  if (
    !wid ||
    !iid ||
    !z.string().uuid().safeParse(wid).success ||
    !z.string().uuid().safeParse(iid).success
  )
    throw new IdentityError("NOT_FOUND", "Invitation not found.");
  return revokeInvitation(await requireActor(), wid, iid);
});
