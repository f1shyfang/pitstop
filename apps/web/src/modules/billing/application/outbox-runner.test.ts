import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { BillingDatabase } from "./credit-ledger";
import { createBillingOutboxRunner } from "./outbox-runner";

const clients: PGlite[] = [];

function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

async function fixture() {
  const client = new PGlite();
  clients.push(client);
  const db = drizzle(client) as unknown as BillingDatabase;
  await client.exec(`
    create table billing_provider_outbox (
      id uuid primary key default gen_random_uuid(),
      kind text not null,
      effect_key text not null unique,
      payload jsonb not null,
      state text not null,
      attempts integer not null default 0,
      lease_token uuid,
      lease_until timestamptz,
      available_at timestamptz not null default now(),
      created_at timestamptz not null default now()
    )`);
  const insert = async (kind: string, key: string) => {
    await db.execute(sql`
      insert into billing_provider_outbox(kind,effect_key,payload,state)
      values(${kind},${key},'{}'::jsonb,'pending')`);
  };
  return { db, insert };
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe("Billing outbox runner dispositions", () => {
  it("retries unresolved capture work with bounded backoff and counts only an owned retry", async () => {
    const { db, insert } = await fixture();
    await insert("purchase_capture", "capture-retry");
    const runner = createBillingOutboxRunner(db, async () => ({
      disposition: "retry",
    }));
    expect(await runner.runOnce()).toEqual({
      claimed: 1,
      completed: 0,
      retried: 1,
    });
    const [row] = resultRows<Record<string, unknown>>(
      await db.execute(sql`
      select state, attempts, lease_token, lease_until,
        extract(epoch from available_at-now())::int as delay_seconds
      from billing_provider_outbox where effect_key='capture-retry'`),
    );
    expect(row).toMatchObject({
      state: "retry",
      attempts: 1,
      lease_token: null,
      lease_until: null,
    });
    expect(Number(row?.delay_seconds)).toBeGreaterThanOrEqual(14);
  });

  it("counts a terminal repository commit without trying to finish its consumed lease", async () => {
    const { db, insert } = await fixture();
    await insert("purchase_capture", "capture-committed");
    const runner = createBillingOutboxRunner(db, async (effect) => {
      await db.execute(sql`
        update billing_provider_outbox set state='completed',lease_token=null,lease_until=null
        where id=${effect.id} and lease_token=${effect.leaseToken}`);
      return { disposition: "committed_completed" };
    });
    expect(await runner.runOnce()).toEqual({
      claimed: 1,
      completed: 1,
      retried: 0,
    });
    const [row] = resultRows<Record<string, unknown>>(
      await db.execute(sql`
      select state,attempts,lease_token from billing_provider_outbox where effect_key='capture-committed'`),
    );
    expect(row).toMatchObject({
      state: "completed",
      attempts: 1,
      lease_token: null,
    });
  });

  it("leaves a lost lease untouched and preserves ordinary void completion", async () => {
    const lost = await fixture();
    await lost.insert("purchase_capture", "capture-lost");
    const lostRunner = createBillingOutboxRunner(lost.db, async () => ({
      disposition: "lease_lost",
    }));
    expect(await lostRunner.runOnce()).toEqual({
      claimed: 1,
      completed: 0,
      retried: 0,
    });
    const [processing] = resultRows<Record<string, unknown>>(
      await lost.db.execute(sql`
      select state,lease_token from billing_provider_outbox where effect_key='capture-lost'`),
    );
    expect(processing).toMatchObject({ state: "processing" });
    expect(processing?.lease_token).toBeTruthy();

    const ordinary = await fixture();
    await ordinary.insert("subscription_grant_issue", "ordinary-void");
    const ordinaryRunner = createBillingOutboxRunner(
      ordinary.db,
      async () => {},
    );
    expect(await ordinaryRunner.runOnce()).toEqual({
      claimed: 1,
      completed: 1,
      retried: 0,
    });
    const [completed] = resultRows<Record<string, unknown>>(
      await ordinary.db.execute(sql`
      select state,lease_token from billing_provider_outbox where effect_key='ordinary-void'`),
    );
    expect(completed).toMatchObject({ state: "completed", lease_token: null });
  });
});
