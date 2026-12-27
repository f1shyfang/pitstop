import {
  createScriptSchema,
  type createScriptService,
  ScriptConflictError,
} from "../application/scripts";
import { UnsupportedWritingLanguage } from "../application/writing-language";
import type { CreativeIdentityPort } from "../domain/contracts";
import {
  errorResponse,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

export function createScriptHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof createScriptService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async POST(
      request: Request,
      context: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          errorResponse("FORBIDDEN", "Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request, 16_000);
      } catch {
        return errorResponse(
          "VALIDATION_ERROR",
          "Request body must be valid JSON and within the size limit.",
          400,
        );
      }
      const parsed = createScriptSchema.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Script revision is invalid.",
          400,
        );
      try {
        const { creativeId } = await context.params;
        const script = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.append(tx, principal, creativeId, parsed.data),
        );
        return successResponse({ script }, 201);
      } catch (error) {
        const sharedError = sharedIdentityErrorResponse(error);
        if (sharedError) return sharedError;
        if (error instanceof UnsupportedWritingLanguage)
          return errorResponse("VALIDATION_ERROR", error.message, 400);
        if (error instanceof ScriptConflictError)
          return errorResponse("CONFLICT", error.message, 409);
        dependencies.logError?.(error);
        return errorResponse(
          "INTERNAL_ERROR",
          "Script could not be saved.",
          500,
        );
      }
    },
    async GET(
      request: Request,
      context: { params: Promise<{ creativeId: string; scriptId: string }> },
    ) {
      try {
        const { creativeId, scriptId } = await context.params;
        const script = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.getExact(tx, principal, creativeId, scriptId),
        );
        if (!script)
          return errorResponse("NOT_FOUND", "Script revision not found.", 404);
        return successResponse({ script });
      } catch (error) {
        const sharedError = sharedIdentityErrorResponse(error);
        if (sharedError) return sharedError;
        dependencies.logError?.(error);
        return errorResponse(
          "INTERNAL_ERROR",
          "Script could not be loaded.",
          500,
        );
      }
    },
  };
}
