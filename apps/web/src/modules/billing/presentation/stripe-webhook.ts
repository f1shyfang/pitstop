import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { BillingDatabase } from "../application/credit-ledger";
import { StripeAdapter } from "../infrastructure/stripe-adapter";
import { stripeConfigFromEnvironment } from "../infrastructure/stripe-environment";

const MAX_WEBHOOK_BYTES = 1_048_576;
type StripeEvent = { id: string; type: string; data: unknown };
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

/** Signature-authenticated, bounded inbox acceptance. Provider truth is fetched by the worker after commit. */
export function createStripeWebhookHandler(
  db: BillingDatabase,
  stripe: StripeAdapter,
) {
  return async function handleStripeWebhook(
    request: Request,
  ): Promise<Response> {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > MAX_WEBHOOK_BYTES)
      return failure(413, "INVALID_INPUT", "Webhook body is too large");
    const rawBody = await readBoundedBody(request);
    if (rawBody === null)
      return failure(413, "INVALID_INPUT", "Webhook body is too large");
    const signature = request.headers.get("stripe-signature");
    if (!signature)
      return failure(400, "UNAUTHENTICATED", "Invalid webhook signature");
    if (!stripe.verifyWebhook(rawBody, signature))
      return failure(400, "UNAUTHENTICATED", "Invalid webhook signature");
    let event: StripeEvent;
    try {
      const parsed = JSON.parse(rawBody) as Partial<StripeEvent>;
      if (
        typeof parsed.id !== "string" ||
        !/^evt_[A-Za-z0-9]+$/.test(parsed.id) ||
        typeof parsed.type !== "string" ||
        parsed.type.length > 160 ||
        !parsed.data
      )
        throw new Error("Invalid event");
      event = parsed as StripeEvent;
    } catch {
      return failure(400, "INVALID_INPUT", "Invalid webhook event");
    }
    const payloadHash = createHash("sha256").update(rawBody).digest("hex");
    try {
      const accepted = await db.transaction(async (tx) => {
        const inserted = rows<{ id: string }>(
          await tx.execute(sql`
          insert into billing_provider_inbox(provider,provider_event_id,payload_hash,event_type,payload)
          values('stripe',${event.id},${payloadHash},${event.type},${rawBody}::jsonb)
          on conflict(provider,provider_event_id) do nothing returning id`),
        )[0];
        if (inserted) {
          await tx.execute(
            sql`insert into billing_provider_outbox(kind,effect_key,payload,state) values('stripe_event_process',${`stripe-event:${event.id}`},${JSON.stringify({ inboxId: inserted.id })}::jsonb,'pending') on conflict(effect_key) do nothing`,
          );
          return "accepted";
        }
        const prior = rows<{ payload_hash: string }>(
          await tx.execute(
            sql`select payload_hash from billing_provider_inbox where provider='stripe' and provider_event_id=${event.id} for update`,
          ),
        )[0];
        return prior?.payload_hash === payloadHash ? "replay" : "conflict";
      });
      if (accepted === "conflict")
        return failure(
          409,
          "CONFLICT",
          "Webhook event id conflicts with prior evidence",
        );
      return Response.json(
        {
          data: { accepted: true },
          meta: { requestId: randomUUID(), replay: accepted === "replay" },
        },
        { status: 200 },
      );
    } catch {
      return failure(
        503,
        "PROVIDER_UNAVAILABLE",
        "Webhook could not be durably recorded",
      );
    }
  };
}

let configuredHandler: ((request: Request) => Promise<Response>) | null = null;
export function configureStripeWebhook(
  db: BillingDatabase,
  stripe: StripeAdapter,
) {
  configuredHandler = createStripeWebhookHandler(db, stripe);
}
export async function handleStripeWebhook(request: Request) {
  if (!configuredHandler) {
    const config = stripeConfigFromEnvironment();
    if (config)
      configuredHandler = createStripeWebhookHandler(
        getDb() as unknown as BillingDatabase,
        new StripeAdapter(config),
      );
  }
  if (!configuredHandler)
    return failure(
      503,
      "PROVIDER_UNAVAILABLE",
      "Stripe webhook verification is not configured",
    );
  return configuredHandler(request);
}

function failure(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message, requestId: randomUUID() } },
    { status },
  );
}

async function readBoundedBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_WEBHOOK_BYTES) {
        await reader.cancel();
        return null;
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
    return null;
  }
}
