import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BillingError, type WorkspaceContext } from "../domain/contracts";

export interface BillingHttpBindings {
  requireActor(request: Request): Promise<{ userId: string }>;
  resolveWorkspace(
    request: Request,
    workspaceId: string,
    role?: "member" | "owner",
  ): Promise<WorkspaceContext>;
  guardMutation(request: Request): void | Promise<void>;
  summary(context: WorkspaceContext): Promise<unknown>;
  catalog(context: WorkspaceContext): Promise<unknown>;
  usage(context: WorkspaceContext): Promise<unknown>;
  ledger(
    context: WorkspaceContext,
    cursor: string | null,
    limit: number,
  ): Promise<unknown>;
  quotes(context: WorkspaceContext, input: unknown): Promise<unknown>;
  reservations(
    context: WorkspaceContext,
    input: unknown,
    idempotencyKey: string,
  ): Promise<unknown>;
  checkout(
    context: WorkspaceContext,
    input: unknown,
    idempotencyKey: string,
  ): Promise<unknown>;
  feedback(context: WorkspaceContext, input: unknown): Promise<unknown>;
  referralSummary(actorId: string): Promise<unknown>;
}
let bindings: BillingHttpBindings | null = null;
export function configureBillingHttp(next: BillingHttpBindings) {
  bindings = next;
}

export async function readBilling(
  request: Request,
  workspaceId: string,
  kind: "summary" | "catalog" | "usage" | "ledger",
) {
  const requestId = randomUUID();
  try {
    const runtime = bindings;
    if (!runtime)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing identity and service bindings are unavailable",
        true,
      );
    const context = await runtime.resolveWorkspace(
      request,
      workspaceId,
      "member",
    );
    const url = new URL(request.url);
    let data: unknown;
    if (kind === "summary") data = await runtime.summary(context);
    else if (kind === "catalog") data = await runtime.catalog(context);
    else if (kind === "usage") data = await runtime.usage(context);
    else {
      const limit = Math.max(
        1,
        Math.min(100, Number(url.searchParams.get("limit") ?? "50") || 50),
      );
      const cursor = url.searchParams.get("cursor");
      if (cursor && cursor.length > 512)
        throw new BillingError("INVALID_INPUT", "Cursor is invalid");
      data = await runtime.ledger(context, cursor, limit);
    }
    return success(data, requestId);
  } catch (error) {
    return failure(error, requestId);
  }
}

export async function readReferralSummary(request: Request) {
  const requestId = randomUUID();
  try {
    const runtime = bindings;
    if (!runtime)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Referral identity and billing bindings are unavailable",
        true,
      );
    const actor = await runtime.requireActor(request);
    const data = await runtime.referralSummary(actor.userId);
    return success(data, requestId);
  } catch (error) {
    return failure(error, requestId);
  }
}

const quoteSchema = z
  .object({
    action: z.string().min(1).max(64),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();
const reserveSchema = z
  .object({
    quoteId: z.string().uuid(),
    action: z.string().min(1).max(64),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();
const checkoutSchema = z
  .object({
    catalogKey: z.string().min(1).max(80),
    interval: z.enum(["month", "year"]),
  })
  .strict();
const feedbackSchema = z
  .object({
    category: z.enum([
      "too_expensive",
      "not_ready",
      "missing_feature",
      "other",
    ]),
    message: z.string().max(2000).optional(),
  })
  .strict();

export async function mutateBilling(
  request: Request,
  workspaceId: string,
  kind: "quote" | "reservation" | "checkout" | "feedback",
) {
  const requestId = randomUUID();
  try {
    const runtime = bindings;
    if (!runtime)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing identity and service bindings are unavailable",
        true,
      );
    await runtime.guardMutation(request);
    const role = kind === "checkout" ? "owner" : "member";
    const context = await runtime.resolveWorkspace(request, workspaceId, role);
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    if (
      (kind === "reservation" || kind === "checkout") &&
      !/^[a-zA-Z0-9:_-]{16,128}$/.test(idempotencyKey)
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Idempotency-Key header is required",
      );
    const json = await boundedJson(request);
    const data =
      kind === "quote"
        ? await runtime.quotes(context, quoteSchema.parse(json))
        : kind === "reservation"
          ? await runtime.reservations(
              context,
              reserveSchema.parse(json),
              idempotencyKey,
            )
          : kind === "checkout"
            ? await runtime.checkout(
                context,
                checkoutSchema.parse(json),
                idempotencyKey,
              )
            : await runtime.feedback(context, feedbackSchema.parse(json));
    return success(data, requestId);
  } catch (error) {
    return failure(error, requestId);
  }
}

async function boundedJson(request: Request): Promise<unknown> {
  const size = Number(request.headers.get("content-length") ?? "0");
  if (size > 32_768)
    throw new BillingError("INVALID_INPUT", "Request body is too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 32_768)
    throw new BillingError("INVALID_INPUT", "Request body is too large");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BillingError("INVALID_INPUT", "Request body must be valid JSON");
  }
}
function success(data: unknown, requestId: string) {
  return Response.json(
    { data, meta: { requestId } },
    { headers: { "cache-control": "private, no-store" } },
  );
}
function failure(error: unknown, requestId: string) {
  const known = error instanceof BillingError ? error : null;
  const status =
    known?.code === "UNAUTHENTICATED"
      ? 401
      : known?.code === "FORBIDDEN"
        ? 403
        : known?.code === "INVALID_INPUT"
          ? 400
          : known?.code === "IDEMPOTENCY_CONFLICT"
            ? 409
            : known?.code === "CONFIGURATION_UNAVAILABLE"
              ? 503
              : known
                ? 409
                : 500;
  const code =
    known?.code ??
    (error instanceof z.ZodError ? "INVALID_INPUT" : "INTERNAL_ERROR");
  const message =
    known?.message ??
    (error instanceof z.ZodError
      ? "Request validation failed"
      : "Billing request failed");
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}
