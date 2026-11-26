import "server-only";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { pathId, workspaceIdFrom } from "../application/http";
import { localAdvertisingCancellationSchema } from "../application/stopping";
import { cancelLocalAdvertisingInTransaction } from "../infrastructure/stopping-repository";

export const postLocalAdvertisingCancellation = identityRoute(
  async (request) => {
    guardMutation(request);
    const command = await readJson(request, localAdvertisingCancellationSchema);
    const actor = await requireActor(),
      workspaceId = workspaceIdFrom(request),
      campaignId = pathId(request, "campaigns");
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx, current) =>
      cancelLocalAdvertisingInTransaction(tx, current, campaignId, command),
    );
  },
);
