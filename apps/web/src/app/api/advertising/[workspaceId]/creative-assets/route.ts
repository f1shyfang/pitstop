import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { workspaceIdFrom } from "@/modules/advertising/application/http";
import { listReadyAdImages } from "@/modules/advertising/infrastructure/creative-assets";

export const runtime = "nodejs";

export const GET = identityRoute(async (request) => {
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) {
    if (!["limit", "cursor"].includes(key) || params.getAll(key).length !== 1)
      throw new IdentityError("VALIDATION_ERROR", "Invalid image page.");
  }
  const paged = params.has("limit") || params.has("cursor");
  const rawLimit = params.get("limit") ?? "25";
  if (paged && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(rawLimit))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Choose an image page size from 1 to 50.",
    );
  const rawCursor = params.get("cursor");
  const options = paged
    ? {
        limit: Number(rawLimit),
        ...(rawCursor !== null ? { cursor: rawCursor } : {}),
      }
    : undefined;
  return withWorkspaceMutation(actor, workspaceId, "member", async (tx, ctx) =>
    listReadyAdImages(tx, ctx.workspaceId, options),
  );
});
