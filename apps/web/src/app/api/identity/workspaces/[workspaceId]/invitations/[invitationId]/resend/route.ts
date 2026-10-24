import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { resendInvitation } from "@/modules/identity/application/invitations";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, z.object({}).strict());
  const parts = new URL(request.url).pathname.split("/");
  const workspace = parts.at(-4),
    invitation = parts.at(-2);
  if (
    !workspace ||
    !invitation ||
    !z.string().uuid().safeParse(workspace).success ||
    !z.string().uuid().safeParse(invitation).success
  )
    throw new IdentityError("NOT_FOUND", "Invitation not found.");
  return resendInvitation(await requireActor(), workspace, invitation);
});
