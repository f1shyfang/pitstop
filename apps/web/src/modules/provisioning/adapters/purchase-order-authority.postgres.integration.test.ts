import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { BillingError } from "@/modules/billing/domain/contracts";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import {
  captureAllocation,
  openResearchFixture,
  type ResearchFixture,
} from "@/test/capture-native.test-fixture";
import { stableOperationId } from "../application/validation";
import { getProvisioningHandlers } from "../presentation/runtime";
import { createBillingPurchaseOrderAuthority } from "./purchase-order-authority";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: vi.fn(),
  withWorkspaceMutation: vi.fn(),
}));
vi.mock("@/lib/api/route", () => ({
  guardMutation: vi.fn(),
  identityRoute: vi.fn(),
}));

const ownerId = "10000000-0000-4000-8000-000000000001";
const memberId = "10000000-0000-4000-8000-000000000002";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const ownerMembershipId = "30000000-0000-4000-8000-000000000001";
const memberMembershipId = "30000000-0000-4000-8000-000000000002";
const accountId = "40000000-0000-4000-8000-000000000001";
const linkId = "50000000-0000-4000-8000-000000000001";
const offerId = "50000000-0000-4000-8000-000000000002";
const orderId = "60000000-0000-4000-8000-000000000001";
const rollbackOrderId = "60000000-0000-4000-8000-000000000002";
const raceOrderId = "60000000-0000-4000-8000-000000000003";
const foreignWorkspaceId = "20000000-0000-4000-8000-000000000002";
const operationId = stableOperationId(`purchase-payment:${orderId}`);
const rollbackOperationId = stableOperationId(
  `purchase-payment:${rollbackOrderId}`,
);
const raceOperationId = stableOperationId(`purchase-payment:${raceOrderId}`);
const authenticatedActor = { userId: ownerId } as Actor;

type PurchaseFixtureBinding = {
  operationId: string;
  workspaceId: string;
  orderId: string;
  amountMinor: string;
  currency: string;
};

const binding: PurchaseFixtureBinding = {
  operationId,
  workspaceId,
  orderId,
  amountMinor: "12500",
  currency: "USD",
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray(result.rows)
  )
    return result.rows as T[];
  throw new Error("PGlite execute result did not expose rows");
}

function adaptPgliteAppTx(tx: AppTx): AppTx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "execute")
        return async (query: Parameters<AppTx["execute"]>[0]) =>
          rows(await target.execute(query)) as never;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("PGlite bridge for Billing's actual consumer runtime", () => {
  const client = new PGlite();
  const db = drizzle(client);
  let actorId = ownerId;
  const outbound = vi.fn(() => {
    throw new Error("Outbound calls are forbidden in this fixture");
  });
  const identity = createBillingIdentityRuntime({
    database: () => db as unknown as AppDb,
    actor: async () => ({ userId: actorId }) as Actor,
    effects: {
      runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
    },
  });
  const billing = createBillingConsumerRuntime({ identity: identity.consumer });
  const authority = createBillingPurchaseOrderAuthority();

  async function stageOrderAndCheckout(
    tx: AppTx,
    tuple: PurchaseFixtureBinding,
    creatorId = ownerId,
  ) {
    await tx.execute(sql`
      insert into provisioning_orders
        (id,workspace_id,creator_actor_id,quote_price_minor,currency,quote_snapshot)
      values (${tuple.orderId},${tuple.workspaceId},${creatorId},12500,'USD',
        ${JSON.stringify({ priceMinor: 12500, currency: "USD" })}::jsonb)
      on conflict (id) do nothing
    `);
    await tx.execute(sql`
      insert into provisioning_operations
        (workspace_id,order_id,kind,operation_id,provider_namespace)
      values (${tuple.workspaceId},${tuple.orderId},'checkout',${tuple.operationId},'purchase-payment')
      on conflict (operation_id) do nothing
    `);
  }

  async function reserve(
    userId = ownerId,
    tuple: PurchaseFixtureBinding = binding,
    stage = true,
  ) {
    const actor = { userId } as Actor;
    return db.transaction(async (rawTx) => {
      const tx = adaptPgliteAppTx(rawTx as unknown as AppTx);
      if (stage) await stageOrderAndCheckout(tx, tuple);
      return billing.reservePurchaseIntentOnAppTx(
        tx,
        { kind: "identity", actor, workspaceId },
        tuple,
        authority,
      );
    });
  }

  async function persistedCounts() {
    const tables = [
      "provisioning_orders",
      "provisioning_operations",
      "billing_purchase_payments",
      "billing_provider_outbox",
    ] as const;
    const counts = await Promise.all(
      tables.map(async (table) => {
        const result = await client.query(
          `select count(*)::int as count from ${table}`,
        );
        return rows<{ count: number }>(result)[0]?.count ?? 0;
      }),
    );
    return Object.fromEntries(
      tables.map((table, index) => [table, counts[index]]),
    );
  }

  beforeAll(async () => {
    vi.stubGlobal("fetch", outbound);
    await client.exec(`
			create table identity_workspaces (id uuid primary key, owner_user_id uuid not null);
			create table identity_memberships (id uuid primary key, workspace_id uuid not null, user_id uuid not null);
			create table billing_accounts (id uuid primary key, owner_actor_id text not null);
			create table billing_workspace_links (
				id uuid primary key, account_id uuid not null, workspace_id text not null,
				ownership_version text not null, state varchar(24) not null, created_at timestamptz not null default now()
			);
			create table provisioning_orders (
				id uuid primary key, workspace_id uuid not null, creator_actor_id varchar(128) not null,
				quote_price_minor integer not null, currency varchar(3) not null, quote_snapshot jsonb not null
			);
			create table provisioning_operations (
				id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
				order_id uuid not null, kind varchar(16) not null, operation_id uuid not null unique,
				provider_namespace varchar(64) not null
			);
			create table billing_purchase_payments (
				id uuid primary key default gen_random_uuid(), operation_id uuid not null unique,
				workspace_id text not null, initiator_user_id uuid not null, order_id uuid not null unique,
				amount_minor bigint not null, currency varchar(3) not null, state varchar(32) not null,
				paid_minor bigint not null default 0, authorized_minor bigint not null default 0,
				authorization_expires_at timestamptz, refunded_minor bigint not null default 0,
				evidence_version integer not null default 1, provider varchar(32), provider_payment_id text,
				updated_at timestamptz not null default now(), checkout_intent_key text not null unique
			);
			create table billing_provider_outbox (
				id uuid primary key default gen_random_uuid(), kind varchar(48) not null,
				effect_key text not null unique, payload jsonb not null, state varchar(24) not null
			);
			insert into identity_workspaces values ('${workspaceId}', '${ownerId}');
			insert into identity_memberships values
				('${ownerMembershipId}', '${workspaceId}', '${ownerId}'),
				('${memberMembershipId}', '${workspaceId}', '${memberId}');
			insert into billing_accounts values ('${accountId}', '${ownerId}');
			insert into billing_workspace_links
				(id, account_id, workspace_id, ownership_version, state)
				values ('${linkId}', '${accountId}', '${workspaceId}', '${ownerId}', 'active');
		`);
  });

  afterAll(async () => {
    expect(outbound).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    await client.close();
  });

  it("keeps default Provisioning HTTP admission unavailable and makes no outbound call", async () => {
    const before = await persistedCounts();
    vi.mocked(requireActor).mockResolvedValue(authenticatedActor);
    vi.mocked(withWorkspaceMutation).mockImplementation(
      async (_actor, requestedWorkspaceId, _role, run) =>
        run({} as AppTx, {
          workspaceId: requestedWorkspaceId as never,
          actor: authenticatedActor,
          role: "owner",
        }),
    );
    const response = await getProvisioningHandlers().createOrder(
      new Request(`http://127.0.0.1/api/provisioning/${workspaceId}/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "default-http-admission-unavailable",
        },
        body: JSON.stringify({
          offerId: "70000000-0000-4000-8000-000000000001",
          offerVersion: 1,
          quotedPriceMinor: 12500,
          currency: "USD",
          quantity: 1,
        }),
      }),
      workspaceId,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "PROVIDER_UNAVAILABLE" },
    });
    expect(outbound).not.toHaveBeenCalled();
    expect(await persistedCounts()).toEqual(before);
  });

  it("commits the verified tuple, intent, and checkout outbox on the caller transaction", async () => {
    actorId = ownerId;
    await expect(reserve()).resolves.toMatchObject({
      operationId,
      workspaceId,
      orderId,
      amountMinor: "12500",
      currency: "USD",
      replay: false,
    });
    const payments = await client.query(
      "select operation_id, initiator_user_id, order_id, amount_minor::text from billing_purchase_payments",
    );
    const outbox = await client.query(
      "select kind, effect_key, payload from billing_provider_outbox",
    );
    const orders = await client.query(
      "select id, workspace_id, creator_actor_id from provisioning_orders where id=$1",
      [orderId],
    );
    const checkoutOperations = await client.query(
      "select operation_id, workspace_id, order_id, kind, provider_namespace from provisioning_operations where operation_id=$1",
      [operationId],
    );
    expect(rows(orders)).toHaveLength(1);
    expect(rows(orders)[0]).toMatchObject({
      id: orderId,
      workspace_id: workspaceId,
      creator_actor_id: ownerId,
    });
    expect(rows(checkoutOperations)).toHaveLength(1);
    expect(rows(checkoutOperations)[0]).toMatchObject({
      operation_id: operationId,
      workspace_id: workspaceId,
      order_id: orderId,
      kind: "checkout",
      provider_namespace: "purchase-payment",
    });
    expect(rows(payments)).toHaveLength(1);
    expect(rows(payments)[0]).toMatchObject({
      operation_id: operationId,
      initiator_user_id: ownerId,
      order_id: orderId,
      amount_minor: "12500",
    });
    expect(rows(outbox)).toHaveLength(1);
    expect(rows(outbox)[0]).toMatchObject({
      kind: "purchase_checkout_create",
      effect_key: `purchase:${operationId}`,
    });
  });

  it("replays the same persisted tuple without creating another payment or outbox row", async () => {
    actorId = ownerId;
    await expect(reserve()).resolves.toMatchObject({ replay: true });
    const payments = await client.query(
      "select id from billing_purchase_payments",
    );
    const outbox = await client.query("select id from billing_provider_outbox");
    expect(rows(payments)).toHaveLength(1);
    expect(rows(outbox)).toHaveLength(1);
  });

  it("rolls back both staged Billing rows when caller work fails after reservation", async () => {
    actorId = ownerId;
    const before = await persistedCounts();
    const rollbackBinding = {
      ...binding,
      operationId: rollbackOperationId,
      orderId: rollbackOrderId,
    };
    await expect(
      db.transaction(async (rawTx) => {
        const tx = adaptPgliteAppTx(rawTx as unknown as AppTx);
        await stageOrderAndCheckout(tx, rollbackBinding);
        await billing.reservePurchaseIntentOnAppTx(
          tx,
          { kind: "identity", actor: authenticatedActor, workspaceId },
          rollbackBinding,
          authority,
        );
        throw new Error(
          "injected failure after staged order and Billing reservation",
        );
      }),
    ).rejects.toThrow("injected failure");
    expect(await persistedCounts()).toEqual(before);
  });

  it("rejects nonowners and authenticated actor changes before financial writes", async () => {
    const before = await persistedCounts();
    actorId = memberId;
    await expect(reserve(memberId)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    actorId = memberId;
    await expect(reserve(ownerId)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "UNAUTHENTICATED",
    );
    actorId = ownerId;
    expect(await persistedCounts()).toEqual(before);
  });

  it("rejects a missing or stale owner funding link before writing", async () => {
    actorId = ownerId;
    const before = await persistedCounts();
    await client.query("delete from billing_workspace_links where id=$1", [
      linkId,
    ]);
    await expect(reserve()).rejects.toThrow();
    await client.query(
      "insert into billing_workspace_links (id,account_id,workspace_id,ownership_version,state) values ($1,$2,$3,$4,'active')",
      [linkId, accountId, workspaceId, memberId],
    );
    await expect(reserve()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError &&
        error.code === "CONFIGURATION_UNAVAILABLE",
    );
    await client.query(
      "update billing_workspace_links set ownership_version=$1 where id=$2",
      [ownerId, linkId],
    );
    await expect(reserve()).resolves.toMatchObject({ replay: true });
    expect(await persistedCounts()).toEqual(before);
  });

  it("rejects missing membership and foreign workspace/order/checkout bindings without effects", async () => {
    actorId = ownerId;
    const foreignOrderId = "60000000-0000-4000-8000-000000000004";
    const foreignOperationId = stableOperationId(
      `purchase-payment:${foreignOrderId}`,
    );
    const foreignTuple = {
      ...binding,
      workspaceId: foreignWorkspaceId,
      orderId: foreignOrderId,
      operationId: foreignOperationId,
    };
    await db.transaction(async (rawTx) =>
      stageOrderAndCheckout(
        adaptPgliteAppTx(rawTx as unknown as AppTx),
        foreignTuple,
      ),
    );
    const before = await persistedCounts();
    await client.query("delete from identity_memberships where id=$1", [
      ownerMembershipId,
    ]);
    await expect(reserve()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    await client.query(
      "insert into identity_memberships (id,workspace_id,user_id) values ($1,$2,$3)",
      [ownerMembershipId, workspaceId, ownerId],
    );
    await expect(reserve()).resolves.toMatchObject({ replay: true });

    await expect(
      reserve(ownerId, { ...binding, workspaceId: foreignWorkspaceId }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    await expect(
      reserve(
        ownerId,
        {
          ...binding,
          orderId: foreignOrderId,
          operationId: foreignOperationId,
        },
        false,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    await expect(
      reserve(
        ownerId,
        {
          ...binding,
          operationId: "70000000-0000-4000-8000-000000000001",
        },
        false,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    expect(await persistedCounts()).toEqual(before);
  });

  it("rejects changed creator and malformed quote provenance without writes", async () => {
    actorId = ownerId;
    const before = await persistedCounts();
    await client.query(
      "update provisioning_orders set creator_actor_id=$1 where id=$2",
      [memberId, orderId],
    );
    await expect(reserve()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    await client.query(
      "update provisioning_orders set creator_actor_id=$1, quote_snapshot=$2::jsonb where id=$3",
      [
        ownerId,
        JSON.stringify({ priceMinor: "12500", currency: "USD" }),
        orderId,
      ],
    );
    await expect(reserve()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    expect(await persistedCounts()).toEqual(before);
    await client.query(
      "update provisioning_orders set creator_actor_id=$1, quote_snapshot=$2::jsonb where id=$3",
      [
        ownerId,
        JSON.stringify({ priceMinor: 12500, currency: "USD" }),
        orderId,
      ],
    );
    await expect(reserve()).resolves.toMatchObject({ replay: true });
    expect(await persistedCounts()).toEqual(before);
  });
});

const canonical = captureAllocation();
const nativeUrl =
  canonical ?? process.env.SLOWLANE_PURCHASE_ORDER_AUTHORITY_DATABASE_URL;
const nativeOid =
  process.env.SLOWLANE_PURCHASE_ORDER_AUTHORITY_EXPECTED_DATABASE_OID;
const nativeOptIn =
  process.env.SLOWLANE_PURCHASE_ORDER_AUTHORITY_NATIVE_OPT_IN ===
  "root-approved-local-only";
const nativeTargetName = "slowlane_test_order_authority_20261026";
const nativeMigrationFiles = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0004_intelligence.sql",
  "0005_planning.sql",
  "0006_creative.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
  "0011_provisioning.sql",
  "0012_billing_resource_allocation_workspace_id_unique.sql",
] as const;
const nativeMigrationHashes: Record<
  (typeof nativeMigrationFiles)[number],
  string
> = {
  "0000_create_users.sql":
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql":
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql":
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  "0003_brand.sql":
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  "0004_intelligence.sql":
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  "0005_planning.sql":
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  "0006_creative.sql":
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  "0007_publishing.sql":
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
  "0008_advertising.sql":
    "2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4",
  "0009_performance.sql":
    "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
  "0010_billing.sql":
    "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
  "0011_provisioning.sql":
    "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
  "0012_billing_resource_allocation_workspace_id_unique.sql":
    "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de",
};

describe.skipIf(!canonical && (!nativeUrl || !nativeOid || !nativeOptIn))(
  "guarded native purchase-order authority transactions",
  () => {
    let admin: ReturnType<typeof postgres> | undefined;
    let client: ReturnType<typeof postgres> | undefined;
    let racerOne: ReturnType<typeof postgres> | undefined;
    let racerTwo: ReturnType<typeof postgres> | undefined;
    let db: ReturnType<typeof drizzlePostgres<typeof schema>> | undefined;
    let raceDbOne:
      | ReturnType<typeof drizzlePostgres<typeof schema>>
      | undefined;
    let raceDbTwo:
      | ReturnType<typeof drizzlePostgres<typeof schema>>
      | undefined;
    let schemaOwned = false;
    let fixture: ResearchFixture | undefined;
    let testSchema = `order_authority_${crypto.randomUUID().replaceAll("-", "")}`;
    const nativeActor = { userId: ownerId } as Actor;
    let nativeActorId = ownerId;
    const authority = createBillingPurchaseOrderAuthority();
    const nativeOutbound = vi.fn(() => {
      throw new Error("Outbound calls are forbidden in the native fixture");
    });
    let nativeBilling:
      | ReturnType<typeof createBillingConsumerRuntime>
      | undefined;

    async function stageNativeOrderAndCheckout(
      tx: AppTx,
      tuple: PurchaseFixtureBinding,
      creatorId = ownerId,
    ) {
      const quoteSnapshot = JSON.stringify({
        supplierId: "authority-fixture-supplier",
        externalOfferId: "authority-fixture-offer",
        availabilityMode: "indicative",
        platform: "tiktok",
        attributes: {},
        priceMinor: 12500,
        currency: "USD",
        verifiedAt: "2026-10-26T00:00:00.000Z",
        validUntil: "2026-10-27T00:00:00.000Z",
        sourceEvidenceRef: "authority-fixture-catalog",
      });
      // A concurrent identical insert can hit either the primary key or
      // the workspace/semantic unique key. Check the entire staged binding
      // in a fresh statement before invoking Billing on the caller's tx.
      await tx.execute(sql`
        insert into provisioning_orders
          (id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot)
        values (${tuple.orderId},${tuple.workspaceId},${creatorId},${offerId},1,12500,'USD',${quoteSnapshot}::jsonb)
        on conflict do nothing
      `);
      await tx.execute(sql`
        insert into provisioning_operations
          (workspace_id,order_id,kind,operation_id,generation,provider_namespace,request_hash)
        values (${tuple.workspaceId},${tuple.orderId},'checkout',${tuple.operationId},1,'purchase-payment','authority-fixture-request')
        on conflict do nothing
      `);
      const [staged] = rows<{ matched: boolean }>(
        await tx.execute(sql`
        select exists (
          select 1 from provisioning_orders o
          join provisioning_operations op on op.workspace_id=o.workspace_id and op.order_id=o.id
          where o.id=${tuple.orderId} and o.workspace_id=${tuple.workspaceId}
            and o.creator_actor_id=${creatorId} and o.offer_id=${offerId} and o.offer_version=1
            and o.quote_price_minor=${tuple.amountMinor} and o.currency=${tuple.currency}
            and o.quote_snapshot=${quoteSnapshot}::jsonb
            and op.kind='checkout' and op.generation=1 and op.operation_id=${tuple.operationId}
            and op.provider_namespace='purchase-payment' and op.request_hash='authority-fixture-request'
        ) as matched
      `),
      );
      if (!staged?.matched)
        throw new Error(
          "Native staged checkout does not match the requested tuple",
        );
    }

    async function nativePersistedCounts() {
      if (!db) throw new Error("Guarded native client is not initialized");
      const nativeDatabase = db;
      const counts = await Promise.all(
        [
          "provisioning_orders",
          "provisioning_operations",
          "billing_purchase_payments",
          "billing_provider_outbox",
        ].map(async (table) => {
          const [row] = await nativeDatabase.execute(
            sql.raw(`select count(*)::int as count from ${table}`),
          );
          return row.count as number;
        }),
      );
      return {
        provisioning_orders: counts[0],
        provisioning_operations: counts[1],
        billing_purchase_payments: counts[2],
        billing_provider_outbox: counts[3],
      };
    }

    async function nativeReserve(
      tuple: PurchaseFixtureBinding = binding,
      database = db,
      beforeStage?: (tx: AppTx) => Promise<void>,
    ) {
      if (!database)
        throw new Error("Guarded native client is not initialized");
      if (!nativeBilling)
        throw new Error("Guarded native Billing runtime is not initialized");
      const billingRuntime = nativeBilling;
      return database.transaction(async (transaction) => {
        const tx = transaction as unknown as AppTx;
        if (beforeStage) await beforeStage(tx);
        await stageNativeOrderAndCheckout(tx, tuple);
        return billingRuntime.reservePurchaseIntentOnAppTx(
          tx,
          { kind: "identity", actor: nativeActor, workspaceId },
          tuple,
          authority,
        );
      });
    }

    beforeAll(async () => {
      vi.stubGlobal("fetch", nativeOutbound);
      if (!nativeUrl) throw new Error("No target for purchase-order authority");
      if (canonical) {
        fixture = await openResearchFixture(canonical);
        testSchema = fixture.namespace;
      } else {
        if (!nativeOid || !nativeOptIn)
          throw new Error("Root-approved native target variables are required");
        const parsed = new URL(nativeUrl);
        if (
          !["postgres:", "postgresql:"].includes(parsed.protocol) ||
          parsed.hostname !== "127.0.0.1" ||
          parsed.port !== "55432" ||
          parsed.pathname !== `/${nativeTargetName}` ||
          decodeURIComponent(parsed.username) !== "slowlane_test" ||
          parsed.password !== "" ||
          parsed.search ||
          parsed.hash ||
          !/^[1-9][0-9]*$/.test(nativeOid) ||
          !Number.isSafeInteger(Number(nativeOid))
        )
          throw new Error(
            "Native tests require the exact root-pinned loopback URL and OID",
          );

        admin = postgres(nativeUrl, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: {
            application_name: "purchase-order-authority-preflight",
            statement_timeout: 10_000,
            lock_timeout: 5_000,
          },
          onnotice: () => {},
        });
        const [target] = await admin`
				select current_database() as database_name,
					d.oid::text as database_oid,
					session_user as session_user,
					current_user as current_user,
					pg_get_userbyid(d.datdba) as database_owner,
					current_setting('server_version_num')::int as version_num
				from pg_database d where d.datname=current_database()
			`;
        if (
          target?.database_name !== nativeTargetName ||
          target.database_oid !== nativeOid ||
          target.session_user !== "slowlane_test" ||
          target.current_user !== "slowlane_test" ||
          target.database_owner !== "slowlane_test" ||
          target.version_num !== 180006
        )
          throw new Error(
            "Native database identity, owner, role, OID, or PostgreSQL 18.6 changed",
          );

        await admin.unsafe(`create schema "${testSchema}"`);
        schemaOwned = true;
      }
      client = postgres(nativeUrl, {
        max: 4,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: testSchema,
          application_name: `purchase-order-authority-${testSchema.slice(-12)}`,
          statement_timeout: 15_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      });
      db = drizzlePostgres(client, { schema });
      const nativeDatabase = db;
      if (!nativeDatabase)
        throw new Error("Guarded native client is not initialized");
      const nativeIdentity = createBillingIdentityRuntime({
        database: () => nativeDatabase as unknown as AppDb,
        actor: async () => ({ userId: nativeActorId }) as Actor,
        effects: {
          runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
        },
      });
      nativeBilling = createBillingConsumerRuntime({
        identity: nativeIdentity.consumer,
      });
      if (!fixture)
        for (const migrationFile of nativeMigrationFiles) {
          const canonicalMigration = await readFile(
            new URL(`../../../../drizzle/${migrationFile}`, import.meta.url),
            "utf8",
          );
          const canonicalHash = createHash("sha256")
            .update(canonicalMigration)
            .digest("hex");
          if (canonicalHash !== nativeMigrationHashes[migrationFile])
            throw new Error(
              `Canonical fixture migration changed: ${migrationFile}`,
            );
          let migration = canonicalMigration;
          if (migrationFile === "0002_identity_foundation.sql")
            migration = migration.replaceAll('"public".', `"${testSchema}".`);
          for (const statement of migration
            .split(/-->\s*statement-breakpoint/g)
            .map((part) => part.trim())
            .filter(Boolean))
            await client.unsafe(statement);
        }
      const [session] = await client`SELECT current_schema() AS namespace`;
      expect(session.namespace).toBe(testSchema);
      await client.begin(async (seed) => {
        await seed`
          insert into users (id,email,clerk_user_id)
          values (${ownerId},'purchase-order-owner@example.invalid','purchase-order-owner')
        `;
        await seed`
          insert into users (id,email,clerk_user_id)
          values (${memberId},'purchase-order-member@example.invalid','purchase-order-member')
        `;
        await seed`
          insert into identity_workspaces (id,name,owner_user_id)
          values (${workspaceId},'Purchase authority fixture',${ownerId})
        `;
        await seed`
          insert into identity_memberships (id,workspace_id,user_id)
          values (${ownerMembershipId},${workspaceId},${ownerId}),
            (${memberMembershipId},${workspaceId},${memberId})
        `;
        await seed`
          insert into billing_accounts (id,owner_actor_id)
          values (${accountId},${ownerId})
        `;
        await seed`
          insert into billing_workspace_links (id,account_id,workspace_id,ownership_version,state)
          values (${linkId},${accountId},${workspaceId},${ownerId},'active')
        `;
        await seed`
          insert into provisioning_offers
            (id,supplier_id,external_offer_id,platform,version,attributes,price_minor,currency,
              available_count,verified_at,valid_until,active,source_evidence_ref,availability_mode)
          values (${offerId},'authority-fixture-supplier','authority-fixture-offer','tiktok',1,
            '{}'::jsonb,12500,'USD',1,'2026-10-26T00:00:00Z','2026-10-27T00:00:00Z',true,
            'authority-fixture-catalog','indicative')
        `;
      });
      const [settings] = await client`
				select current_setting('statement_timeout') as statement_timeout,
					current_setting('lock_timeout') as lock_timeout
			`;
      expect(settings.statement_timeout).toBe("15s");
      expect(settings.lock_timeout).toBe("5s");

      const raceOptions = {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: testSchema,
          application_name: `purchase-authority-race-${testSchema.slice(-10)}`,
          statement_timeout: 15_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      } as const;
      racerOne = postgres(nativeUrl, {
        ...raceOptions,
        connection: {
          ...raceOptions.connection,
          application_name: `${raceOptions.connection.application_name}-one`,
        },
      });
      racerTwo = postgres(nativeUrl, {
        ...raceOptions,
        connection: {
          ...raceOptions.connection,
          application_name: `${raceOptions.connection.application_name}-two`,
        },
      });
      raceDbOne = drizzlePostgres(racerOne, { schema });
      raceDbTwo = drizzlePostgres(racerTwo, { schema });
    }, 120_000);

    afterAll(async () => {
      const cleanupErrors: unknown[] = [];
      try {
        expect(nativeOutbound).not.toHaveBeenCalled();
      } catch (error) {
        cleanupErrors.push(error);
      } finally {
        vi.unstubAllGlobals();
        for (const close of [
          async () => {
            if (racerOne) await racerOne.end({ timeout: 5 });
          },
          async () => {
            if (racerTwo) await racerTwo.end({ timeout: 5 });
          },
          async () => {
            if (client) await client.end({ timeout: 5 });
          },
          async () => {
            if (admin && schemaOwned)
              await admin.unsafe(
                `drop schema if exists "${testSchema}" cascade`,
              );
          },
          async () => {
            await fixture?.close();
            if (admin) await admin.end({ timeout: 5 });
          },
        ]) {
          try {
            await close();
          } catch (error) {
            cleanupErrors.push(error);
          }
        }
      }
      if (cleanupErrors.length === 1) throw cleanupErrors[0];
      if (cleanupErrors.length > 1)
        throw new AggregateError(
          cleanupErrors,
          "Native purchase authority assertion or cleanup failed",
        );
    });

    it("commits, replays, rolls back, and serializes same-key reservations", async () => {
      nativeActorId = ownerId;
      if (!db) throw new Error("Guarded native client is not initialized");
      const nativeClient = client;
      if (!nativeClient)
        throw new Error("Guarded native client is not initialized");
      if (!raceDbOne || !raceDbTwo)
        throw new Error(
          "Independent native racer sessions are not initialized",
        );

      const beforeRace = await nativePersistedCounts();
      expect(beforeRace).toEqual({
        provisioning_orders: 0,
        provisioning_operations: 0,
        billing_purchase_payments: 0,
        billing_provider_outbox: 0,
      });
      const raceTuple = {
        ...binding,
        operationId: raceOperationId,
        orderId: raceOrderId,
      };
      const pids: number[] = [];
      let arrivals = 0;
      let releaseBarrier!: () => void;
      let bothReady!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        bothReady = resolve;
      });
      const waitBeforeStaging = async (tx: AppTx) => {
        const [session] = rows<{ backend_pid: number; namespace: string }>(
          await tx.execute(
            sql`select pg_backend_pid()::int as backend_pid, current_schema() as namespace`,
          ),
        );
        if (!session)
          throw new Error("Could not identify native racer session");
        expect(session.namespace).toBe(testSchema);
        pids.push(session.backend_pid);
        arrivals += 1;
        if (arrivals === 2) bothReady();
        await barrier;
      };
      const first = nativeReserve(raceTuple, raceDbOne, waitBeforeStaging);
      const second = nativeReserve(raceTuple, raceDbTwo, waitBeforeStaging);
      const results = Promise.all([first, second]);
      try {
        await Promise.race([ready, results]);
        expect(new Set(pids).size).toBe(2);
        expect(await nativePersistedCounts()).toEqual(beforeRace);
      } finally {
        releaseBarrier();
        await Promise.allSettled([first, second]);
      }
      const raceResults = await results;
      expect(raceResults.map((result) => result.replay).sort()).toEqual([
        false,
        true,
      ]);
      expect(await nativePersistedCounts()).toEqual({
        provisioning_orders: 1,
        provisioning_operations: 1,
        billing_purchase_payments: 1,
        billing_provider_outbox: 1,
      });

      await expect(nativeReserve()).resolves.toMatchObject({ replay: false });
      await expect(nativeReserve()).resolves.toMatchObject({ replay: true });
      const beforeRollback = await nativePersistedCounts();
      await expect(
        nativeReserve({ ...binding, operationId: raceOperationId }),
      ).rejects.toThrow("Native staged checkout does not match");
      expect(await nativePersistedCounts()).toEqual(beforeRollback);
      const billingRuntime = nativeBilling;
      if (!billingRuntime)
        throw new Error("Guarded native Billing runtime is not initialized");
      const rollbackTuple = {
        ...binding,
        operationId: rollbackOperationId,
        orderId: rollbackOrderId,
      };
      await expect(
        db.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await stageNativeOrderAndCheckout(appTx, rollbackTuple);
          await billingRuntime.reservePurchaseIntentOnAppTx(
            appTx,
            { kind: "identity", actor: nativeActor, workspaceId },
            rollbackTuple,
            authority,
          );
          throw new Error(
            "injected failure after staged order and Billing reservation",
          );
        }),
      ).rejects.toThrow("injected failure");
      expect(await nativePersistedCounts()).toEqual(beforeRollback);
    }, 30_000);
  },
);
