import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { publicationDelivery } from "@/modules/publishing/infrastructure/pilot-publication-recovery";
export const GET = identityRoute(async (request) => {
  const match = new URL(request.url).pathname.match(
    /\/workspaces\/([^/]+)\/placements\/([^/]+)\/delivery$/u,
  );
  const parsed = z
    .tuple([z.uuid(), z.uuid()])
    .safeParse([match?.[1], match?.[2]]);
  if (!parsed.success)
    throw new IdentityError("NOT_FOUND", "Publication not found.");
  const [workspaceId, placementId] = parsed.data;
  return publicationDelivery(workspaceId, placementId);
});
