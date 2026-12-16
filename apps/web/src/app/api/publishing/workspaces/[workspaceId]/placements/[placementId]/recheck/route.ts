import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { recheckPublication } from "@/modules/publishing/infrastructure/pilot-publication-recovery";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const match = new URL(request.url).pathname.match(
    /\/workspaces\/([^/]+)\/placements\/([^/]+)\/recheck$/u,
  );
  const parsed = z
    .tuple([z.uuid(), z.uuid()])
    .safeParse([match?.[1], match?.[2]]);
  if (!parsed.success)
    throw new IdentityError("NOT_FOUND", "Publication not found.");
  const [workspaceId, placementId] = parsed.data;
  return recheckPublication(
    workspaceId,
    placementId,
    await readJson(
      request,
      z.strictObject({
        operationId: z.uuid(),
        expectedVersion: z.string().regex(/^[1-9][0-9]{0,15}$/u),
        requestKey: z.uuid(),
      }),
    ),
  );
});
