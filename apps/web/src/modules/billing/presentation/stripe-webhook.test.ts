import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BillingDatabase } from "../application/credit-ledger";
import { StripeAdapter } from "../infrastructure/stripe-adapter";
import { createStripeWebhookHandler } from "./stripe-webhook";

describe("Stripe webhook durable inbox", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  const secret = "whsec_webhook_fixture";
  const stripe = new StripeAdapter(
    {
      secretKey: "sk_test_fixture",
      webhookSecret: secret,
      returnBaseUrl: "https://app.example.test",
      priceIds: {},
    },
    async () => Response.json({}),
  );
  const handler = createStripeWebhookHandler(db, stripe);
  beforeAll(async () =>
    client.exec(await readFile("drizzle/0010_billing.sql", "utf8")),
  );
  afterAll(async () => client.close());

  function signedRequest(body: string) {
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac("sha256", secret)
      .update(`${timestamp}.${body}`)
      .digest("hex");
    return new Request("https://app.example.test/api/billing/webhooks/stripe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${timestamp},v1=${digest}`,
      },
      body,
    });
  }

  it("persists once before acknowledging, deduplicates replay, and rejects changed evidence", async () => {
    const event = JSON.stringify({
      id: "evt_fixture01",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_fixture" } },
    });
    const first = await handler(signedRequest(event));
    expect(first.status).toBe(200);
    const replay = await handler(signedRequest(event));
    expect(replay.status).toBe(200);
    const changed = JSON.stringify({
      id: "evt_fixture01",
      type: "checkout.session.expired",
      data: { object: { id: "cs_test_fixture" } },
    });
    expect((await handler(signedRequest(changed))).status).toBe(409);
    const inbox = (await rawDb.execute(
      sql`select count(*)::int count from billing_provider_inbox`,
    )) as unknown as { rows: Array<{ count: number }> };
    const outbox = (await rawDb.execute(
      sql`select count(*)::int count from billing_provider_outbox`,
    )) as unknown as { rows: Array<{ count: number }> };
    expect(inbox.rows[0].count).toBe(1);
    expect(outbox.rows[0].count).toBe(1);
  });

  it("rejects altered raw bodies and oversized webhook payloads", async () => {
    const body = JSON.stringify({
      id: "evt_fixture02",
      type: "invoice.paid",
      data: { object: {} },
    });
    const request = signedRequest(body);
    const altered = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: `${body} `,
    });
    expect((await handler(altered)).status).toBe(400);
    const oversized = new Request(
      "https://app.example.test/api/billing/webhooks/stripe",
      { method: "POST", body: "x".repeat(1_048_577) },
    );
    expect((await handler(oversized)).status).toBe(413);
  });
});
