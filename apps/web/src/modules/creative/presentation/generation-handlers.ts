import { z } from "zod";
import type { CreativeIdentityPort } from "../domain/contracts";
import { GenerationConflictError, GenerationUnavailableError, type GenerationRequest } from "../application/generation-jobs";
import { generationRequestSchema } from "../application/generation-jobs";

const approveSchema = z.object({ quoteId: z.string().uuid(), approved: z.literal(true) }).strict();

export function createGenerationHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: {
    quote(input: { workspaceId: string; actorId: string; request: GenerationRequest }): Promise<unknown>;
    approve(input: { workspaceId: string; actorId: string; quoteId: string; approved: boolean; idempotencyKey: string }): Promise<unknown>;
  };
  logError?: (error: unknown) => void;
}) {
  return {
    async POSTQuote(request: Request) {
      let body: unknown;
      try { body = await readJson(request); } catch { return failure("VALIDATION_ERROR", "Request body must be valid JSON.", 400); }
      const parsed = generationRequestSchema.safeParse(body);
      if (!parsed.success) return failure("VALIDATION_ERROR", "Generation request is invalid.", 400);
      try {
        const principal = await dependencies.identity.resolve(request, "generate");
        const data = await dependencies.service.quote({ workspaceId: principal.workspaceId, actorId: principal.actorId, request: parsed.data });
        return Response.json({ data }, { status: 201, headers: { "Cache-Control": "no-store" } });
      } catch (error) { return mapError(error, dependencies.logError); }
    },
    async POSTJob(request: Request) {
      let body: unknown;
      try { body = await readJson(request); } catch { return failure("VALIDATION_ERROR", "Request body must be valid JSON.", 400); }
      const parsed = approveSchema.safeParse(body);
      if (!parsed.success) return failure("VALIDATION_ERROR", "Explicit quote approval is required.", 400);
      const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
      if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return failure("VALIDATION_ERROR", "A valid Idempotency-Key is required.", 400);
      try {
        const principal = await dependencies.identity.resolve(request, "generate");
        const data = await dependencies.service.approve({
          workspaceId: principal.workspaceId,
          actorId: principal.actorId,
          quoteId: parsed.data.quoteId,
          approved: parsed.data.approved,
          idempotencyKey,
        });
        return Response.json({ data }, { status: 202, headers: { "Cache-Control": "no-store" } });
      } catch (error) { return mapError(error, dependencies.logError); }
    },
  };
}

async function readJson(request: Request): Promise<unknown> {
  const size = Number(request.headers.get("content-length") ?? 0);
  if (size > 64_000) throw new Error("body too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 64_000) throw new Error("body too large");
  return JSON.parse(text);
}

function failure(code: string, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  if (error instanceof GenerationConflictError) return failure("CONFLICT", error.message, 409);
  if (error instanceof GenerationUnavailableError) return failure("PROVIDER_UNAVAILABLE", error.message, 503);
  logError?.(error);
  return failure("INTERNAL_ERROR", "Creative generation could not be processed.", 500);
}
