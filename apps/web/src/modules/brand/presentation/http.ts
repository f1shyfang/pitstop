import { z } from "zod";
import { BrandError } from "../domain/errors";
import { appendBrandUserAudit, brandAuditAction } from "./audit";
import {
  type AuthorizedBrandRequest,
  type BrandComposition,
  getBrandComposition,
} from "./runtime";

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie, Authorization",
};
const keySchema = z.string().uuid();
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export async function readJson(request: Request): Promise<unknown> {
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // The size limit remains the useful request error if cancellation fails.
        }
        throw new BrandError(
          "validation",
          "JSON body exceeds the 64 KiB limit.",
          413,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BrandError("validation", "Request body must be valid JSON.", 400);
  }
}

export function idempotencyKey(request: Request): string {
  const parsed = keySchema.safeParse(request.headers.get("Idempotency-Key"));
  if (!parsed.success)
    throw new BrandError(
      "validation",
      "A UUID Idempotency-Key header is required.",
      400,
    );
  return parsed.data;
}

export async function runBrandRoute<T>(
  request: Request,
  workspaceId: string,
  intent: "read" | "write",
  action: (
    context: AuthorizedBrandRequest,
    transaction: object | undefined,
    composition: BrandComposition,
  ) => Promise<T>,
): Promise<Response> {
  try {
    const composition = getBrandComposition();
    const handler = composition.identity.identityRoute(
      async (incomingRequest) => {
        try {
          if (!z.string().uuid().safeParse(workspaceId).success) {
            throw new BrandError(
              "validation",
              "Workspace ID must be a UUID.",
              400,
            );
          }
          if (intent === "write")
            composition.identity.guardMutation(incomingRequest, {
              maxBytes: MAX_JSON_BODY_BYTES,
            });
          // Adapter calls requireActor/requireWorkspace; writes use supplied AppTx.
          return intent === "read"
            ? await composition.identity.withAuthorizedRead(
                incomingRequest,
                workspaceId,
                "member",
                (transaction, context) =>
                  action(context, transaction, composition),
              )
            : await composition.identity.withWorkspaceMutation(
                incomingRequest,
                workspaceId,
                "member",
                async (transaction, context) => {
                  const auditAction = brandAuditAction(incomingRequest);
                  if (!auditAction)
                    throw new Error(
                      "Brand mutation has no registered audit action.",
                    );
                  const result = await action(
                    context,
                    transaction,
                    composition,
                  );
                  const replayed = Boolean(
                    result &&
                      typeof result === "object" &&
                      "replayed" in result &&
                      result.replayed === true,
                  );
                  if (!replayed)
                    await appendBrandUserAudit(transaction, {
                      workspaceId: context.workspaceId,
                      actorId: context.actor.userId,
                      action: auditAction,
                    });
                  return result;
                },
              );
        } catch (error) {
          if (error instanceof BrandError) {
            const code =
              error.code === "validation"
                ? "VALIDATION_ERROR"
                : error.code === "conflict"
                  ? "CONFLICT"
                  : error.code === "not_found"
                    ? "NOT_FOUND"
                    : error.code === "forbidden"
                      ? "FORBIDDEN"
                      : "PROVIDER_UNAVAILABLE";
            throw composition.identity.toApiError({
              code,
              message: error.message,
              status: error.status,
            });
          }
          throw error;
        }
      },
    );
    return handler(request);
  } catch (error) {
    const requestId = crypto.randomUUID();
    const status = error instanceof BrandError ? error.status : 503;
    const code =
      error instanceof BrandError && error.code === "validation"
        ? "VALIDATION_ERROR"
        : "PROVIDER_UNAVAILABLE";
    const message =
      error instanceof BrandError
        ? error.message
        : "Brand backend composition is unavailable.";
    return Response.json(
      { error: { code, message, requestId } },
      { status, headers: PRIVATE_HEADERS },
    );
  }
}

