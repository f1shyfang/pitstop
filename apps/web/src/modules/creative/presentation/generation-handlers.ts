import { z } from "zod";
import {
  type createGenerationService,
  GenerationConflictError,
  GenerationUnavailableError,
  GenerationValidationError,
  generationRequestSchema,
} from "../application/generation-jobs";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { generationCatalog } from "../domain/generation-catalog";
import { slideshowDraftCapability } from "../domain/slideshow-draft";
import {
  errorResponse,
  MEDIA_SELECTION_MAX_BYTES,
  readBoundedJson,
  sharedBillingErrorResponse,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

const approveSchema = z
  .object({ quoteId: z.string().uuid(), approved: z.literal(true) })
  .strict();

export function createGenerationHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof createGenerationService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async GETCapabilities(request: Request) {
      try {
        const capabilities = await dependencies.identity.withWorkspaceRead(
          request,
          async () => {
            const discovered = await dependencies.service.listCapabilities?.();
            const rows = discovered?.length
              ? discovered
              : generationCatalog.map(({ formatKey, modeKey }) => ({
                  formatKey,
                  modeKey,
                  available: false,
                  reason: "No generation capability is currently configured.",
                  models: [],
                  options: [],
                }));
            return rows.map((row) => {
              const draftInput = slideshowDraftCapability(
                row.formatKey,
                row.modeKey,
              );
              return { ...row, ...(draftInput ? { draftInput } : {}) };
            });
          },
        );
        return successResponse({ capabilities });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async GETBrandReference(request: Request) {
      try {
        const run = async (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => {
          if (!dependencies.identity.withWorkspaceSnapshot)
            throw new GenerationUnavailableError(
              "Consistent Brand input review transactions are unavailable.",
            );
          const query = new URL(request.url).searchParams;
          const model = z
            .string()
            .trim()
            .min(1)
            .max(120)
            .safeParse(query.get("model"));
          if (
            !model.success ||
            [...query.keys()].some((key) => key !== "model") ||
            query.getAll("model").length !== 1
          )
            throw new GenerationValidationError(
              "Choose one configured model for Brand input review.",
            );
          return dependencies.service.reviewBrandInput({
            tx,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
            model: model.data,
          });
        };
        const data = dependencies.identity.withWorkspaceSnapshot
          ? await dependencies.identity.withWorkspaceSnapshot(request, run)
          : await dependencies.identity.withWorkspaceRead(request, run);
        return successResponse(data);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POSTQuote(request: Request) {
      try {
        dependencies.identity.guardMutation(request, {
          maxBytes: MEDIA_SELECTION_MAX_BYTES,
        });
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          errorResponse("FORBIDDEN", "Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request, MEDIA_SELECTION_MAX_BYTES);
      } catch {
        return errorResponse(
          "VALIDATION_ERROR",
          "Request body must be valid JSON and within the size limit.",
          400,
        );
      }
      const parsed = generationRequestSchema.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Generation request is invalid.",
          400,
        );
      try {
        const idempotencyKey =
          request.headers.get("Idempotency-Key") ?? undefined;
        if (
          parsed.data.brandRef &&
          (!idempotencyKey ||
            idempotencyKey.trim().length < 8 ||
            idempotencyKey.length > 200)
        )
          return errorResponse(
            "VALIDATION_ERROR",
            "A valid Idempotency-Key is required for a Brand snapshot.",
            400,
          );
        if (
          parsed.data.brandRef &&
          !dependencies.identity.withWorkspaceSnapshot
        )
          throw new GenerationUnavailableError(
            "Consistent Brand preparation transactions are unavailable.",
          );
        const prepare = async (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) =>
          dependencies.service.prepareQuote({
            tx,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
            request: parsed.data,
            idempotencyKey,
          });
        const prepared = parsed.data.brandRef
          ? await dependencies.identity.withWorkspaceSnapshot!(request, prepare)
          : await dependencies.identity.withWorkspaceRead(
              request,
              (principal, tx) =>
                dependencies.service.prepareQuote({
                  tx,
                  workspaceId: principal.workspaceId,
                  actorId: principal.actorId,
                  request: parsed.data,
                }),
            );
        if ("preparationError" in prepared)
          throw new GenerationConflictError(
            "Brand quote preparation expired; create a new preparation key.",
          );
        let issued: Awaited<ReturnType<typeof dependencies.service.issueQuote>>;
        try {
          const issueInWorkspace = (
            principal: CreativePrincipal,
            tx: CreativeTransaction,
          ) => {
            if (
              principal.workspaceId !== prepared.workspaceId ||
              principal.actorId !== prepared.actorId
            )
              throw new GenerationConflictError(
                "Workspace authorization changed while preparing the quote.",
              );
            return dependencies.service.issueQuote(prepared, tx);
          };
          issued = parsed.data.brandRef
            ? await dependencies.identity.withWorkspaceSnapshot!(
                request,
                issueInWorkspace,
              )
            : await dependencies.identity.withWorkspaceRead(
                request,
                issueInWorkspace,
              );
        } catch (error) {
          const definitiveFailure = Boolean(
            error &&
              typeof error === "object" &&
              "definitive" in error &&
              (error as { definitive?: unknown }).definitive === true,
          );
          if (
            definitiveFailure &&
            "preparationId" in prepared &&
            typeof prepared.preparationId === "string"
          ) {
            await dependencies.identity.withWorkspaceSnapshot!(
              request,
              (principal, tx) =>
                dependencies.service.failBrandPreparation(tx, {
                  workspaceId: principal.workspaceId,
                  actorId: principal.actorId,
                  preparationId: prepared.preparationId,
                  errorCode: "billing_quote_failed",
                }),
            );
          }
          throw error;
        }
        const persist = async (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => {
          if (
            principal.workspaceId !== prepared.workspaceId ||
            principal.actorId !== prepared.actorId
          )
            throw new GenerationConflictError(
              "Workspace authorization changed while preparing the quote.",
            );
          return dependencies.service.persistQuote(tx, issued);
        };
        const data = parsed.data.brandRef
          ? await dependencies.identity.withWorkspaceSnapshot!(request, persist)
          : await dependencies.identity.withWorkspaceMutation(
              request,
              "member",
              persist,
            );
        if ("preparationError" in data)
          throw new GenerationConflictError(
            "Brand assets or promotion changed before quote finalization; create a new quote.",
          );
        return successResponse(data, 201);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POSTJob(request: Request) {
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
        body = await readBoundedJson(request);
      } catch {
        return errorResponse(
          "VALIDATION_ERROR",
          "Request body must be valid JSON and within the size limit.",
          400,
        );
      }
      const parsed = approveSchema.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Explicit quote approval is required.",
          400,
        );
      const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
      if (idempotencyKey.length < 8 || idempotencyKey.length > 200)
        return errorResponse(
          "VALIDATION_ERROR",
          "A valid Idempotency-Key is required.",
          400,
        );
      try {
        const data = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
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
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async GETJob(
      request: Request,
      context: { params: Promise<{ jobId: string }> },
    ) {
      try {
        const { jobId } = await context.params;
        const job = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.getJob({
              tx,
              workspaceId: principal.workspaceId,
              actorId: principal.actorId,
              jobId,
            }),
        );
        if (!job)
          return errorResponse("NOT_FOUND", "Creative job not found.", 404);
        const outputs = await dependencies.service.issueJobOutputs(job);
        return successResponse({
          job: {
            id: job.id,
            operation: job.operation,
            executionState: job.executionState,
            settlementState: job.settlementState,
            outputs,
          },
        });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POSTCancelJob(
      request: Request,
      context: { params: Promise<{ jobId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          errorResponse("FORBIDDEN", "Mutation request was rejected.", 403)
        );
      }
      try {
        const { jobId } = await context.params;
        const result = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.cancelQueuedJob({
              tx,
              workspaceId: principal.workspaceId,
              actorId: principal.actorId,
              jobId,
            }),
        );
        return successResponse({ job: result });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POSTRetryJob(
      request: Request,
      context: { params: Promise<{ jobId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request, {
          maxBytes: MEDIA_SELECTION_MAX_BYTES,
        });
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          errorResponse("FORBIDDEN", "Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request, MEDIA_SELECTION_MAX_BYTES);
      } catch {
        return errorResponse(
          "VALIDATION_ERROR",
          "Request body must be valid JSON and within the size limit.",
          400,
        );
      }
      const parsed = generationRequestSchema.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Retry request is invalid.",
          400,
        );
      try {
        const { jobId } = await context.params;
        if (
          parsed.data.brandRef &&
          !dependencies.identity.withWorkspaceSnapshot
        )
          throw new GenerationUnavailableError(
            "Consistent Brand preparation transactions are unavailable.",
          );
        const prepare = async (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => {
          const previous = await dependencies.service.getJob({
            tx,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
            jobId,
          });
          if (!previous) return null;
          if (
            !(
              ["failed_definitive", "cancelled_confirmed"].includes(
                previous.executionState,
              ) && ["released", "none"].includes(previous.settlementState)
            )
          ) {
            throw new GenerationConflictError(
              "This job must reach a definitive failure and release before it can be retried.",
            );
          }
          const quote = await dependencies.service.prepareQuote({
            tx,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
            request: parsed.data,
            idempotencyKey: request.headers.get("Idempotency-Key") ?? undefined,
          });
          return quote;
        };
        const prepared = parsed.data.brandRef
          ? await dependencies.identity.withWorkspaceSnapshot!(request, prepare)
          : await dependencies.identity.withWorkspaceRead(request, prepare);
        if (!prepared)
          return errorResponse("NOT_FOUND", "Creative job not found.", 404);
        if ("preparationError" in prepared)
          throw new GenerationConflictError(
            "Brand quote preparation expired; create a new preparation key.",
          );
        let issued: Awaited<ReturnType<typeof dependencies.service.issueQuote>>;
        try {
          const issueInWorkspace = (
            principal: CreativePrincipal,
            tx: CreativeTransaction,
          ) => {
            if (
              principal.workspaceId !== prepared.workspaceId ||
              principal.actorId !== prepared.actorId
            )
              throw new GenerationConflictError(
                "Workspace authorization changed while preparing the retry quote.",
              );
            return dependencies.service.issueQuote(prepared, tx);
          };
          issued = parsed.data.brandRef
            ? await dependencies.identity.withWorkspaceSnapshot!(
                request,
                issueInWorkspace,
              )
            : await dependencies.identity.withWorkspaceRead(
                request,
                issueInWorkspace,
              );
        } catch (error) {
          const definitiveFailure = Boolean(
            error &&
              typeof error === "object" &&
              "definitive" in error &&
              (error as { definitive?: unknown }).definitive === true,
          );
          if (
            definitiveFailure &&
            "preparationId" in prepared &&
            typeof prepared.preparationId === "string"
          ) {
            await dependencies.identity.withWorkspaceSnapshot!(
              request,
              (principal, tx) =>
                dependencies.service.failBrandPreparation(tx, {
                  workspaceId: principal.workspaceId,
                  actorId: principal.actorId,
                  preparationId: prepared.preparationId,
                  errorCode: "billing_quote_failed",
                }),
            );
          }
          throw error;
        }
        const persist = async (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => {
          if (
            principal.workspaceId !== prepared.workspaceId ||
            principal.actorId !== prepared.actorId
          )
            throw new GenerationConflictError(
              "Workspace authorization changed while preparing the quote.",
            );
          return dependencies.service.persistQuote(tx, issued);
        };
        const quote = parsed.data.brandRef
          ? await dependencies.identity.withWorkspaceSnapshot!(request, persist)
          : await dependencies.identity.withWorkspaceMutation(
              request,
              "member",
              persist,
            );
        if ("preparationError" in quote)
          throw new GenerationConflictError(
            "Brand assets or promotion changed before quote finalization; create a new quote.",
          );
        return successResponse({ ...quote, retryOfJobId: jobId }, 201);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
  };
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  const sharedError = sharedIdentityErrorResponse(error);
  if (sharedError) return sharedError;
  const billingError = sharedBillingErrorResponse(error);
  if (billingError) return billingError;
  if (error instanceof GenerationValidationError)
    return errorResponse("VALIDATION_ERROR", error.message, 400);
  if (error instanceof GenerationConflictError)
    return errorResponse("CONFLICT", error.message, 409);
  if (error instanceof GenerationUnavailableError)
    return errorResponse("PROVIDER_UNAVAILABLE", error.message, 503);
  logError?.(error);
  return errorResponse(
    "INTERNAL_ERROR",
    "Creative generation could not be processed.",
    500,
  );
}
