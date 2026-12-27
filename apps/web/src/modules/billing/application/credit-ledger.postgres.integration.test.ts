import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { SocialRequestKey } from "@/modules/creative/social-posts/domain/contracts";
import type { Operation } from "@/modules/creative/social-posts/domain/operations";
import { socialOperationBindings } from "@/modules/creative/social-posts/infrastructure/schema";
import { createSocialReceipts } from "@/modules/creative/social-posts/infrastructure/social-receipts";
import { createBillingConsumerRuntime } from "../infrastructure/consumer-runtime";
import type { BillingIdentityConsumerBoundary } from "../infrastructure/identity-runtime";
import { createBillingIdentityRuntime } from "../infrastructure/identity-runtime";
import { createSocialSettlement } from "../infrastructure/social-settlement";
import {
  createSocialBillingPort,
  type SocialBillingEvidence,
} from "./consumer-contracts";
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

  it.each([
    ["delivered", "settled", "captured"],
    ["confirmed_failure", "released", "released"],
  ] as const)(
    "serializes social retries, quota exhaustion and competing %s receipts",
    async (outcome, state, event) => {
      const accountId = randomUUID();
      const linkId = randomUUID();
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const catalog = randomUUID();
      const key: SocialRequestKey = {
        actor: { userId: actorId } as SocialRequestKey["actor"],
        workspaceId,
        operationId: randomUUID(),
        purpose: "full",
        inputHash: "a".repeat(64),
        contextId: randomUUID(),
        use: "generation",
        target: null,
      };
      const price = {
        feature: "social",
        units: "7",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["requestHash"],
          properties: {
            requestHash: { type: "string", minLength: 64, maxLength: 64 },
          },
        },
        outputPolicy: { mode: "fixed", outputCount: 3 },
      };
      const snapshot = {
        features: { social: true },
        pricedActions: { "creative.social.generate": price },
      };
      await dbA.execute(
        sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
      );
      await dbA.execute(sql`insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
      values(${linkId},${accountId},${workspaceId},'1','active')`);
      await dbA.execute(sql`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values(${catalog},${JSON.stringify(snapshot)}::jsonb,'hash','reviewer',now(),now())`);
      await dbA.execute(sql`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
      values(${accountId},'test','active',${catalog},now()-interval '1 day',now()+interval '1 day')`);
      await dbA.execute(sql`insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available)
      values(${accountId},'subscription','social','period',7,7)`);
      await dbA.execute(sql`create table if not exists social_receipts (
      id uuid primary key, reservation_id uuid not null, request_hash text not null, outcome text not null
    )`);
      const port = createSocialBillingPort({
        resolveLookupContext: async () => ({
          ...context,
          workspaceId,
          actorId,
        }),
        authorization: {
          lockAuthorizedBillingScope: async () => ({
            accountId,
            linkId,
            linkVersion: "1",
          }),
          authorizeOperation: async () => {},
          assertEntitled: async () => {},
          authorizeSettlement: async () => {
            throw new Error("Expected locked owner evidence");
          },
        },
        resolveEvidence: async (tx, id) => {
          const [receipt] = await tx.execute<SocialBillingEvidence>(sql`
          select id as "evidenceId",reservation_id as "reservationId",request_hash as "requestHash",outcome
          from social_receipts where id=${id} for update
        `);
          return receipt ?? null;
        },
      });
      const sessions = [dbA, dbB];
      const run = <T>(db: typeof dbA, work: (tx: AppTx) => Promise<T>) =>
        db.transaction((tx) => work(tx as unknown as AppTx));
      // A partial catalog must not advertise support or write a quote.
      await run(dbA, async (tx) => {
        await tx.execute(sql`set transaction read only`);
        expect(await port.billing_social_actions(tx, key)).toEqual([]);
      });
      const quote = await run(dbA, (tx) => port.quote(tx, key));
      const second = { ...key, operationId: randomUUID() };
      const otherQuote = await run(dbB, (tx) => port.quote(tx, second));
      const holds = await Promise.all(
        sessions.map((db) =>
          run(db, (tx) => port.reserve(tx, key, quote.quoteId)),
        ),
      );
      const [hold] = holds;
      expect(holds[1]).toEqual(hold);
      const dispatch = vi.fn();
      await expect(
        run(dbB, (tx) => port.reserve(tx, second, otherQuote.quoteId)).then(
          dispatch,
        ),
      ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
      expect(dispatch).not.toHaveBeenCalled();
      expect(
        await dbA.execute(
          sql`select available::int,reserved::int from billing_credit_lots where account_id=${accountId}`,
        ),
      ).toEqual([{ available: 0, reserved: 7 }]);

      const evidenceId = randomUUID();
      await dbA.execute(
        sql`insert into social_receipts values(${evidenceId},${hold.reservationId},${quote.requestHash},${outcome})`,
      );
      const results = await Promise.all(
        sessions.map((db) =>
          run(db, (tx) => port.finish(tx, key, hold, evidenceId)),
        ),
      );
      expect(results).toEqual([state, state]);
      expect(await run(dbB, (tx) => port.lookup(tx, key))).toEqual({
        ...hold,
        state,
      });
      expect(
        await dbA.execute(
          sql`select state,evidence_version from billing_operations where account_id=${accountId}`,
        ),
      ).toEqual([{ state: event, evidence_version: 1 }]);
      expect(
        await dbB.execute(
          sql`select event_kind,units::int from billing_ledger where account_id=${accountId} order by event_kind`,
        ),
      ).toEqual([
        { event_kind: event, units: 7 },
        { event_kind: "reserve", units: 7 },
      ]);
      expect(
        await dbA.execute(
          sql`select available::int,reserved::int,captured::int from billing_credit_lots where account_id=${accountId}`,
        ),
      ).toEqual([
        {
          available: state === "released" ? 7 : 0,
          reserved: 0,
          captured: state === "settled" ? 7 : 0,
        },
      ]);

      // Two different jobs compete for the same returned credits. Only a
      // committed admission can reach dispatch.
      if (state === "released") {
        const third = { ...key, operationId: randomUUID() };
        const thirdQuote = await run(dbA, (tx) => port.quote(tx, third));
        const race = await Promise.allSettled([
          run(dbA, (tx) => port.reserve(tx, second, otherQuote.quoteId)).then(
            dispatch,
          ),
          run(dbB, (tx) => port.reserve(tx, third, thirdQuote.quoteId)).then(
            dispatch,
          ),
        ]);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(
          race.find((result) => result.status === "rejected"),
        ).toMatchObject({
          reason: { code: "INSUFFICIENT_CREDITS" },
        });
      }
    },
  );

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

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.pathname !== "/test_social_z" ||
    u.search ||
    u.hash
  )
    throw new Error("Use an isolated loopback test_social_z control database.");
  return u;
}

// The history uses public-qualified objects. Create an empty database per
// scenario rather than rewriting the migrations or clearing a shared schema.
async function isolated(run: (client: Sql) => Promise<void>) {
  const url = controlUrl(target ?? "");
  const options = { prepare: false, onnotice: () => {}, connect_timeout: 5 };
  const control = postgres(url.href, { ...options, max: 1 });
  const name = `test_social_${randomUUID().replaceAll("-", "")}`;
  try {
    const [identity] =
      await control`select current_database() as db,inet_server_addr()::text as host`;
    expect(identity.db).toBe("test_social_z");
    await control`create database ${control(name)} template template0`;
    url.pathname = `/${name}`;
    const client = postgres(url.href, { ...options, max: 3 });
    try {
      const [actual] =
        await client`select current_database() as db,inet_server_addr()::text as host`;
      expect(actual).toMatchObject({ db: name, host: identity.host });
      await run(client);
    } finally {
      await client.end();
      await control`drop database ${control(name)}`;
    }
  } finally {
    await control.end();
  }
}

describe.runIf(target && new URL(target).pathname === "/test_social_z")(
  "Creative owner evidence and social settlement",
  () => {
    it.each(["delivered", "late_failure"] as const)(
      "settles %s once after membership loss and crash rollback",
      async (scenario) => {
        vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
        vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
        try {
          const service = serviceCapabilityForCli("creative.jobs.run");
          await isolated(async (client) => {
            const db = drizzle(client) as unknown as AppDb;
            await migrate(db, config);
            const workspaceId = randomUUID(),
              ownerId = randomUUID(),
              actorId = randomUUID(),
              membershipId = randomUUID(),
              accountId = randomUUID(),
              datasetWorkspaceId = randomUUID(),
              operationId = randomUUID();
            const actor = {
              userId: actorId,
              clerkUserId: "member",
              sessionId: "interactive-only",
            } as Actor;
            const id = { workspaceId, actorId, operationId };
            const binding = {
              operationId,
              contextId: randomUUID(),
              purpose: "prepare" as const,
              use: "generation" as const,
              target: null,
              inputHash: "a".repeat(64),
            };
            const key = { workspaceId, actor, ...binding };
            const manifest = {
              version: "v1",
              generationId: "test/write",
              generationServedId: "write",
              checkerId: "test/check",
              checkerServedId: "check",
            };
            const receipts = createSocialReceipts({
              manifest,
              stagePlanVersion: "social-text-v1",
              settlementPolicyVersion: "test-only",
            });
            const consumer = createBillingIdentityRuntime({
              database: () => db,
              actor: async () => actor,
            }).consumer;
            const billing = createSocialBillingPort({
              ...consumer,
              resolveEvidence: receipts.resolveEvidence,
            });
            const settlement = createSocialSettlement(receipts);
            const snapshot = {
              features: { social: true },
              pricedActions: {
                "creative.social.prepare": {
                  feature: "social",
                  units: "7",
                  outputPolicy: { mode: "fixed", outputCount: 1 },
                  inputSchema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["requestHash"],
                    properties: {
                      requestHash: {
                        type: "string",
                        minLength: 64,
                        maxLength: 64,
                      },
                    },
                  },
                },
              },
            };
            await client.begin(async (tx) => {
              await tx`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},'owner'),(${actorId},'member')`;
              await tx`INSERT INTO identity_workspaces(id,owner_user_id,name) VALUES(${workspaceId},${ownerId},'test')`;
              await tx`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES(gen_random_uuid(),${workspaceId},${ownerId}),(${membershipId},${workspaceId},${actorId})`;
              await tx`INSERT INTO dataset_workspaces(id,name) VALUES(${datasetWorkspaceId},'dataset')`;
              await tx`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES(${datasetWorkspaceId},'member','consumer')`;
              await tx`INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,approved_by) VALUES(${workspaceId},${datasetWorkspaceId},${ownerId})`;
              await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate,can_read) VALUES(${workspaceId},${actorId},'member',true,true)`;
              await tx`INSERT INTO billing_accounts(id,owner_actor_id) VALUES(${accountId},${ownerId})`;
              await tx`INSERT INTO billing_workspace_links(account_id,workspace_id,ownership_version,state) VALUES(${accountId},${workspaceId},${ownerId},'active')`;
              await tx`INSERT INTO billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        VALUES('test',${JSON.stringify(snapshot)}::jsonb,'hash','test',now(),now())`;
              await tx`INSERT INTO billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        VALUES(${accountId},'test','active','test',now()-interval '1 day',now()+interval '1 day')`;
              await tx`INSERT INTO billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available) VALUES(${accountId},'subscription','test','period',7,7)`;
            });
            const quote = await db.transaction((tx) => billing.quote(tx, key));
            const state: Operation = {
              id: operationId,
              purpose: "prepare",
              phase: "generating",
              version: 2,
              lease: randomUUID(),
              deadline: Date.now() + 180000,
              checks: {},
              admitted: [
                {
                  step: "checker:prepare",
                  attempt: 1,
                  recovery: false,
                  outcome: "submission_intent",
                },
              ],
            };
            const { reservationId } = await db.transaction(async (tx) => {
              const hold = await billing.reserve(tx, key, quote.quoteId);
              await tx.insert(socialOperationBindings).values({
                ...id,
                ...binding,
                ...hold,
                clerkUserId: "member",
                membershipId,
                datasetWorkspaceId,
                permissionVersion: 1,
                membershipVersion: 1,
                bindingVersion: 1,
                briefId: "brief",
                briefRevision: "1",
                briefHeadVersion: 1,
                platform: "x",
                subject: { brandId: "b", speakerId: null, productId: null },
                mode: "brand_only",
                modelManifestVersion: "v1",
                policyVersion: "test",
                stagePlanVersion: "social-text-v1",
                requestHash: quote.requestHash,
                quoteId: quote.quoteId,
              });
              await tx.execute(sql`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,reservation_id,request,state)
        VALUES(${workspaceId},${actorId},${operationId},${hold.reservationId},${JSON.stringify(binding)},${JSON.stringify(state)})`);
              await receipts.recordAttempt(
                tx,
                id,
                state.version,
                state.admitted[0],
              );
              return hold;
            });
            expect(
              await db.transaction((tx) => settlement.lookup(tx, service, id)),
            ).toEqual({ reservationId, state: "held" });
            async function observe(
              outcome: "response" | "provider_unknown" | "known_not_submitted",
            ) {
              state.version++;
              state.phase =
                outcome === "response"
                  ? "completed"
                  : outcome === "provider_unknown"
                    ? "reconciliation_pending"
                    : "failed";
              state.admitted[0].outcome = outcome;
              const entry = {
                step: "checker:prepare",
                attempt: 1,
                observation:
                  outcome === "response"
                    ? {
                        modelId: "test/check",
                        servedModelId: "check",
                        responseId: randomUUID(),
                        inputTokens: 1,
                        outputTokens: 3,
                      }
                    : undefined,
              };
              const result =
                outcome === "response"
                  ? {
                      preparation: {
                        conflictsCompleted: true,
                        conflicts: [],
                        relevanceCompleted: true,
                        relevance: [],
                      },
                    }
                  : null;
              return db.transaction(async (tx) => {
                await tx.execute(sql`UPDATE creative_social_text_operations SET state=${JSON.stringify(state)},
          observations=${JSON.stringify(entry.observation ? [entry] : [])},result=${result ? JSON.stringify(result) : null}
          WHERE operation_id=${operationId}`);
                await receipts.recordAttempt(tx, id, state.version, entry);
                const { evidenceId } = await receipts.issue(
                  tx,
                  id,
                  state.version,
                );
                return { ...id, reservationId, evidenceId };
              });
            }
            if (scenario === "late_failure") {
              const unknown = await observe("provider_unknown");
              expect(
                await db.transaction((tx) =>
                  settlement.finish(tx, service, unknown),
                ),
              ).toBe("reconciliation_pending");
              expect(
                await db.transaction((tx) => billing.lookup(tx, key)),
              ).toEqual({ reservationId, state: "reconciliation_pending" });
              await expect(
                db.transaction((tx) => settlement.lookup(tx, service, id)),
              ).rejects.toThrow();
            }
            const locator = await observe(
              scenario === "delivered" ? "response" : "known_not_submitted",
            );
            await client`DELETE FROM identity_memberships WHERE id=${membershipId}`;
            await expect(
              db.transaction((tx) => billing.lookup(tx, key)),
            ).rejects.toMatchObject({ code: "FORBIDDEN" });
            await expect(
              db.transaction((tx) =>
                settlement.finish(tx, service, {
                  ...locator,
                  reservationId: randomUUID(),
                }),
              ),
            ).rejects.toThrow();
            const expected = scenario === "delivered" ? "settled" : "released";
            await expect(
              db.transaction(async (tx) => {
                expect(await settlement.finish(tx, service, locator)).toBe(
                  expected,
                );
                throw new Error("crash before commit");
              }),
            ).rejects.toThrow("crash before commit");
            expect(
              await client`SELECT state,evidence_version FROM billing_operations WHERE id=${reservationId}`,
            ).toEqual([{ state: "reserved", evidence_version: 0 }]);
            const finished = await Promise.all(
              [1, 2].map(() =>
                db.transaction((tx) => settlement.finish(tx, service, locator)),
              ),
            );
            expect(finished).toEqual([expected, expected]);
            const event = expected === "settled" ? "captured" : "released";
            expect(
              await client`SELECT state,evidence_version FROM billing_operations WHERE id=${reservationId}`,
            ).toEqual([{ state: event, evidence_version: 1 }]);
            expect(
              await client`SELECT event_kind FROM billing_ledger WHERE operation_id=${reservationId} ORDER BY event_kind`,
            ).toEqual([{ event_kind: event }, { event_kind: "reserve" }]);
            expect(
              await client`SELECT reserved::int,available::int,captured::int FROM billing_credit_lots WHERE account_id=${accountId}`,
            ).toEqual([
              {
                reserved: 0,
                available: event === "released" ? 7 : 0,
                captured: event === "captured" ? 7 : 0,
              },
            ]);
          });
        } finally {
          vi.unstubAllEnvs();
        }
      },
      60000,
    );
  },
);
