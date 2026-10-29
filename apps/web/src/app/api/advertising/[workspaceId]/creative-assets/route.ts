import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { workspaceIdFrom } from "@/modules/advertising/application/http";
import { listReadyAdImages } from "@/modules/advertising/infrastructure/creative-assets";

export const runtime = "nodejs";

export const GET = identityRoute(async (request) => {
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  return withWorkspaceMutation(actor, workspaceId, "member", async (tx, ctx) =>
    listReadyAdImages(tx, ctx.workspaceId),
  );
});
