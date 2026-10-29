import { randomUUID } from "node:crypto";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireServiceCapability } from "@/lib/jobs/service";
import {
  BillingError,
  type BillingSummaryReadResult,
  type WorkspaceContext,
} from "../domain/contracts";
import { createBillingIdentityRuntime } from "../infrastructure/identity-runtime";

export interface BillingHttpBindings {
  requireActor(request: Request): Promise<{ userId: string }>;
  resolveWorkspace(
    request: Request,
    workspaceId: string,
    role?: "member" | "owner",
  ): Promise<WorkspaceContext>;
  workspaceSummary(
    request: Request,
    workspaceId: string,
  ): Promise<BillingSummaryReadResult>;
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
  runEffects?(
    limit: number,
  ): Promise<{ claimed: number; completed: number; retried: number }>;
}
let bindings: BillingHttpBindings | null = null;
function getBillingHttpBindings(): BillingHttpBindings {
  bindings ??= createBillingIdentityRuntime();
  return bindings;
}
/** Test/composition override. Production routes use the lazy shared Identity composition above. */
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
    const runtime = getBillingHttpBindings();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        workspaceId,
      )
    )
      throw new BillingError("INVALID_INPUT", "Workspace id is invalid");
    let data: unknown;
    if (kind === "summary") {
      data = await runtime.workspaceSummary(request, workspaceId);
    } else {
      const context = await runtime.resolveWorkspace(
        request,
        workspaceId,
        "member",
      );
      const url = new URL(request.url);
      if (kind === "catalog") data = await runtime.catalog(context);
      else if (kind === "usage") data = await runtime.usage(context);
      else {
        const rawLimit = url.searchParams.get("limit") ?? "50";
        if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1)
          throw new BillingError("INVALID_INPUT", "Ledger limit is invalid");
        const limit = Math.min(100, Number(rawLimit));
        const cursor = url.searchParams.get("cursor");
        if (cursor && cursor.length > 512)
          throw new BillingError("INVALID_INPUT", "Cursor is invalid");
        data = await runtime.ledger(context, cursor, limit);
      }
    }
    return success(data, requestId);
  } catch (error) {
    return failure(error, requestId);
  }
}

export async function readReferralSummary(request: Request) {
  const requestId = randomUUID();
  try {
    const runtime = getBillingHttpBindings();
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
    const runtime = getBillingHttpBindings();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        workspaceId,
      )
    )
      throw new BillingError("INVALID_INPUT", "Workspace id is invalid");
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

/** Bounded service-token endpoint for the durable billing outbox. */
export async function runBillingOutbox(request: Request) {
  const requestId = randomUUID();
  try {
    await requireServiceCapability(request, "billing.jobs.run");
    const raw =
      request.headers.get("content-length") === null && !request.body
        ? { limit: 10 }
        : await boundedJson(request);
    const schema = z
      .object({ limit: z.number().int().min(1).max(25).default(10) })
      .strict();
    const { limit } = schema.parse(raw);
    const runtime = getBillingHttpBindings();
    if (!runtime.runEffects)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing provider effects are not configured",
        true,
      );
    return success(await runtime.runEffects(limit), requestId);
  } catch (error) {
    return failure(error, requestId);
  }
}

async function boundedJson(request: Request): Promise<unknown> {
  const size = Number(request.headers.get("content-length") ?? "0");
  if (size > 32_768)
    throw new BillingError("INVALID_INPUT", "Request body is too large");
  const contentType = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json")
    throw new BillingError(
      "INVALID_INPUT",
      "Content-Type must be application/json",
    );
  const text = await readBounded(request, 32_768);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BillingError("INVALID_INPUT", "Request body must be valid JSON");
  }
}
async function readBounded(
  request: Request,
  maxBytes: number,
): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BillingError("INVALID_INPUT", "Request body is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new BillingError("INVALID_INPUT", "Request body must be valid UTF-8");
  }
}
function success(data: unknown, requestId: string) {
  return Response.json(
    { data, meta: { requestId } },
    { headers: { "cache-control": "private, no-store" } },
  );
}
function failure(error: unknown, requestId: string) {
  const known =
    error instanceof BillingError
      ? error
      : error instanceof IdentityError
        ? new BillingError(
            error.code === "UNAUTHENTICATED"
              ? "UNAUTHENTICATED"
              : error.code === "FORBIDDEN" || error.code === "NOT_FOUND"
                ? "FORBIDDEN"
                : error.code === "VALIDATION_ERROR"
                  ? "INVALID_INPUT"
                  : error.code === "PROVIDER_UNAVAILABLE"
                    ? "CONFIGURATION_UNAVAILABLE"
                    : "RECONCILIATION_PENDING",
            "Billing request could not be authorized or completed.",
            error.code === "PROVIDER_UNAVAILABLE",
          )
        : null;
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
              : error instanceof z.ZodError
                ? 400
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
