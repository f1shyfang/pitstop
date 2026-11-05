import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createBillingConsumerRuntime } from "../infrastructure/consumer-runtime";
import type { BillingIdentityConsumerBoundary } from "../infrastructure/identity-runtime";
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

  it("keeps replay and terminal settlement in account-before-operation lock order across sessions", async () => {
    const uniqueAccountId = randomUUID();
    const uniqueLotId = randomUUID();
    const uniqueWorkspaceId = randomUUID();
    const uniqueLinkId = randomUUID();
    const uniqueActorId = `terminal_${randomUUID()}`;
    const uniqueQuoteId = randomUUID();
    const jobId = randomUUID();
    const operationCanonical =
      '{"action":"creative.static","asset":"terminal-race"}';
    const operationHash = createHash("sha256")
      .update(operationCanonical)
      .digest("hex");
    const idemKey = "pg-terminal-replay-key-0001";
    await dbA.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${uniqueAccountId},${uniqueActorId})`,
    );
    await dbA.execute(
      sql`insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values(${uniqueLinkId},${uniqueAccountId},${uniqueWorkspaceId},'1','active')`,
    );
    await dbA.execute(
      sql`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available) values(${uniqueLotId},${uniqueAccountId},'subscription','terminal-race','period',10,10)`,
    );
    await dbA.execute(sql`
      insert into billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at)
      values(${uniqueQuoteId},${uniqueAccountId},${uniqueWorkspaceId},${uniqueLinkId},${uniqueActorId},'creative.static',${operationHash},'catalog-integration',7,now()+interval '1 hour')
    `);

    const auth = {
      lockAuthorizedBillingScope: async () => ({
        accountId: uniqueAccountId,
        linkId: uniqueLinkId,
        linkVersion: "1",
      }),
      authorizeOperation: async () => {},
      assertEntitled: async () => {},
      authorizeSettlement: async () => ({
        accountId: uniqueAccountId,
        workspaceId: uniqueWorkspaceId,
      }),
    };
    const ledger = createCreditLedger(dbA as unknown as BillingDatabase, auth);
    const reserveCommand = {
      action: "creative.static",
      idempotencyKey: idemKey,
      canonicalPayload: operationCanonical,
      quoteId: uniqueQuoteId,
      cost: BigInt(7),
    };
    const identity = {
      authorization: auth,
      resolveAuthorizedContext: async () => ({
        actorId: uniqueActorId,
        workspaceId: uniqueWorkspaceId,
        role: "owner" as const,
        membershipVersion: "membership",
        ownershipVersion: "owner",
      }),
      resolveLookupContext: async () => {
        throw new Error("not used by terminal settlement");
      },
      resolveServiceContext: async () => {
        throw new Error(
          "terminal reconciliation does not reauthorize membership",
        );
      },
      operationLookupAuthorization: {
        authorizeWorkspaceMemberForOperationLookup: async () => {},
      },
    } as unknown as BillingIdentityConsumerBoundary;
    const runtime = createBillingConsumerRuntime({
      identity,
      resolveCreativeBillingEvidence: async (_tx, input) => ({
        authority: "creative_generated_output_receipt_v1",
        kind: "captured_output",
        intent: {
          workspaceId: input.workspaceId,
          jobId: input.jobId,
          actorId: input.initiatorUserId,
          inputHash: "a".repeat(64),
          operation: "image",
          executionState: "output_verified",
          settlementState: "capture_pending",
          reservationId: null,
          reservationKey: `creative:pilot-output:${input.jobId}`,
          reservationBytes: "10485760",
          quotaState: "reserved",
        },
        claim: {
          workspaceId: input.workspaceId,
          jobId: input.jobId,
          leaseToken: randomUUID(),
          fence: 1,
        },
        billingOperationId: input.operationId,
        receiptId: randomUUID(),
        receiptHash: "b".repeat(64),
        receiptFence: 1,
        provider: {
          provider: "replicate",
          providerJobId: "provider-request-terminal-race",
          clientReference: `creative:${input.jobId}`,
          modelVersion: "fixture-model@1",
          receiptId: randomUUID(),
          receiptHash: "c".repeat(64),
        },
        object: {
          assetId: randomUUID(),
          objectKey: `creative/private/${input.workspaceId}/generated/${input.jobId}/attempt-1`,
          objectVersion: "version-1",
          checksumSha256: "d".repeat(64),
          byteSize: "200",
          writeReceiptId: randomUUID(),
        },
        action: "creative.static",
        units: "7",
        outcome: input.outcome,
      }),
    });
    const oldToken = process.env.INTERNAL_JOB_TOKEN;
    const oldScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN =
      "billing-terminal-race-fixture-token-01234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    try {
      const capability = serviceCapabilityForCli("creative.jobs.run");
      const service: ServiceWorkspaceContext = {
        workspaceId:
          uniqueWorkspaceId as ServiceWorkspaceContext["workspaceId"],
        initiatorUserId:
          uniqueActorId as ServiceWorkspaceContext["initiatorUserId"],
        role: "owner",
        service: capability,
      };
      const original = await ledger.reserve(
        { ...context, actorId: uniqueActorId, workspaceId: uniqueWorkspaceId },
        reserveCommand,
      );
      const accountLocked = deferred<void>();
      const allowReplay = deferred<void>();
      const operationRead = deferred<void>();
      const continueSettlement = deferred<void>();
      const replay = dbA.transaction(async (tx) => {
        await tx.execute(
          sql`select id from billing_accounts where id=${uniqueAccountId} for update`,
        );
        accountLocked.resolve();
        await allowReplay.promise;
        return ledger.reserveInTransaction(
          tx as never,
          {
            ...context,
            actorId: uniqueActorId,
            workspaceId: uniqueWorkspaceId,
          },
          reserveCommand,
        );
      });
      await accountLocked.promise;

      const terminal = dbB.transaction(async (rawTx) => {
        let firstQuery = true;
        const tx = {
          execute: async (query: Parameters<typeof rawTx.execute>[0]) => {
            const result = await rawTx.execute(query);
            if (firstQuery) {
              firstQuery = false;
              operationRead.resolve();
              await continueSettlement.promise;
            }
            return result;
          },
        };
        return runtime.generation.capture(
          tx as never,
          { kind: "service", context: service },
          { operationId: original.operationId, jobId },
        );
      });
      await operationRead.promise;
      continueSettlement.resolve();
      allowReplay.resolve();
      const [, settled] = await Promise.all([replay, terminal]);
      expect(settled).toMatchObject({
        operationId: original.operationId,
        state: "captured",
      });
      const stored = (await dbA.execute(
        sql`select state from billing_operations where id=${original.operationId}`,
      )) as unknown as Array<{ state: string }>;
      expect(stored[0]?.state).toBe("captured");
    } finally {
      if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = oldToken;
      if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = oldScopes;
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
