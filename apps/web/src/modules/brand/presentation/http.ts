import { z } from "zod";
import { BrandError, isBrandError } from "../domain/errors";
import { appendBrandUserAudit, brandAuditAction } from "./audit";
import {
  type AuthorizedBrandRequest,
  type BrandComposition,
  getBrandComposition,
} from "./runtime";
import { type CommittedMutation, reportBrandMutation } from "./telemetry";

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie, Authorization",
};
const keySchema = z.string().uuid();
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export type RefreshCleanupReason = "QUEUE_EXPIRED" | "AUTHORIZATION_LOST";
export type DeferredBrandRouteFailure = {
  code: string;
  message: string;
  status: number;
  fields?: Record<string, string>;
  retryAfterSeconds?: number;
};

const brandRouteTransactionOutcome = Symbol("brand-route-transaction-outcome");
type BrandRouteTransactionOutcome<T> = {
  [brandRouteTransactionOutcome]: true;
  value?: T;
  failure?: DeferredBrandRouteFailure;
  cleanupReasons: RefreshCleanupReason[];
};

export function brandRouteTransactionOutcomeFor<T>(input: {
  value?: T;
  failure?: DeferredBrandRouteFailure;
  cleanupReasons?: RefreshCleanupReason[];
}): BrandRouteTransactionOutcome<T> {
  return {
    [brandRouteTransactionOutcome]: true,
    ...input,
    cleanupReasons: input.cleanupReasons ?? [],
  };
}

function isBrandRouteTransactionOutcome<T>(
  value: unknown,
): value is BrandRouteTransactionOutcome<T> {
  return (
    value !== null &&
    typeof value === "object" &&
    brandRouteTransactionOutcome in value
  );
}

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
  { successStatus = 200 }: { successStatus?: 200 | 202 } = {},
): Promise<Response> {
  const started = performance.now();
  const auditAction = intent === "write" ? brandAuditAction(request) : null;
  let committed: CommittedMutation | undefined;
  function finish(response: Response) {
    if (auditAction)
      reportBrandMutation(
        auditAction,
        request,
        response,
        Math.round(performance.now() - started),
        committed,
      );
    return response;
  }
  try {
    const composition = getBrandComposition();
    let retryAfterHeader: string | null = null;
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
          let pending: CommittedMutation | undefined;
          const result =
            intent === "read"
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
                    if (!auditAction)
                      throw new Error(
                        "Brand mutation has no registered audit action.",
                      );
                    const result = await action(
                      context,
                      transaction,
                      composition,
                    );
                    const outcome = isBrandRouteTransactionOutcome<T>(result)
                      ? result
                      : null;
                    for (const reason of outcome?.cleanupReasons ?? [])
                      await appendBrandUserAudit(transaction, {
                        workspaceId: context.workspaceId,
                        actorId: context.actor.userId,
                        action: "refresh.admission_cleanup",
                        metadata: { reason: reason.toLowerCase() },
                      });
                    if (outcome?.failure) {
                      pending = undefined;
                      return outcome;
                    }
                    const value = outcome ? outcome.value : result;
                    const replayed = Boolean(
                      value &&
                        typeof value === "object" &&
                        "replayed" in value &&
                        value.replayed === true,
                    );
                    if (!replayed)
                      await appendBrandUserAudit(transaction, {
                        workspaceId: context.workspaceId,
                        actorId: context.actor.userId,
                        action: auditAction,
                      });
                    pending = {
                      actorId: context.actor.userId,
                      workspaceId: context.workspaceId,
                      value,
                    };
                    return outcome ?? value;
                  },
                );
          // Only a resolved outer transaction confirms the audit and command.
          committed = pending;
          if (isBrandRouteTransactionOutcome<T>(result)) {
            if (result.failure) {
              if (result.failure.retryAfterSeconds !== undefined)
                retryAfterHeader = String(result.failure.retryAfterSeconds);
              throw composition.identity.toApiError({
                code: result.failure.code,
                message: result.failure.message,
                status: result.failure.status,
                fields: result.failure.fields,
              });
            }
            return result.value as T;
          }
          return result as T;
        } catch (error) {
          if (isBrandError(error)) {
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
    const response = await handler(request);
    if (response.status === 200 && successStatus === 202)
      return finish(
        new Response(response.body, {
          status: successStatus,
          statusText: "Accepted",
          headers: response.headers,
        }),
      );
    if (retryAfterHeader && response.status === 429) {
      const headers = new Headers(response.headers);
      headers.set("Retry-After", retryAfterHeader);
      return finish(
        new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        }),
      );
    }
    return finish(response);
  } catch (error) {
    const requestId = crypto.randomUUID();
    const brandError = isBrandError(error) ? error : undefined;
    const status = brandError?.status ?? 503;
    const code =
      brandError?.code === "validation"
        ? "VALIDATION_ERROR"
        : "PROVIDER_UNAVAILABLE";
    const message =
      brandError?.message ?? "Brand backend composition is unavailable.";
    return finish(
      Response.json(
        { error: { code, message, requestId } },
        { status, headers: PRIVATE_HEADERS },
      ),
    );
  }
}
