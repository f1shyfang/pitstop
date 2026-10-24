import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { listMembers } from "@/modules/identity/application/workspaces";
import { parseLimit } from "@/modules/identity/domain/cursor";

function wid(request: Request) {
  const w = new URL(request.url).pathname.split("/").at(-2);
  if (!w || !z.string().uuid().safeParse(w).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return w;
}
export const runtime = "nodejs";
export const GET = identityRoute(async (request) => {
  const url = new URL(request.url);
  return listMembers(
    await requireActor(),
    wid(request),
    url.searchParams.get("cursor") ?? undefined,
    parseLimit(url.searchParams.get("limit")),
  );
});
