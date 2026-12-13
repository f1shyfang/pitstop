import "server-only";
import { z } from "zod";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import {
  CustomSourceAttachmentError,
  customSourceAttachmentCommandSchema,
} from "../application/custom-source-attachment";
import {
  attachCustomSource,
  readCustomSourceAttachment,
} from "../infrastructure/custom-source-attachment";
import {
  errorResponse,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

const identifier = z.string().uuid();
type RouteContext = {
  params: Promise<{ creativeId: string; variantId: string }>;
};
function scope(request: Request, creativeId: string, variantId: string) {
  const search = new URL(request.url).searchParams;
  const workspaceIds = search.getAll("workspaceId");
  if (
    [...search.keys()].some((key) => key !== "workspaceId") ||
    workspaceIds.length !== 1 ||
    !identifier.safeParse(workspaceIds[0]).success ||
    !identifier.safeParse(creativeId).success ||
    !identifier.safeParse(variantId).success
  )
    return null;
  return {
    workspaceId: workspaceIds[0].toLowerCase(),
    creativeId: creativeId.toLowerCase(),
    variantId: variantId.toLowerCase(),
  };
}
function failure(error: unknown) {
  const identity = sharedIdentityErrorResponse(error);
  if (identity) return identity;
  if (error instanceof CustomSourceAttachmentError)
    return errorResponse(
      error.code,
      error.message,
      { NOT_FOUND: 404, CONFLICT: 409, PROVIDER_UNAVAILABLE: 503 }[error.code],
    );
  return errorResponse(
    "INTERNAL_ERROR",
    "Custom attachment could not be completed.",
    500,
  );
}
export async function postCustomSourceAttachmentHandler(
  request: Request,
  context: RouteContext,
) {
  try {
    guardMutation(request);
    const params = await context.params;
    const selected = scope(request, params.creativeId, params.variantId);
    if (!selected)
      return errorResponse(
        "VALIDATION_ERROR",
        "Invalid Custom attachment scope.",
        400,
      );
    let body: unknown;
    try {
      body = await readBoundedJson(request, 2048);
    } catch {
      return errorResponse(
        "VALIDATION_ERROR",
        "A bounded Custom attachment command is required.",
        400,
      );
    }
    const command = customSourceAttachmentCommandSchema.safeParse(body);
    if (!command.success)
      return errorResponse(
        "VALIDATION_ERROR",
        "Invalid Custom attachment command.",
        400,
      );
    const actor = await requireActor();
    const result = await withWorkspaceMutation(
      actor,
      selected.workspaceId,
      "member",
      (tx, current) =>
        attachCustomSource(
          tx,
          current,
          selected.creativeId,
          selected.variantId,
          command.data,
        ),
    );
    return successResponse(
      { customAttachment: result.customAttachment },
      result.replayed ? 200 : 201,
    );
  } catch (error) {
    return failure(error);
  }
}
export async function getCustomSourceAttachmentHandler(
  request: Request,
  context: RouteContext,
) {
  try {
    const params = await context.params;
    const selected = scope(request, params.creativeId, params.variantId);
    if (!selected)
      return errorResponse(
        "VALIDATION_ERROR",
        "Invalid Custom attachment scope.",
        400,
      );
    const actor = await requireActor();
    const result = await withWorkspaceMutation(
      actor,
      selected.workspaceId,
      "member",
      (tx, current) =>
        readCustomSourceAttachment(
          tx,
          current,
          selected.creativeId,
          selected.variantId,
        ),
    );
    return successResponse(result);
  } catch (error) {
    return failure(error);
  }
}
