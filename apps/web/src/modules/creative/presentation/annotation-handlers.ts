import {
  AnnotationConflictError,
  annotationSnapshotSchema,
  type createAnnotationService,
} from "../application/annotations";
import type { CreativeIdentityPort } from "../domain/contracts";
import {
  errorResponse,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

export function createAnnotationHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof createAnnotationService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async PATCH(
      request: Request,
      context: { params: Promise<{ variantId: string }> },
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
      const parsed = annotationSnapshotSchema.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Annotation snapshot is invalid.",
          400,
        );
      try {
        const { variantId } = await context.params;
        const annotation = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.append(tx, principal, variantId, parsed.data),
        );
        return successResponse({ annotation }, 200);
      } catch (error) {
        const sharedError = sharedIdentityErrorResponse(error);
        if (sharedError) return sharedError;
        if (error instanceof AnnotationConflictError)
          return errorResponse("CONFLICT", error.message, 409);
        dependencies.logError?.(error);
        return errorResponse(
          "INTERNAL_ERROR",
          "Annotation could not be saved.",
          500,
        );
      }
    },

    async GET(
      request: Request,
      context: { params: Promise<{ variantId: string; revisionId: string }> },
    ) {
      try {
        const { variantId, revisionId } = await context.params;
        const annotation = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.getExact(tx, principal, variantId, revisionId),
        );
        if (!annotation)
          return errorResponse(
            "NOT_FOUND",
            "Annotation revision not found.",
            404,
          );
        return successResponse({ annotation });
      } catch (error) {
        const sharedError = sharedIdentityErrorResponse(error);
        if (sharedError) return sharedError;
        dependencies.logError?.(error);
        return errorResponse(
          "INTERNAL_ERROR",
          "Annotation could not be loaded.",
          500,
        );
      }
    },
  };
}
