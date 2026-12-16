import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { instagramOriginalEvidence } from "@/modules/publishing/infrastructure/instagram-evidence-read";
export const GET = identityRoute(async (request) => {
  const match = new URL(request.url).pathname.match(
      /^\/api\/publishing\/workspaces\/([^/]+)\/placements\/([^/]+)\/instagram-evidence$/u,
    ),
    params = z.tuple([z.uuid(), z.uuid()]).safeParse(match?.slice(1));
  if (!params.success)
    throw new IdentityError("NOT_FOUND", "Placement not found.");
  const query = z
    .strictObject({ cursor: z.string().min(1).max(2048).optional() })
    .safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Choose a valid original evidence page.",
    );
  return instagramOriginalEvidence(...params.data, query.data.cursor);
});
