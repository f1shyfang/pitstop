import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/provisioning/[workspaceId]/orders/route";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as appSchema from "@/lib/db/schema";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createBillingPurchaseOrderAuthority } from "../adapters/purchase-order-authority";
import { createOrderOnAppTx } from "../application/create-order";
import type { PurchaseAdmissionPort } from "../application/ports";
import {
  canonicalRequestHash,
  stableOperationId,
} from "../application/validation";
import { createDrizzleProvisioningRepository } from "../infrastructure/drizzle-provisioning-repository";

const fixture = vi.hoisted(() => ({
  database: null as unknown,
  actor: null as unknown,
  supplierReady: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, getDb: () => fixture.database };
});
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => fixture.actor,
}));
vi.mock("@/modules/provisioning/adapters/supplier", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/modules/provisioning/adapters/supplier")
    >();
  return {
    ...actual,
    supplierFromEnvironment: () => {
      if (!fixture.supplierReady)
        throw new Error("supplier unavailable in replay fixture");
      return {
        isConfigured: () => true,
        listOffers: async () => [],
        submitOrder: async () => {
          throw new Error("supplier transport must not run");
        },
        cancelOrder: async () => {
          throw new Error("supplier transport must not run");
        },
        lookup: async () => {
          throw new Error("supplier transport must not run");
        },
      };
    },
  };
});

const ownerId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const offerId = "30000000-0000-4000-8000-000000000001";
const membershipId = "40000000-0000-4000-8000-000000000001";
const accountId = "50000000-0000-4000-8000-000000000001";
const linkId = "50000000-0000-4000-8000-000000000002";
const key = "committed-before-outage";
const body = {
  offerId,
  offerVersion: 3,
  quotedPriceMinor: 4250,
  currency: "USD",
  quantity: 1 as const,
};
const actor = {
  userId: ownerId,
  clerkUserId: "clerk-owner",
  sessionId: "session-owner",
} as Actor;

function adaptPgliteAppTx(tx: AppTx): AppTx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "execute")
        return async (query: Parameters<AppTx["execute"]>[0]) => {
          const result = await target.execute(query);
          return Array.isArray(result)
            ? result
            : ((result as { rows?: unknown[] }).rows ?? []);
        };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("default Provisioning route atomic admission composition", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema: appSchema });
  const repository = createDrizzleProvisioningRepository(
    db as unknown as AppDb,
  );
  let seededOfferId = "";

  beforeAll(async () => {
    fixture.database = db;
    fixture.actor = actor;
    fixture.supplierReady = false;
    process.env.APP_ORIGIN = "https://app.example";
    await client.exec(`
      create table users (id uuid primary key, email text not null unique);
      create table identity_workspaces (
        id uuid primary key, name varchar(80) not null, owner_user_id uuid not null references users(id)
      );
      create table identity_memberships (
        id uuid primary key, workspace_id uuid not null references identity_workspaces(id),
        user_id uuid not null references users(id), joined_at timestamptz not null default now(),
        unique(workspace_id,user_id)
      );
      create table identity_audit_events (
        id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
        actor_user_id uuid, actor_kind varchar(8) not null, action varchar(100) not null,
        target_type varchar(40) not null, target_id varchar(120) not null,
        metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
      );
    `);
    const billingMigration = await readFile(
      new URL("../../../../drizzle/0010_billing.sql", import.meta.url),
      "utf8",
    );
    await client.exec(billingMigration);
    const migration = await readFile(
      new URL("../../../../drizzle/0011_provisioning.sql", import.meta.url),
      "utf8",
    );
    await client.exec(migration);
    await client.query(
      "insert into users(id,email) values ($1,'owner@example.invalid')",
      [ownerId],
    );
    await client.query(
      "insert into identity_workspaces(id,name,owner_user_id) values ($1,'Replay workspace',$2)",
      [workspaceId, ownerId],
    );
    await client.query(
      "insert into identity_memberships(id,workspace_id,user_id) values ($1,$2,$3)",
      [membershipId, workspaceId, ownerId],
    );
    await client.query(
      "insert into billing_accounts(id,owner_actor_id) values ($1,$2)",
      [accountId, ownerId],
    );
    await client.query(
      "insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values ($1,$2,$3,$4,'active')",
      [linkId, accountId, workspaceId, ownerId],
    );
  });

  afterAll(async () => {
    fixture.database = null;
    fixture.actor = null;
    fixture.supplierReady = false;
    await client.close();
  });

  it("runs the real POST/default runtime and replays during supplier and entitlement outages", async () => {
    const [offer] = await repository.synchronizeSupplierOffers({
      supplierId: "supplier-not-configured",
      offers: [
        {
          externalOfferId: "external-offer-1",
          platform: "tiktok",
          version: body.offerVersion,
          attributes: { region: "US" },
          priceMinor: body.quotedPriceMinor,
          currency: body.currency,
          availableCount: 1,
          verifiedAt: new Date(Date.now() - 1_000).toISOString(),
          validUntil: new Date(Date.now() + 60_000).toISOString(),
          availability: "indicative",
          sourceEvidenceRef: "fixture-catalog-evidence",
        },
      ],
    });
    if (!offer) throw new Error("fixture offer was not persisted");
    seededOfferId = offer.id;
    const replayBody = { ...body, offerId: offer.id };

    const orderId = stableOperationId(`${workspaceId}:${ownerId}:order:${key}`);
    await db.transaction((tx) =>
      createOrderOnAppTx(tx as unknown as AppTx, repository, {
        actor: { actorId: ownerId, workspaceId, role: "owner" },
        identityActor: actor,
        orderId,
        operationId: stableOperationId(`supplier-submit:${orderId}`),
        billingOperationId: stableOperationId(`purchase-payment:${orderId}`),
        offerId: offer.id,
        offerVersion: body.offerVersion,
        quotedPriceMinor: body.quotedPriceMinor,
        currency: body.currency,
        idempotencyKey: key,
        requestHash: canonicalRequestHash("create_order", replayBody),
        supplierReady: () => true,
        supplierId: "supplier-not-configured",
        purchaseAdmission: {
          supportsAtomicIntent: true,
          resolveSupplierPolicyOnAppTx: async () => ({
            policyVersion: "fixture-supplier-v1",
            decision: "allowed",
            reason: "fixture-only",
          }),
          resolveEntitlementOnAppTx: async () => ({
            policyVersion: "fixture-approved-v1",
            decision: "allowed",
            reason: "fixture-only",
          }),
          resolveCurrencyOnAppTx: async () => ({
            policyVersion: "fixture-currency-v1",
            decision: "allowed",
            reason: "fixture-only",
          }),
          reservePurchaseIntentOnAppTx: async () => undefined,
        },
      }),
    );

    const response = await POST(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify(replayBody),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { id: orderId, replayed: true, payment: "pending" },
    });
    const counts = await client.query(
      `select
        (select count(*)::int from provisioning_orders where workspace_id=$1) as orders,
        (select count(*)::int from provisioning_requests where workspace_id=$1) as requests,
        (select count(*)::int from billing_purchase_payments where workspace_id::text=$1::text) as payments`,
      [workspaceId],
    );
    expect(counts.rows[0]).toMatchObject({
      orders: 1,
      requests: 1,
      payments: 0,
    });

    const changedResponse = await POST(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify({ ...replayBody, quotedPriceMinor: 5000 }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(changedResponse.status).toBe(409);
    expect(await changedResponse.json()).toMatchObject({
      error: { code: "CONFLICT" },
    });

    fixture.supplierReady = true;
    const unavailableBefore = await client.query(
      `select
        (select count(*)::int from provisioning_orders) as orders,
        (select count(*)::int from provisioning_requests) as requests,
        (select count(*)::int from billing_purchase_payments) as payments`,
    );
    const newOrderResponse = await POST(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": "new-order-without-entitlement-map",
          },
          body: JSON.stringify(replayBody),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(newOrderResponse.status).toBe(503);
    expect(await newOrderResponse.json()).toMatchObject({
      error: { code: "PROVIDER_UNAVAILABLE" },
    });
    const unavailableAfter = await client.query(
      `select
        (select count(*)::int from provisioning_orders) as orders,
        (select count(*)::int from provisioning_requests) as requests,
        (select count(*)::int from billing_purchase_payments) as payments`,
    );
    expect(unavailableAfter.rows).toEqual(unavailableBefore.rows);
    fixture.supplierReady = false;

    await client.query(
      "delete from identity_memberships where workspace_id=$1 and user_id=$2",
      [workspaceId, ownerId],
    );
    const removedOwnerResponse = await POST(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify(replayBody),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(removedOwnerResponse.status).toBe(404);
  });

  it("writes the real Billing intent and both outboxes on the exact Provisioning AppTx, and rolls them all back together", async () => {
    await client.query(
      "insert into identity_memberships(id,workspace_id,user_id) values ($1,$2,$3) on conflict (workspace_id,user_id) do nothing",
      [membershipId, workspaceId, ownerId],
    );
    const identity = createBillingIdentityRuntime({
      database: () => db as unknown as AppDb,
      actor: async () => actor,
      effects: {
        runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
      },
    });
    const billing = createBillingConsumerRuntime({
      identity: identity.consumer,
    });
    const authority = createBillingPurchaseOrderAuthority();
    let entitlementTx: AppTx | undefined;
    let producerTx: AppTx | undefined;
    const admission: PurchaseAdmissionPort = {
      supportsAtomicIntent: true,
      resolveSupplierPolicyOnAppTx: async () => ({
        policyVersion: "fixture-supplier-v1",
        decision: "allowed",
        reason: "explicit-fixture-supplier-policy",
      }),
      resolveEntitlementOnAppTx: async (tx) => {
        entitlementTx = tx;
        return {
          policyVersion: "fixture-approved-purchase-v1",
          decision: "allowed",
          reason: "explicit-fixture-policy",
        };
      },
      resolveCurrencyOnAppTx: async () => ({
        policyVersion: "fixture-currency-v1",
        decision: "allowed",
        reason: "explicit-fixture-currency-policy",
      }),
      reservePurchaseIntentOnAppTx: async ({ tx, actor: owner, binding }) => {
        producerTx = tx;
        return billing.reservePurchaseIntentOnAppTx(
          tx,
          { kind: "identity", actor: owner, workspaceId: binding.workspaceId },
          binding,
          authority,
        );
      },
    };
    const atomicKey = "real-atomic-intent";
    if (!seededOfferId) throw new Error("fixture offer missing");
    const atomicBody = { ...body, offerId: seededOfferId };
    const orderId = stableOperationId(
      `${workspaceId}:${ownerId}:order:${atomicKey}`,
    );
    const command = {
      actor: { actorId: ownerId, workspaceId, role: "owner" as const },
      identityActor: actor,
      orderId,
      operationId: stableOperationId(`supplier-submit:${orderId}`),
      billingOperationId: stableOperationId(`purchase-payment:${orderId}`),
      offerId: seededOfferId,
      offerVersion: body.offerVersion,
      quotedPriceMinor: body.quotedPriceMinor,
      currency: body.currency,
      idempotencyKey: atomicKey,
      requestHash: canonicalRequestHash("create_order", atomicBody),
      supplierReady: () => true,
      supplierId: "supplier-not-configured",
      purchaseAdmission: admission,
    };
    const excludedKey = "purchase-entitlement-excluded";
    const excludedOrderId = stableOperationId(
      `${workspaceId}:${ownerId}:order:${excludedKey}`,
    );
    const excludedCommand = {
      ...command,
      orderId: excludedOrderId,
      operationId: stableOperationId(`supplier-submit:${excludedOrderId}`),
      billingOperationId: stableOperationId(
        `purchase-payment:${excludedOrderId}`,
      ),
      idempotencyKey: excludedKey,
      purchaseAdmission: {
        ...admission,
        resolveEntitlementOnAppTx: async () => ({
          policyVersion: "fixture-excluded-v1",
          decision: "denied" as const,
          reason: "explicitly_excluded_fixture_plan",
        }),
      },
    };
    await expect(
      db.transaction((rawTx) => {
        const tx = adaptPgliteAppTx(rawTx as unknown as AppTx);
        return createOrderOnAppTx(tx, repository, excludedCommand);
      }),
    ).rejects.toMatchObject({ status: 403 });
    const excludedCounts = await client.query(
      `select
        (select count(*)::int from provisioning_orders where id=$1) as orders,
        (select count(*)::int from provisioning_requests where client_key=$2) as requests,
        (select count(*)::int from billing_purchase_payments where order_id=$1) as payments`,
      [excludedOrderId, excludedKey],
    );
    expect(excludedCounts.rows[0]).toMatchObject({
      orders: 0,
      requests: 0,
      payments: 0,
    });

    let transactionOwnerTx: AppTx | undefined;
    const created = await db.transaction((rawTx) => {
      const tx = adaptPgliteAppTx(rawTx as unknown as AppTx);
      transactionOwnerTx = tx;
      return createOrderOnAppTx(tx, repository, command);
    });

    expect(created.replayed).toBe(false);
    expect(entitlementTx).toBe(transactionOwnerTx);
    expect(entitlementTx).toBe(producerTx);
    const payments = await client.query(
      "select operation_id,workspace_id,initiator_user_id,order_id,amount_minor::text,state from billing_purchase_payments where order_id=$1",
      [orderId],
    );
    const billingOutbox = await client.query(
      "select kind,effect_key from billing_provider_outbox where effect_key=$1",
      [`purchase:${command.billingOperationId}`],
    );
    const provisioningOutbox = await client.query(
      "select topic from provisioning_outbox where order_id=$1",
      [orderId],
    );
    expect(payments.rows).toMatchObject([
      {
        operation_id: command.billingOperationId,
        workspace_id: workspaceId,
        initiator_user_id: ownerId,
        order_id: orderId,
        amount_minor: "4250",
        state: "pending",
      },
    ]);
    expect(billingOutbox.rows).toMatchObject([
      {
        kind: "purchase_checkout_create",
        effect_key: `purchase:${command.billingOperationId}`,
      },
    ]);
    expect(provisioningOutbox.rows).toMatchObject([
      { topic: "provisioning.payment.reserve" },
    ]);

    const rollbackKey = "real-atomic-intent-rollback";
    const rollbackOrderId = stableOperationId(
      `${workspaceId}:${ownerId}:order:${rollbackKey}`,
    );
    const rollbackAdmission: PurchaseAdmissionPort = {
      ...admission,
      reservePurchaseIntentOnAppTx: async ({ tx, actor: owner, binding }) => {
        await billing.reservePurchaseIntentOnAppTx(
          tx,
          {
            kind: "identity",
            actor: owner,
            workspaceId: binding.workspaceId,
          },
          binding,
          authority,
        );
        throw new Error("injected after Billing intent and outbox writes");
      },
    };
    const rollbackCommand = {
      ...command,
      orderId: rollbackOrderId,
      operationId: stableOperationId(`supplier-submit:${rollbackOrderId}`),
      billingOperationId: stableOperationId(
        `purchase-payment:${rollbackOrderId}`,
      ),
      idempotencyKey: rollbackKey,
      requestHash: canonicalRequestHash("create_order", atomicBody),
      purchaseAdmission: rollbackAdmission,
    };
    await expect(
      db.transaction((rawTx) => {
        const tx = adaptPgliteAppTx(rawTx as unknown as AppTx);
        return createOrderOnAppTx(tx, repository, rollbackCommand);
      }),
    ).rejects.toThrow("injected after Billing intent");
    const rolledBack = await client.query(
      `select
        (select count(*)::int from provisioning_orders where id=$1) as orders,
        (select count(*)::int from provisioning_requests where client_key=$2) as requests,
        (select count(*)::int from billing_purchase_payments where order_id=$1) as payments,
        (select count(*)::int from billing_provider_outbox where effect_key=$3) as billing_outbox,
        (select count(*)::int from provisioning_outbox where order_id=$1) as provisioning_outbox`,
      [
        rollbackOrderId,
        rollbackKey,
        `purchase:${rollbackCommand.billingOperationId}`,
      ],
    );
    expect(rolledBack.rows[0]).toMatchObject({
      orders: 0,
      requests: 0,
      payments: 0,
      billing_outbox: 0,
      provisioning_outbox: 0,
    });
  });
});
