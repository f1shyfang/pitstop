import { z } from "zod";
import {
  CreativeAuthorizationError,
  CreativeNotFoundError,
  CreativeUnavailableError,
  createCreativeSchema,
  createVariantSchema,
  type CreativeIdentityPort,
} from "../domain/contracts";
import { errorResponse, readBoundedJson, successResponse } from "./http-utils";

const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(24) }).strict();

function jsonError(message: string, status: number) {
  const code = status === 400 ? "VALIDATION_ERROR" : status === 403 ? "FORBIDDEN" : "INTERNAL_ERROR";
  return errorResponse(code, message, status);
}

export function createCreativeCollectionHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof import("../application/creative-service").createCreativeService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async GET(request: Request) {
      try {
        const url = new URL(request.url);
        const parsed = listQuerySchema.safeParse(Object.fromEntries(url.searchParams));
        if (!parsed.success) return jsonError("Invalid list query.", 400);
        const creatives = await dependencies.identity.withWorkspaceRead(request, (principal, tx) =>
          dependencies.service.listCreatives(tx, principal, parsed.data.limit),
        );
        return successResponse({ creatives });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POST(request: Request) {
      try { dependencies.identity.guardMutation(request); } catch { return jsonError("Mutation request was rejected.", 403); }
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return jsonError(error instanceof Error && error.message === "Request body is too large." ? error.message : "Invalid JSON body.", 400);
      }
      const parsed = createCreativeSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid creative.", 400);
      try {
        const creative = await dependencies.identity.withWorkspaceMutation(request, "member", (principal, tx) =>
          dependencies.service.createCreative(tx, principal, parsed.data),
        );
        return successResponse({ creative }, 201);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
  };
}

export function createCreativeVariantHandler(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof import("../application/creative-service").createCreativeService>;
  logError?: (error: unknown) => void;
}) {
  return async function POST(
    request: Request,
    context: { params: Promise<{ creativeId: string }> },
  ) {
    try { dependencies.identity.guardMutation(request); } catch { return jsonError("Mutation request was rejected.", 403); }
    let body: unknown;
    try {
      body = await readBoundedJson(request);
    } catch (error) {
      return jsonError(error instanceof Error && error.message === "Request body is too large." ? error.message : "Invalid JSON body.", 400);
    }
    const parsed = createVariantSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid variant draft.", 400);
    try {
      const { creativeId } = await context.params;
      const variant = await dependencies.identity.withWorkspaceMutation(request, "member", (principal, tx) =>
        dependencies.service.createVariant(tx, principal, creativeId, parsed.data),
      );
      return successResponse({ variant }, 201);
    } catch (error) {
      return mapError(error, dependencies.logError);
    }
  };
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  if (error instanceof CreativeAuthorizationError) return errorResponse("FORBIDDEN", "Workspace access denied.", 403);
  if (error instanceof CreativeNotFoundError) return errorResponse("NOT_FOUND", "Creative not found.", 404);
  if (error instanceof CreativeUnavailableError) return errorResponse("PROVIDER_UNAVAILABLE", "Creative is not configured.", 503);
  logError?.(error);
  return errorResponse("INTERNAL_ERROR", "Creative request failed.", 500);
}
