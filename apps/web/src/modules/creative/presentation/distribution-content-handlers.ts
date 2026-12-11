import "server-only";
import { z } from "zod";
import { notFound } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { PublishingError } from "@/modules/publishing/domain/errors";
import { distributionRevisionInputSchema } from "../application/distribution-content-revisions";
import {
  createDistributionContentRevision,
  loadDistributionContentRevision,
  projectDistributionContentRevision,
} from "../infrastructure/postgres-distribution-content-repository";
import { createPublishingMediaPort } from "../infrastructure/publishing-media";

function scope(request: Request) {
  const parts = new URL(request.url).pathname.match(
    /^\/api\/workspaces\/([^/]+)\/creative\/distribution-revisions(?:\/([^/]+))?$/,
  );
  const ws = z.uuid().safeParse(parts?.[1]);
  if (!ws.success) throw notFound();
  return { workspaceId: ws.data.toLowerCase(), revisionId: parts?.[2] };
}
export async function createDistributionRevisionHandler(request: Request) {
  const { workspaceId } = scope(request),
    input = await readJson(request, distributionRevisionInputSchema),
    actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    createDistributionContentRevision(tx, context, input, {
      async loadReadyVersion(...args) {
        const port = createPublishingMediaPort();
        if (!port)
          throw new PublishingError(
            "PROVIDER_UNAVAILABLE",
            "Private generated media storage is unavailable.",
          );
        return port.loadReadyVersion(...args);
      },
    }),
  );
}
export async function getDistributionRevisionHandler(request: Request) {
  const { workspaceId, revisionId } = scope(request),
    id = z.uuid().safeParse(revisionId);
  if (!id.success) throw notFound();
  if (new URL(request.url).search)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Distribution revision query is invalid.",
    );
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", async (tx) => {
    const row = await loadDistributionContentRevision(tx, workspaceId, id.data);
    if (!row) throw notFound();
    return projectDistributionContentRevision(row);
  });
}
