import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BillingDatabase } from "./credit-ledger";
import { createCreditLedger } from "./credit-ledger";

const testUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = testUrl ? describe : describe.skip;
const context = {
  actorId: "integration_actor",
  workspaceId: "10000000-0000-4000-8000-000000000102",
  role: "owner" as const,
  membershipVersion: "1",
  ownershipVersion: "1",
};

describeDatabase("billing native PostgreSQL competing sessions", () => {
  const schema = `billing_test_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let clientA: ReturnType<typeof postgres>;
  let clientB: ReturnType<typeof postgres>;
  let dbA: ReturnType<typeof drizzle>;
  let dbB: ReturnType<typeof drizzle>;
  let accountId = "";
  let lotId = "";
  let workspaceId = "";
  let linkId = "";
  let actorId = "";
  let quoteA = "";
  let quoteB = "";
  const canonical = '{"action":"creative.static","asset":"race"}';
  const payloadHash = createHash("sha256").update(canonical).digest("hex");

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
    const connection = scopedUrl.toString();
    clientA = postgres(connection, { max: 1 });
    clientB = postgres(connection, { max: 1 });
    await clientA.unsafe(
      await (await import("node:fs/promises")).readFile(
        "drizzle/0010_billing.sql",
        "utf8",
      ),
    );
    dbA = drizzle(clientA);
    dbB = drizzle(clientB);
    accountId = randomUUID();
    lotId = randomUUID();
    workspaceId = randomUUID();
    linkId = randomUUID();
    actorId = `integration_${randomUUID()}`;
    quoteA = randomUUID();
    quoteB = randomUUID();
    await dbA.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
    );
    await dbA.execute(
      sql`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('catalog-integration','{}','hash','integration',now(),now())`,
    );
    await dbA.execute(
      sql`insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values(${linkId},${accountId},${workspaceId},'1','active')`,
    );
    await dbA.execute(
      sql`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available) values(${lotId},${accountId},'subscription','invoice-race','period',10,10)`,
    );
    await dbA.execute(
      sql`insert into billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at) values(${quoteA},${accountId},${workspaceId},${linkId},${actorId},'creative.static',${payloadHash},'catalog-integration',7,now()+interval '1 hour'),(${quoteB},${accountId},${workspaceId},${linkId},${actorId},'creative.static',${payloadHash},'catalog-integration',7,now()+interval '1 hour')`,
    );
  }, 30_000);

  afterAll(async () => {
    if (clientA) await clientA.end();
    if (clientB) await clientB.end();
    if (admin) {
      await admin.unsafe(`drop schema if exists ${schema} cascade`);
      await admin.end();
    }
  });

  it("serializes two insufficient-credit reservations across independent PostgreSQL connections", async () => {
    const auth = {
      lockAuthorizedBillingScope: async () => ({
        accountId,
        linkId,
        linkVersion: "1",
      }),
      authorizeOperation: async () => {},
      assertEntitled: async () => {},
      authorizeSettlement: async () => ({ accountId, workspaceId }),
    };
    const a = createCreditLedger(dbA as unknown as BillingDatabase, auth);
    const b = createCreditLedger(dbB as unknown as BillingDatabase, auth);
    const results = await Promise.allSettled([
      a.reserve(
        { ...context, actorId, workspaceId },
        {
          action: "creative.static",
          idempotencyKey: "pg-race-reserve-key-01",
          canonicalPayload: canonical,
          quoteId: quoteA,
          cost: BigInt(7),
        },
      ),
      b.reserve(
        { ...context, actorId, workspaceId },
        {
          action: "creative.static",
          idempotencyKey: "pg-race-reserve-key-02",
          canonicalPayload: canonical,
          quoteId: quoteB,
          cost: BigInt(7),
        },
      ),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const values = (await dbA.execute(
      sql`select available::text,reserved::text from billing_credit_lots where id=${lotId}`,
    )) as unknown as Array<{ available: string; reserved: string }>;
    expect(values[0]).toEqual({ available: "3", reserved: "7" });
    const conflictContext = { ...context, actorId, workspaceId: randomUUID() };
    await expect(
      a.reserve(conflictContext, {
        action: "creative.static",
        idempotencyKey:
          results[0].status === "fulfilled"
            ? "pg-race-reserve-key-01"
            : "pg-race-reserve-key-02",
        canonicalPayload: canonical,
        quoteId: results[0].status === "fulfilled" ? quoteA : quoteB,
        cost: BigInt(7),
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
});
