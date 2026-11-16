import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { placementEditorContext } from "../infrastructure/placement-editor-read";
import { publicationEvidence } from "../infrastructure/publication-evidence-read";

function scope(request: Request, suffix: string) {
  const match = new URL(request.url).pathname.match(
    new RegExp(
      `^/api/publishing/workspaces/([^/]+)/placements/([^/]+)/${suffix}$`,
    ),
  );
  const parsed = z
    .tuple([z.uuid(), z.uuid()])
    .safeParse([match?.[1], match?.[2]]);
  if (!parsed.success)
    throw new IdentityError("NOT_FOUND", "Placement not found.");
  return parsed.data;
}
export async function placementEditorHandler(request: Request) {
  const [workspaceId, placementId] = scope(request, "editor");
  if (new URL(request.url).search)
    throw new IdentityError("VALIDATION_ERROR", "Editor query is invalid.");
  return placementEditorContext(workspaceId, placementId);
}
export async function publicationEvidenceHandler(request: Request) {
  const [workspaceId, placementId] = scope(request, "delivery/evidence");
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].length !== new Set(params.keys()).size)
    throw new IdentityError("VALIDATION_ERROR", "Evidence query is invalid.");
  const parsed = z
    .strictObject({ cursor: z.string().min(1).max(2048).optional() })
    .safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success)
    throw new IdentityError("VALIDATION_ERROR", "Evidence query is invalid.");
  return publicationEvidence(workspaceId, placementId, parsed.data.cursor);
}
