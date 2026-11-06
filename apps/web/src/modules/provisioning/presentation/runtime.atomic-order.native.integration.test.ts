import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/provisioning/[workspaceId]/orders/route";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as appSchema from "@/lib/db/schema";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createBillingPurchaseOrderAuthority } from "../adapters/purchase-order-authority";
import type { PurchaseAdmissionPort } from "../application/ports";
import {
  canonicalRequestHash,
  stableOperationId,
} from "../application/validation";
import { createDrizzleProvisioningRepository } from "../infrastructure/drizzle-provisioning-repository";

const fixture = vi.hoisted(() => ({
  database: null as unknown,
  actor: null as unknown,
  supplierReady: true,
  policyDecision: "allowed" as "allowed" | "unavailable",
  supplierId: "atomic-approved-supplier",
}));
const actorStorage = new AsyncLocalStorage<Actor>();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, getDb: () => fixture.database };
});
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => actorStorage.getStore() ?? fixture.actor,
}));
vi.mock("@/modules/provisioning/adapters/supplier", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/modules/provisioning/adapters/supplier")
    >();
  return {
    ...actual,
    supplierFromEnvironment: () => {
      if (!fixture.supplierReady) throw new Error("supplier is unavailable");
      return {
        isConfigured: () => true,
        listOffers: async () => [],
        submitOrder: async () => {
          throw new Error("admission must not call supplier transport");
        },
        cancelOrder: async () => {
          throw new Error("admission must not call supplier transport");
        },
        lookup: async () => {
          throw new Error("admission must not call supplier transport");
        },
      };
    },
  };
});
vi.mock("./purchase-admission-policy", () => ({
  unavailablePurchaseAdmissionPolicy: () => ({
    resolveSupplierPolicyOnAppTx: async (_tx: unknown, supplierId: string) =>
      supplierId === fixture.supplierId && fixture.policyDecision === "allowed"
        ? {
            policyVersion: "native-fixture-supplier-v1",
            decision: "allowed",
            reason: "isolated-native-test-policy",
          }
        : {
            policyVersion: "native-fixture-supplier-unavailable-v1",
            decision: "unavailable",
            reason: "test-policy-boundary-disabled",
          },
    resolveEntitlementOnAppTx: async () =>
      fixture.policyDecision === "allowed"
        ? {
            policyVersion: "native-fixture-entitlement-v1",
            decision: "allowed",
            reason: "isolated-native-test-policy",
          }
        : {
            policyVersion: "native-fixture-entitlement-unavailable-v1",
            decision: "unavailable",
            reason: "test-policy-boundary-disabled",
          },
    resolveCurrencyOnAppTx: async () =>
      fixture.policyDecision === "allowed"
        ? {
            policyVersion: "native-fixture-currency-v1",
            decision: "allowed",
            reason: "isolated-native-test-policy",
          }
        : {
            policyVersion: "native-fixture-currency-unavailable-v1",
            decision: "unavailable",
            reason: "test-policy-boundary-disabled",
          },
  }),
}));

const databaseUrl = process.env.TEST_DATABASE_URL;
const nativeAllowed = (() => {
  if (!databaseUrl) return false;
  try {
    const url = new URL(databaseUrl);
    return (
      ["localhost", "127.0.0.1", "::1"].includes(url.hostname) &&
      (url.pathname === "/backend_reschedule" ||
        /test|slowlane|provision/i.test(url.pathname))
    );
  } catch {
    return false;
  }
})();

const ownerId = "61000000-0000-4000-8000-000000000001";
const workspaceId = "62000000-0000-4000-8000-000000000001";
const membershipId = "63000000-0000-4000-8000-000000000001";
const billingAccountId = "64000000-0000-4000-8000-000000000001";
const billingLinkId = "65000000-0000-4000-8000-000000000001";
const secondOwnerId = "61000000-0000-4000-8000-000000000002";
const secondWorkspaceId = "62000000-0000-4000-8000-000000000002";
const secondMembershipId = "63000000-0000-4000-8000-000000000002";
const secondBillingAccountId = "64000000-0000-4000-8000-000000000002";
const secondBillingLinkId = "65000000-0000-4000-8000-000000000002";
const owner = {
  userId: ownerId,
  clerkUserId: "native-owner",
  sessionId: "native-session",
} as Actor;
const secondOwner = {
  userId: secondOwnerId,
  clerkUserId: "native-owner-2",
  sessionId: "native-session-2",
} as Actor;
const body = {
  offerId: "66000000-0000-4000-8000-000000000001",
  offerVersion: 1,
  quotedPriceMinor: 4250,
  currency: "USD",
  quantity: 1,
};

describe.skipIf(!nativeAllowed)(
  "native default Provisioning route admission",
  () => {
    const schemaName = `provisioning_atomic_${crypto.randomUUID().replaceAll("-", "")}`;
    const client = postgres(databaseUrl!, { max: 1 });
    let offerId = "";

    beforeAll(async () => {
      await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
      await client.unsafe(`SET search_path TO "${schemaName}"`);
      await client.unsafe(`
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
      const provisioningMigration = await readFile(
        new URL("../../../../drizzle/0011_provisioning.sql", import.meta.url),
        "utf8",
      );
      await client.unsafe(billingMigration);
      await client.unsafe(provisioningMigration);
      await client.unsafe(
        `insert into users(id,email) values ('${ownerId}','native-owner@example.invalid');
       insert into identity_workspaces(id,name,owner_user_id) values ('${workspaceId}','Native atomic workspace','${ownerId}');
       insert into identity_memberships(id,workspace_id,user_id) values ('${membershipId}','${workspaceId}','${ownerId}');
       insert into billing_accounts(id,owner_actor_id) values ('${billingAccountId}','${ownerId}');
       insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values ('${billingLinkId}','${billingAccountId}','${workspaceId}','${ownerId}','active');
       insert into users(id,email) values ('${secondOwnerId}','native-owner-2@example.invalid');
       insert into identity_workspaces(id,name,owner_user_id) values ('${secondWorkspaceId}','Native second workspace','${secondOwnerId}');
       insert into identity_memberships(id,workspace_id,user_id) values ('${secondMembershipId}','${secondWorkspaceId}','${secondOwnerId}');
       insert into billing_accounts(id,owner_actor_id) values ('${secondBillingAccountId}','${secondOwnerId}');
       insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values ('${secondBillingLinkId}','${secondBillingAccountId}','${secondWorkspaceId}','${secondOwnerId}','active');`,
      );
      const database = drizzlePostgres(client);
      fixture.database = database;
      fixture.actor = owner;
      fixture.supplierReady = true;
      fixture.policyDecision = "allowed";
      process.env.APP_ORIGIN = "https://app.example";
      process.env.PROVISIONING_SUPPLIER_ID = fixture.supplierId;
      const repository = createDrizzleProvisioningRepository(
        database as unknown as AppDb,
      );
      const [offer] = await repository.synchronizeSupplierOffers({
        supplierId: fixture.supplierId,
        offers: [
          {
            externalOfferId: "native-local-offer",
            platform: "tiktok",
            version: 1,
            attributes: { region: "US" },
            priceMinor: body.quotedPriceMinor,
            currency: body.currency,
            availableCount: 1,
            verifiedAt: new Date(Date.now() - 1000).toISOString(),
            validUntil: new Date(Date.now() + 120_000).toISOString(),
            availability: "local",
            sourceEvidenceRef: "native-local-catalog-evidence",
          },
        ],
      });
      if (!offer) throw new Error("native offer was not synchronized");
      offerId = offer.id;
      await client.unsafe(
        `insert into provisioning_units(supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref)
       values ('${fixture.supplierId}','native-local-unit','${offer.id}','tiktok','available','native-unit-evidence')`,
      );
    });

    afterAll(async () => {
      fixture.database = null;
      fixture.actor = null;
      await client
        .unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
        .catch(() => []);
      await client.end({ timeout: 1 });
    });

    it("commits the actual POST through the bound Billing producer and replays after outages", async () => {
      const routeBody = { ...body, offerId };
      const key = "native-default-route-atomic-success";
      const request = (requestBody = routeBody) =>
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
            body: JSON.stringify(requestBody),
          },
        );
      const response = await actorStorage.run(owner, () =>
        POST(request(), { params: Promise.resolve({ workspaceId }) }),
      );
      expect(response.status).toBe(201);
      const responseBody = (await response.json()) as {
        data: { id: string; payment: string; replayed: boolean };
      };
      expect(responseBody.data).toMatchObject({
        payment: "pending",
        replayed: false,
      });
      const orderId = responseBody.data.id;
      const persisted = await client.unsafe(
        `select
         (select count(*)::int from provisioning_orders where id='${orderId}' and payment_state='pending') as orders,
         (select count(*)::int from provisioning_requests where client_key='${key}' and status='completed' and result->>'orderId'='${orderId}') as completed_requests,
         (select count(*)::int from provisioning_units where external_unit_id='native-local-unit' and state='reserved' and origin_order_id='${orderId}') as held_units,
         (select count(*)::int from provisioning_reservations where order_id='${orderId}' and released_at is null) as reservations,
         (select count(*)::int from provisioning_operations where order_id='${orderId}' and kind='checkout' and operation_id=(select operation_id from billing_purchase_payments where order_id='${orderId}')) as checkout_operations,
         (select count(*)::int from provisioning_outbox where order_id='${orderId}' and topic='provisioning.payment.reserve') as provisioning_outboxes,
         (select count(*)::int from billing_purchase_payments where order_id='${orderId}' and state='pending' and amount_minor=4250) as billing_intents,
         (select count(*)::int from billing_provider_outbox where effect_key=(select 'purchase:'||operation_id::text from billing_purchase_payments where order_id='${orderId}')) as billing_outboxes,
         (select count(*)::int from identity_audit_events where action='provisioning.order.created' and target_id='${orderId}') as audits`,
      );
      expect(persisted[0]).toEqual({
        orders: 1,
        completed_requests: 1,
        held_units: 1,
        reservations: 1,
        checkout_operations: 1,
        provisioning_outboxes: 1,
        billing_intents: 1,
        billing_outboxes: 1,
        audits: 1,
      });

      fixture.supplierReady = false;
      fixture.policyDecision = "unavailable";
      const replay = await actorStorage.run(owner, () =>
        POST(request(), { params: Promise.resolve({ workspaceId }) }),
      );
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({
        data: { id: orderId, replayed: true, payment: "pending" },
      });
      const changedBody = await actorStorage.run(owner, () =>
        POST(request({ ...routeBody, quotedPriceMinor: 9999 }), {
          params: Promise.resolve({ workspaceId }),
        }),
      );
      expect(changedBody.status).toBe(409);
      expect(await changedBody.json()).toMatchObject({
        error: { code: "CONFLICT" },
      });
    });

    it("restores every participating table when Billing intent or outbox writes fail", async () => {
      fixture.supplierReady = true;
      fixture.policyDecision = "allowed";
      const failures = [
        {
          table: "provisioning_orders",
          event: "before insert",
          predicate: "new.offer_id is not null",
        },
        {
          table: "provisioning_units",
          event: "before update",
          predicate:
            "new.external_unit_id like 'rollback-unit-%' and new.state = 'reserved'",
        },
        {
          table: "provisioning_outbox",
          event: "before insert",
          predicate: "new.topic = 'provisioning.payment.reserve'",
        },
        {
          table: "identity_audit_events",
          event: "before insert",
          predicate: "new.action = 'provisioning.order.created'",
        },
        {
          table: "billing_purchase_payments",
          event: "before insert",
          predicate: "new.order_id is not null",
        },
        {
          table: "billing_provider_outbox",
          event: "before insert",
          predicate: "new.effect_key like 'purchase:%'",
        },
        {
          table: "provisioning_requests",
          event: "before update",
          predicate: "new.status = 'completed'",
        },
      ];
      for (const [index, failure] of failures.entries()) {
        await client.unsafe(
          `insert into provisioning_units(supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref)
         values ('${fixture.supplierId}','rollback-unit-${index}','${offerId}','tiktok','available','rollback-unit-evidence-${index}')`,
        );
        await client.unsafe(`
        create function fail_atomic_admission_${index}() returns trigger language plpgsql as $$
        begin
          if ${failure.predicate} then raise exception 'injected native atomic failure'; end if;
          return new;
        end $$;
        create trigger fail_atomic_admission_${index}
        ${failure.event} on ${failure.table}
        for each row execute function fail_atomic_admission_${index}();
      `);
        const key = `native-rollback-${index}`;
        const requestBody = { ...body, offerId };
        const response = await actorStorage.run(owner, () =>
          POST(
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
                body: JSON.stringify(requestBody),
              },
            ),
            { params: Promise.resolve({ workspaceId }) },
          ),
        );
        expect(response.status).toBeGreaterThanOrEqual(500);
        const after = await client.unsafe(`
        select
          (select count(*)::int from provisioning_requests) as requests,
          (select count(*)::int from provisioning_requests where client_key='${key}') as failed_requests,
          (select count(*)::int from provisioning_orders) as orders,
          (select count(*)::int from provisioning_operations) as operations,
          (select count(*)::int from provisioning_reservations) as reservations,
          (select count(*)::int from billing_purchase_payments) as payments,
          (select count(*)::int from billing_provider_outbox) as billing_outboxes,
          (select count(*)::int from provisioning_outbox) as provisioning_outboxes,
          (select count(*)::int from identity_audit_events where action='provisioning.order.created') as audits,
          (select count(*)::int from provisioning_units where external_unit_id='rollback-unit-${index}' and state='available') as available_units`);
        expect(after[0]).toMatchObject({
          requests: 1,
          failed_requests: 0,
          orders: 1,
          operations: 1,
          reservations: 1,
          payments: 1,
          billing_outboxes: 1,
          provisioning_outboxes: 1,
          audits: 1,
          available_units: 1,
        });
        await client.unsafe(
          `drop trigger fail_atomic_admission_${index} on ${failure.table}; drop function fail_atomic_admission_${index}();`,
        );
      }
    });

    it("serializes full Billing composition for replay, changed bodies, and cross-workspace stock", async () => {
      const firstDb = drizzlePostgres(client, { schema: appSchema });
      const secondClient = postgres(databaseUrl!, { max: 1 });
      await secondClient.unsafe(`SET search_path TO "${schemaName}"`);
      const secondDb = drizzlePostgres(secondClient, { schema: appSchema });
      try {
        const firstRepository = createDrizzleProvisioningRepository(
          firstDb as unknown as AppDb,
        );
        const secondRepository = createDrizzleProvisioningRepository(
          secondDb as unknown as AppDb,
        );
        const identity = createBillingIdentityRuntime({
          database: () => firstDb as unknown as AppDb,
          actor: async () => owner,
        });
        const billing = createBillingConsumerRuntime({
          identity: identity.consumer,
        });
        const admission: PurchaseAdmissionPort = {
          supportsAtomicIntent: true,
          resolveSupplierPolicyOnAppTx: async (_tx, supplierId) => ({
            policyVersion: "native-composition-supplier-v1",
            decision: supplierId === fixture.supplierId ? "allowed" : "denied",
            reason: "isolated-native-policy-boundary",
          }),
          resolveEntitlementOnAppTx: async () => ({
            policyVersion: "native-composition-entitlement-v1",
            decision: "allowed",
            reason: "isolated-native-policy-boundary",
          }),
          resolveCurrencyOnAppTx: async () => ({
            policyVersion: "native-composition-currency-v1",
            decision: "allowed",
            reason: "isolated-native-policy-boundary",
          }),
          reservePurchaseIntentOnAppTx: async ({
            tx,
            actor: requestActor,
            binding,
          }) =>
            billing.reservePurchaseIntentOnAppTx(
              tx,
              {
                kind: "identity",
                actor: requestActor,
                workspaceId: binding.workspaceId,
              },
              binding,
              createBillingPurchaseOrderAuthority(),
            ),
        };
        const compose = (
          actor: { actorId: string; workspaceId: string; role: "owner" },
          identityActor: Actor,
          offer: {
            id: string;
            version: number;
            priceMinor: number;
            currency: string;
          },
          key: string,
          quotePriceMinor = offer.priceMinor,
          supplierId = fixture.supplierId,
        ) => {
          const orderId = stableOperationId(
            `${actor.workspaceId}:${actor.actorId}:order:${key}`,
          );
          const requestBody = {
            offerId: offer.id,
            offerVersion: offer.version,
            quotedPriceMinor: quotePriceMinor,
            currency: offer.currency,
            quantity: 1,
          };
          return {
            actor,
            identityActor,
            supplierReady: () => true,
            supplierId,
            purchaseAdmission: admission,
            orderId,
            operationId: stableOperationId(`supplier-submit:${orderId}`),
            billingOperationId: stableOperationId(
              `purchase-payment:${orderId}`,
            ),
            offerId: offer.id,
            offerVersion: offer.version,
            quotedPriceMinor: quotePriceMinor,
            currency: offer.currency,
            idempotencyKey: key,
            requestHash: canonicalRequestHash("create_order", requestBody),
          };
        };
        const [indicativeOffer] =
          await firstRepository.synchronizeSupplierOffers({
            supplierId: fixture.supplierId,
            offers: [
              {
                externalOfferId: "native-replay-offer",
                platform: "instagram",
                version: 1,
                attributes: {},
                priceMinor: 800,
                currency: "USD",
                availableCount: 0,
                verifiedAt: new Date(Date.now() - 1000).toISOString(),
                validUntil: new Date(Date.now() + 120_000).toISOString(),
                availability: "indicative",
                sourceEvidenceRef: "native-replay-catalog",
              },
            ],
          });
        if (!indicativeOffer) throw new Error("native replay offer missing");
        const sameKey = compose(
          { actorId: ownerId, workspaceId, role: "owner" },
          owner,
          indicativeOffer,
          "native-same-key-race",
        );
        const sameKeyResults = await Promise.all([
          firstDb.transaction((tx) =>
            firstRepository.createOrder({ ...sameKey, transaction: tx }),
          ),
          secondDb.transaction((tx) =>
            secondRepository.createOrder({ ...sameKey, transaction: tx }),
          ),
        ]);
        expect(sameKeyResults.filter((result) => result.replayed)).toHaveLength(
          1,
        );
        expect(
          sameKeyResults.filter((result) => !result.replayed),
        ).toHaveLength(1);
        const changedBody = compose(
          { actorId: ownerId, workspaceId, role: "owner" },
          owner,
          indicativeOffer,
          "native-changed-body-race",
          indicativeOffer.priceMinor + 1,
        );
        const unchangedBody = compose(
          { actorId: ownerId, workspaceId, role: "owner" },
          owner,
          indicativeOffer,
          "native-changed-body-race",
        );
        const changedResults = await Promise.allSettled([
          firstDb.transaction((tx) =>
            firstRepository.createOrder({ ...changedBody, transaction: tx }),
          ),
          secondDb.transaction((tx) =>
            secondRepository.createOrder({ ...unchangedBody, transaction: tx }),
          ),
        ]);
        expect(
          changedResults.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          changedResults.filter((result) => result.status === "rejected"),
        ).toHaveLength(1);

        const [stockOffer] = await firstRepository.synchronizeSupplierOffers({
          supplierId: fixture.supplierId,
          offers: [
            {
              externalOfferId: "native-one-unit-offer",
              platform: "tiktok",
              version: 1,
              attributes: { region: "US" },
              priceMinor: 1200,
              currency: "USD",
              availableCount: 1,
              verifiedAt: new Date(Date.now() - 1000).toISOString(),
              validUntil: new Date(Date.now() + 120_000).toISOString(),
              availability: "local",
              sourceEvidenceRef: "native-stock-catalog",
            },
          ],
        });
        const [foreignOffer] = await firstRepository.synchronizeSupplierOffers({
          supplierId: "native-foreign-supplier",
          offers: [
            {
              externalOfferId: "native-foreign-offer",
              platform: "tiktok",
              version: 1,
              attributes: { region: "US" },
              priceMinor: 1200,
              currency: "USD",
              availableCount: 1,
              verifiedAt: new Date(Date.now() - 1000).toISOString(),
              validUntil: new Date(Date.now() + 120_000).toISOString(),
              availability: "local",
              sourceEvidenceRef: "native-foreign-catalog",
            },
          ],
        });
        if (!stockOffer || !foreignOffer)
          throw new Error("native stock fixtures missing");
        await firstDb.insert(appSchema.provisioningUnits).values([
          {
            supplierId: fixture.supplierId,
            externalUnitId: "native-race-single-unit",
            offerId: stockOffer.id,
            platform: "tiktok",
            state: "available",
            sourceEvidenceRef: "native-race-unit-evidence",
          },
          {
            supplierId: "native-foreign-supplier",
            externalUnitId: "native-foreign-unit",
            offerId: foreignOffer.id,
            platform: "tiktok",
            state: "available",
            sourceEvidenceRef: "native-foreign-unit-evidence",
          },
        ]);
        const stockInputs = [
          compose(
            { actorId: ownerId, workspaceId, role: "owner" },
            owner,
            stockOffer,
            "native-workspace-one-unit-a",
          ),
          compose(
            {
              actorId: secondOwnerId,
              workspaceId: secondWorkspaceId,
              role: "owner",
            },
            secondOwner,
            stockOffer,
            "native-workspace-one-unit-b",
          ),
        ];
        const stockRace = await Promise.allSettled([
          firstDb.transaction((tx) =>
            firstRepository.createOrder({ ...stockInputs[0], transaction: tx }),
          ),
          secondDb.transaction((tx) =>
            secondRepository.createOrder({
              ...stockInputs[1],
              transaction: tx,
            }),
          ),
        ]);
        expect(
          stockRace.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          stockRace.filter((result) => result.status === "rejected"),
        ).toHaveLength(1);
        const committedStockInput =
          stockRace[0]?.status === "fulfilled"
            ? stockInputs[0]
            : stockInputs[1];
        const counts = await client.unsafe(`
        select
          (select count(*)::int from provisioning_requests where client_key in ('native-same-key-race','native-changed-body-race')) as replay_requests,
          (select count(*)::int from provisioning_orders where id in ('${sameKey.orderId}','${changedBody.orderId}','${unchangedBody.orderId}')) as replay_orders,
          (select count(*)::int from billing_purchase_payments where order_id in ('${sameKey.orderId}','${changedBody.orderId}','${unchangedBody.orderId}')) as replay_payments,
          (select count(*)::int from provisioning_orders where id in ('${stockInputs[0].orderId}','${stockInputs[1].orderId}')) as stock_orders,
          (select count(*)::int from billing_purchase_payments where order_id in ('${stockInputs[0].orderId}','${stockInputs[1].orderId}')) as stock_payments,
          (select count(*)::int from provisioning_reservations where order_id in ('${stockInputs[0].orderId}','${stockInputs[1].orderId}') and released_at is null) as stock_holds,
          (select count(*)::int from provisioning_units where external_unit_id='native-race-single-unit' and state='reserved' and origin_order_id='${committedStockInput.orderId}') as winner_unit,
          (select count(*)::int from provisioning_units where external_unit_id='native-foreign-unit' and state='available') as foreign_unit_available`);
        expect(counts[0]).toEqual({
          replay_requests: 2,
          replay_orders: 2,
          replay_payments: 2,
          stock_orders: 1,
          stock_payments: 1,
          stock_holds: 1,
          winner_unit: 1,
          foreign_unit_available: 1,
        });
      } finally {
        await secondClient.end({ timeout: 1 });
      }
    });
  },
);
