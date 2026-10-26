import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StripeAdapter } from "../infrastructure/stripe-adapter";
import type { BillingDatabase } from "./credit-ledger";
import { createStripeSubscriptionEventProcessor } from "./stripe-subscription-events";

function subscriptionEventProcessor(
  db: BillingDatabase,
  params: {
    subscriptionStatus?: string;
    amountPaid?: number;
    invoiceStart?: number;
    invoiceEnd?: number;
  },
) {
  const currentStart = Math.floor(
    new Date("2026-10-01T00:00:00.000Z").getTime() / 1000,
  );
  const currentEnd = Math.floor(
    new Date("2027-10-01T00:00:00.000Z").getTime() / 1000,
  );
  const start = params.invoiceStart ?? currentStart;
  const end = params.invoiceEnd ?? currentEnd;
  const stripe = new StripeAdapter(
    {
      secretKey: "sk_test_fixture_only",
      webhookSecret: "whsec_fixture_only",
      returnBaseUrl: "https://app.example.test",
      priceIds: { annual: "price_annualfixture" },
    },
    async (url) => {
      if (url.includes("/invoices/"))
        return Response.json({
          id: "in_fixtureinvoice",
          status: "paid",
          subscription: "sub_fixtureplan",
          amount_paid: params.amountPaid ?? 1200,
          currency: "usd",
          created: Math.floor(Date.now() / 1000),
          lines: {
            data: [
              {
                pricing: {
                  type: "price_details",
                  price_details: { price: "price_annualfixture" },
                },
                amount: 1200,
                period: { start, end },
              },
            ],
          },
        });
      return Response.json({
        id: "sub_fixtureplan",
        customer: "cus_fixturecustomer",
        metadata: { billing_intent_id: "30000000-0000-4000-8000-000000000003" },
        status: params.subscriptionStatus ?? "active",
        current_period_start: currentStart,
        current_period_end: currentEnd,
        latest_invoice: "in_fixtureinvoice",
      });
    },
  );
  return createStripeSubscriptionEventProcessor(db, stripe, {
    authorizeVerifiedInvoice: async () => {},
  });
}

describe("Stripe invoice grant schedules in PGlite", () => {
  const client = new PGlite();
  const db = drizzle(client) as unknown as BillingDatabase;

  beforeAll(async () => {
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await client.exec(`
      insert into billing_accounts(id,owner_actor_id) values ('30000000-0000-4000-8000-000000000001','owner-fixture');
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values ('annual-test','{"offers":[{"key":"annual","amountMinor":"1200","currency":"USD","monthlyCredits":"50","grantCadence":"annual_monthly","grantExpiresAfterDays":null}]}','fixture-hash','commercial-review','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
      insert into billing_checkout_intents(id,account_id,workspace_id,actor_id,target_key,catalog_version,idempotency_key,state)
      values ('30000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002','owner-fixture','annual','annual-test','checkout-fixture','open');
    `);
  });
  afterAll(async () => {
    await client.close();
  });

  it("uses the persisted internal subscription UUID and schedules annual monthly grants only when due", async () => {
    const processor = subscriptionEventProcessor(db, {});
    const result = await processor.processPaidInvoice("in_fixtureinvoice");
    expect(result).toMatchObject({
      stale: false,
      grants: 0,
      scheduledGrants: 12,
    });
    const subscription = await client.query<{
      id: string;
      provider_subscription_id: string;
    }>(
      "select id,provider_subscription_id from billing_subscriptions where provider_subscription_id='sub_fixtureplan'",
    );
    expect(subscription.rows[0]?.provider_subscription_id).toBe(
      "sub_fixtureplan",
    );
    expect(subscription.rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/i);
    const lotsBefore = await client.query<{ count: string }>(
      "select count(*)::text count from billing_credit_lots where account_id='30000000-0000-4000-8000-000000000001'",
    );
    expect(lotsBefore.rows[0]?.count).toBe("0");
    const due = await client.query<{ id: string }>(
      "select id from billing_subscription_grant_schedules where state='pending' and grant_start<=now() order by grant_start limit 1",
    );
    expect(due.rows[0]?.id).toBeTruthy();
    await processor.processScheduledGrant(due.rows[0]!.id);
    const grant = await client.query<{ origin_key: string; available: string }>(
      "select origin_key,available::text from billing_credit_lots where account_id='30000000-0000-4000-8000-000000000001'",
    );
    expect(grant.rows[0]).toEqual({
      origin_key: subscription.rows[0]!.id + ":monthly",
      available: "50",
    });
  });

  it("keeps trialing subscriptions and partial paid invoices unavailable", async () => {
    const trial = subscriptionEventProcessor(db, {
      subscriptionStatus: "trialing",
    });
    await expect(
      trial.processPaidInvoice("in_fixtureinvoice"),
    ).rejects.toMatchObject({
      code: "RECONCILIATION_PENDING",
    });
    const trialLease = await client.query<{ count: string }>(
      "select count(*)::text count from billing_provider_reconciliation_leases where resource_id='sub_fixtureplan'",
    );
    expect(trialLease.rows[0]?.count).toBe("0");
    const partial = subscriptionEventProcessor(db, { amountPaid: 600 });
    await expect(
      partial.processPaidInvoice("in_fixtureinvoice"),
    ).rejects.toMatchObject({
      code: "RECONCILIATION_PENDING",
    });
    const account = await client.query<{ financial_hold: boolean }>(
      "select financial_hold from billing_accounts where id='30000000-0000-4000-8000-000000000001'",
    );
    expect(account.rows[0]?.financial_hold).toBe(true);
    const partialLease = await client.query<{ count: string }>(
      "select count(*)::text count from billing_provider_reconciliation_leases where resource_id='sub_fixtureplan'",
    );
    expect(partialLease.rows[0]?.count).toBe("0");
  });

  it("does not roll a paid interval backward for an older invoice", async () => {
    const oldStart = Math.floor(
      new Date("2025-10-01T00:00:00.000Z").getTime() / 1000,
    );
    const oldEnd = Math.floor(
      new Date("2026-10-01T00:00:00.000Z").getTime() / 1000,
    );
    const result = await subscriptionEventProcessor(db, {
      invoiceStart: oldStart,
      invoiceEnd: oldEnd,
    }).processPaidInvoice("in_fixtureinvoice");
    expect(result).toMatchObject({ stale: true, grants: 0 });
    const subscription = await client.query<{ paid_period_start: Date }>(
      "select paid_period_start from billing_subscriptions where provider_subscription_id='sub_fixtureplan'",
    );
    expect(
      new Date(subscription.rows[0]!.paid_period_start).toISOString(),
    ).toBe("2026-10-01T00:00:00.000Z");
  });
});
