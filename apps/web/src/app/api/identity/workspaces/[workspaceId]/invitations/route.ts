import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import {
  createInvitation,
  listInvitations,
} from "@/modules/identity/application/invitations";

const body = z.object({ email: z.string().trim().email().max(254) }).strict();
function wid(request: Request) {
  const id = new URL(request.url).pathname.split("/").at(-2);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return id;
}
export const runtime = "nodejs";
export const GET = identityRoute(async (request) => ({
  items: await listInvitations(await requireActor(), wid(request)),
  nextCursor: null,
}));
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(request, body);
  return createInvitation(await requireActor(), wid(request), input.email);
});
