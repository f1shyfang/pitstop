import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BillingDatabase } from "./credit-ledger";
import { createCreditLedger } from "./credit-ledger";

const accountId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "10000000-0000-4000-8000-000000000002";
const actorId = "user_test_1";
const lotId = "10000000-0000-4000-8000-000000000003";
const context = {
  actorId,
  workspaceId,
  role: "owner" as const,
  membershipVersion: "1",
  ownershipVersion: "1",
};
const canonical = '{"action":"creative.static","asset":"a"}';
const canonicalHash = createHash("sha256").update(canonical).digest("hex");
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows: T[] }).rows ?? []);
}

describe("billing PostgreSQL SQL contracts in PGlite", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  const ledger = createCreditLedger(db, {
    lockAuthorizedBillingScope: async () => ({
      accountId,
      linkId: "link_test",
      linkVersion: "1",
    }),
    authorizeOperation: async () => {},
    assertEntitled: async () => {},
    authorizeSettlement: async (_tx, input) => {
      if (input.authority !== "test_verified_provider" || !input.evidenceId)
        throw new Error("unverified test evidence");
      return { accountId, workspaceId };
    },
  });

  beforeAll(async () => {
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await rawDb.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
    );
    await rawDb.execute(
      sql`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('catalog-test','{}','hash','reviewer',now(),now())`,
    );
    await rawDb.execute(
      sql`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values(${accountId},${workspaceId},'1','active')`,
    );
    await rawDb.execute(
      sql`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked) values(${lotId},${accountId},'subscription','invoice-1','2026-10',10,10,0,0,0,0)`,
    );
    await rawDb.execute(
      sql`insert into billing_quotes(workspace_id,actor_id,action,input_hash,catalog_version,units,expires_at) values(${workspaceId},${actorId},'creative.static',${canonicalHash},'catalog-test',8,now()+interval '1 hour')`,
    );
  });
  afterAll(async () => client.close());

  it("reserves atomically, scopes allocations to workspace/account, and captures once", async () => {
    const quote = resultRows<{ id: string }>(
      await rawDb.execute(sql`select id from billing_quotes limit 1`),
    );
    const quoteId = quote[0].id;
    const first = await ledger.reserve(context, {
      action: "creative.static",
      idempotencyKey: "key-reserve-000001",
      canonicalPayload: canonical,
      quoteId,
      cost: BigInt("8"),
    });
    expect(first.state).toBe("reserved");
    expect(
      (
        await ledger.reserve(context, {
          action: "creative.static",
          idempotencyKey: "key-reserve-000001",
          canonicalPayload: canonical,
          quoteId,
          cost: BigInt("8"),
        })
      ).replay,
    ).toBe(true);
    await expect(
      ledger.reserve(context, {
        action: "creative.static",
        idempotencyKey: "key-reserve-000002",
        canonicalPayload: canonical,
        quoteId,
        cost: BigInt("1"),
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    const lot = resultRows<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      await rawDb.execute(
        sql`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`,
      ),
    );
    expect(lot[0]).toEqual({ available: "2", reserved: "8", captured: "0" });
    expect(
      (
        await ledger.capture(first.operationId, {
          evidenceId: "delivery-1",
          authority: "test_verified_provider",
        })
      ).state,
    ).toBe("captured");
    expect(
      (
        await ledger.capture(first.operationId, {
          evidenceId: "delivery-1",
          authority: "test_verified_provider",
        })
      ).replay,
    ).toBe(true);
    const after = resultRows<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      await rawDb.execute(
        sql`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`,
      ),
    );
    expect(after[0]).toEqual({ available: "2", reserved: "0", captured: "8" });
  });

  it("rejects cross-account allocation rows through composite foreign keys", async () => {
    await rawDb.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values('10000000-0000-4000-8000-000000000004','other')`,
    );
    const operation = resultRows<{ id: string; workspace_id: string }>(
      await rawDb.execute(
        sql`select id,workspace_id from billing_operations limit 1`,
      ),
    );
    await expect(
      rawDb.execute(
        sql`insert into billing_allocations(operation_id,lot_id,account_id,workspace_id,units,state) values(${operation[0].id},${lotId},'10000000-0000-4000-8000-000000000004',${operation[0].workspace_id},1,'reserved')`,
      ),
    ).rejects.toThrow();
  });
});
