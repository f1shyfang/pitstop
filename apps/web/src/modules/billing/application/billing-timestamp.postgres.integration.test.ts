import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueConfiguredActionQuoteInTransaction } from "./consumer-contracts";
import type { BillingDatabase, BillingTransaction } from "./credit-ledger";
import { type BillingReadScope, readBillingLedger } from "./queries";
import { createSubscriptionGrantService } from "./subscriptions";

const testUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = testUrl ? describe : describe.skip;

describeDatabase("Billing raw SQL timestamps with native postgres.js", () => {
  const schema = `billing_timestamp_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const linkId = randomUUID();
  const actorId = randomUUID();
  const context = {
    workspaceId,
    actorId,
    role: "owner" as const,
    membershipVersion: randomUUID(),
    ownershipVersion: actorId,
  };
  const scope: BillingReadScope = {
    accountId,
    linkId,
    accountOwnerId: actorId,
  };
  const billingDb = () => db as unknown as BillingDatabase;

  beforeAll(async () => {
    if (!testUrl) return;
    const url = new URL(testUrl);
    const dbName = decodeURIComponent(url.pathname.slice(1));
    if (
      !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname) ||
      !(
        dbName === "slowlane_backend_20261025" ||
        /^slowlane_test_[a-zA-Z0-9_]+$/.test(dbName) ||
        dbName === "billing_test"
      )
    )
      throw new Error(
        "TEST_DATABASE_URL must point to the approved isolated local Slowlane test database",
      );
    admin = postgres(testUrl, { max: 1 });
    await admin.unsafe(`create schema ${schema}`);
    const scopedUrl = new URL(testUrl);
    scopedUrl.searchParams.set("options", `-c search_path=${schema}`);
    client = postgres(scopedUrl.toString(), { max: 1 });
    await client.unsafe(await readFile("drizzle/0010_billing.sql", "utf8"));
    db = drizzle(client);
    await db.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
    );
    await db.execute(sql`
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values('timestamp-catalog',
        '{"features":{"creative_static":true},"pricedActions":{"creative.static":{"feature":"creative_static","units":"2","inputSchema":{"type":"object","properties":{},"required":[],"additionalProperties":false},"outputPolicy":{"mode":"fixed","outputCount":1}}}}',
        'timestamp-hash','integration',now(),now())
    `);
    await db.execute(sql`
      insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
      values(${linkId},${accountId},${workspaceId},${actorId},'active')
    `);
    await db.execute(sql`
      insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
      values(${accountId},'stripe','active','timestamp-catalog',now()-interval '1 day',now()+interval '1 year')
    `);
  }, 30_000);

  afterAll(async () => {
    if (client) await client.end();
    if (admin) {
      await admin.unsafe(`drop schema if exists ${schema} cascade`);
      await admin.end();
    }
  });

  it("writes a configured quote expiration using a production-driver timestamp string", async () => {
    const authorization = {
      lockAuthorizedBillingScope: async () => ({
        accountId,
        linkId,
        linkVersion: actorId,
      }),
      authorizeOperation: async () => {},
      assertEntitled: async () => {},
    };
    const quote = await billingDb().transaction((tx) =>
      issueConfiguredActionQuoteInTransaction(
        tx as unknown as BillingTransaction,
        authorization,
        context,
        { action: "creative.static", inputs: {} },
      ),
    );
    const persisted = await client<{ expires_at: Date | string }[]>`
      select expires_at from billing_quotes where id=${quote.quoteId}`;
    expect(new Date(persisted[0]!.expires_at).toISOString()).toBe(
      quote.expiresAt,
    );
  });

  it("uses an ISO cursor on ledger page two", async () => {
    await db.execute(sql`
      insert into billing_ledger(account_id,event_kind,source_key,units,created_at)
      values(${accountId},'grant','timestamp-page-one',1,now()-interval '1 minute'),
        (${accountId},'grant','timestamp-page-two',1,now()-interval '2 minutes')
    `);
    const first = await readBillingLedger(
      db as unknown as BillingTransaction,
      context,
      scope,
      null,
      1,
    );
    expect(first.nextCursor).toBeTruthy();
    const second = await readBillingLedger(
      db as unknown as BillingTransaction,
      context,
      scope,
      first.nextCursor,
      1,
    );
    expect(second.items).toHaveLength(1);
  });

  it("writes a nullable grant expiration without passing a Date object to postgres.js", async () => {
    const [subscription] = await client<
      {
        id: string;
        paid_period_start: Date | string;
        paid_period_end: Date | string;
      }[]
    >`
      select id,paid_period_start,paid_period_end from billing_subscriptions where account_id=${accountId}`;
    const grant = createSubscriptionGrantService(billingDb(), {
      authorizeVerifiedInvoice: async () => {},
    });
    const periodStart = new Date(subscription!.paid_period_start);
    const periodEnd = new Date(subscription!.paid_period_end);
    const result = await grant.issueMonthlyGrant({
      accountId,
      subscriptionId: subscription!.id,
      providerInvoiceId: "in_timestamp_integration",
      periodStart,
      periodEnd,
      grantStart: new Date(periodStart.getTime() + 60_000),
      units: BigInt(3),
      expiresAt: null,
      sourceHash: "timestamp-native-test",
    });
    const [lot] = await client<
      { expires_at: Date | string | null; available: string }[]
    >`
      select expires_at,available::text from billing_credit_lots where id=${result.lotId}`;
    expect(lot).toEqual({ expires_at: null, available: "3" });
  });
});
