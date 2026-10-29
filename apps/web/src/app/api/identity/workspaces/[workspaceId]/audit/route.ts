import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { listAudit } from "@/modules/identity/application/workspaces";
import { parseLimit } from "@/modules/identity/domain/cursor";
export const runtime = "nodejs";
export const GET = identityRoute(async (request) => {
  const id = new URL(request.url).pathname.split("/").at(-2);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  const url = new URL(request.url);
  return listAudit(
    await requireActor(),
    id,
    url.searchParams.get("cursor") ?? undefined,
    parseLimit(url.searchParams.get("limit")),
  );
});
