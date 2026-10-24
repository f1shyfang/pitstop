import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { listMembers } from "@/modules/identity/application/workspaces";

function wid(request: Request) {
  const w = new URL(request.url).pathname.split("/").at(-2);
  if (!w || !z.string().uuid().safeParse(w).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return w;
}
export const runtime = "nodejs";
export const GET = identityRoute(async (request) =>
  listMembers(await requireActor(), wid(request)),
);
