import { z } from "zod";
import type { CreativeIdentityPort } from "../domain/contracts";
import { createGenerationService, GenerationConflictError, GenerationUnavailableError, GenerationValidationError } from "../application/generation-jobs";
import { generationRequestSchema } from "../application/generation-jobs";
import { errorResponse, readBoundedJson, sharedIdentityErrorResponse, successResponse } from "./http-utils";

const approveSchema = z.object({ quoteId: z.string().uuid(), approved: z.literal(true) }).strict();

export function createGenerationHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof createGenerationService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async POSTQuote(request: Request) {
      try { dependencies.identity.guardMutation(request); } catch (error) { return sharedIdentityErrorResponse(error) ?? errorResponse("FORBIDDEN", "Mutation request was rejected.", 403); }
      let body: unknown;
      try { body = await readBoundedJson(request); } catch { return errorResponse("VALIDATION_ERROR", "Request body must be valid JSON and within the size limit.", 400); }
      const parsed = generationRequestSchema.safeParse(body);
      if (!parsed.success) return errorResponse("VALIDATION_ERROR", "Generation request is invalid.", 400);
      try {
        const prepared = await dependencies.identity.withWorkspaceRead(request, (principal, tx) =>
          dependencies.service.prepareQuote({ tx, workspaceId: principal.workspaceId, actorId: principal.actorId, request: parsed.data }),
        );
        const issued = await dependencies.service.issueQuote(prepared);
        const data = await dependencies.identity.withWorkspaceMutation(request, "member", (_principal, tx) =>
          dependencies.service.persistQuote(tx, issued),
        );
        return successResponse(data, 201);
      } catch (error) { return mapError(error, dependencies.logError); }
    },
    async POSTJob(request: Request) {
      try { dependencies.identity.guardMutation(request); } catch (error) { return sharedIdentityErrorResponse(error) ?? errorResponse("FORBIDDEN", "Mutation request was rejected.", 403); }
      let body: unknown;
      try { body = await readBoundedJson(request); } catch { return errorResponse("VALIDATION_ERROR", "Request body must be valid JSON and within the size limit.", 400); }
      const parsed = approveSchema.safeParse(body);
      if (!parsed.success) return errorResponse("VALIDATION_ERROR", "Explicit quote approval is required.", 400);
      const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
      if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("VALIDATION_ERROR", "A valid Idempotency-Key is required.", 400);
      try {
        const data = await dependencies.identity.withWorkspaceMutation(request, "member", (principal, tx) =>
          dependencies.service.approve({
            tx,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
            quoteId: parsed.data.quoteId,
            approved: parsed.data.approved,
            idempotencyKey,
          }),
        );
        return successResponse(data, 202);
      } catch (error) { return mapError(error, dependencies.logError); }
    },
    async GETJob(request: Request, context: { params: Promise<{ jobId: string }> }) {
      try {
        const { jobId } = await context.params;
        const result = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) => {
          const job = await dependencies.service.getJob({ tx, workspaceId: principal.workspaceId, actorId: principal.actorId, jobId });
          if (!job) return null;
          return {
            id: job.id,
            operation: job.operation,
            executionState: job.executionState,
            settlementState: job.settlementState,
          };
        });
        if (!result) return errorResponse("NOT_FOUND", "Creative job not found.", 404);
        return successResponse({ job: result });
      } catch (error) { return mapError(error, dependencies.logError); }
    },
    async POSTCancelJob(request: Request, context: { params: Promise<{ jobId: string }> }) {
      try { dependencies.identity.guardMutation(request); } catch (error) { return sharedIdentityErrorResponse(error) ?? errorResponse("FORBIDDEN", "Mutation request was rejected.", 403); }
      try {
        const { jobId } = await context.params;
        const result = await dependencies.identity.withWorkspaceMutation(request, "member", (principal, tx) =>
          dependencies.service.cancelQueuedJob({ tx, workspaceId: principal.workspaceId, actorId: principal.actorId, jobId }),
        );
        return successResponse({ job: result });
      } catch (error) { return mapError(error, dependencies.logError); }
    },
  };
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  const sharedError = sharedIdentityErrorResponse(error);
  if (sharedError) return sharedError;
  if (error instanceof GenerationValidationError) return errorResponse("VALIDATION_ERROR", error.message, 400);
  if (error instanceof GenerationConflictError) return errorResponse("CONFLICT", error.message, 409);
  if (error instanceof GenerationUnavailableError) return errorResponse("PROVIDER_UNAVAILABLE", error.message, 503);
  logError?.(error);
  return errorResponse("INTERNAL_ERROR", "Creative generation could not be processed.", 500);
}
