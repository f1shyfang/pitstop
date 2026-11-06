import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import * as appSchema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { BillingDatabase } from "@/modules/billing/application/credit-ledger";
import type { PurchasePaymentProvider } from "@/modules/billing/application/purchase-payments";
import { createPurchasePaymentActions } from "@/modules/billing/application/purchase-payments";
import { createPostgresPurchasePaymentRepository } from "@/modules/billing/infrastructure/postgres-purchase-repository";
import { issuePurchaseServiceContext } from "@/modules/billing/infrastructure/purchase-service-context";
import { verifyProvisioningDeliveryOnAppTx } from "../adapters/billing-purchase-payment";
import {
  createDrizzleProvisioningRepository,
  createDrizzleProvisioningRunnerStore,
} from "./drizzle-provisioning-repository";
import {
  provisioningEvents,
  provisioningOffers,
  provisioningOperations,
  provisioningOrders,
  provisioningOutbox,
  provisioningReservations,
  provisioningUnits,
} from "./schema";

const migrationPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../drizzle/0011_provisioning.sql",
);
const migration = await readFile(migrationPath, "utf8");
const auditFixture = `
CREATE TABLE users (id uuid PRIMARY KEY, email varchar(254));
CREATE TABLE identity_workspaces (id uuid PRIMARY KEY, name varchar(80) NOT NULL, owner_user_id uuid NOT NULL REFERENCES users(id));
CREATE TABLE identity_memberships (workspace_id uuid NOT NULL REFERENCES identity_workspaces(id), user_id uuid NOT NULL REFERENCES users(id), PRIMARY KEY (workspace_id, user_id));
CREATE TABLE identity_audit_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES identity_workspaces(id), actor_user_id uuid REFERENCES users(id), actor_kind varchar(8) NOT NULL, action varchar(100) NOT NULL, target_type varchar(40) NOT NULL, target_id varchar(120) NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE billing_purchase_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL UNIQUE, workspace_id uuid NOT NULL, initiator_user_id uuid NOT NULL, order_id uuid NOT NULL UNIQUE, amount_minor bigint NOT NULL, currency varchar(3) NOT NULL, state varchar(24) NOT NULL, paid_minor bigint NOT NULL DEFAULT 0, authorized_minor bigint NOT NULL, authorization_expires_at timestamptz, refunded_minor bigint NOT NULL DEFAULT 0, provider varchar(64) DEFAULT 'stripe', provider_payment_id varchar(256), evidence_version integer NOT NULL, checkout_url text, checkout_session_id varchar(256), checkout_intent_key varchar(256), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE billing_purchase_effects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL, request_id varchar(128) NOT NULL, initiator_user_id uuid NOT NULL, kind varchar(24) NOT NULL, amount_minor bigint NOT NULL, expected_version integer, supplier_evidence_id uuid, supplier_evidence_revision integer, supplier_evidence_hash varchar(64), state varchar(32) NOT NULL, provider_effect_id varchar(256), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(operation_id, request_id));
CREATE TABLE billing_accounts (id uuid PRIMARY KEY);
CREATE TABLE billing_provider_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid REFERENCES billing_accounts(id),
  kind varchar(48) NOT NULL, effect_key text NOT NULL UNIQUE, payload jsonb NOT NULL,
  state varchar(24) NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
  lease_token uuid, lease_until timestamptz, available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
`;
const actor = {
  actorId: "00000000-0000-4000-8000-000000000003",
  workspaceId: "00000000-0000-4000-8000-000000000001",
  role: "owner" as const,
};
const testAdmission = {
  supportsAtomicIntent: true,
  resolveSupplierPolicyOnAppTx: async () => ({
    policyVersion: "repository-fixture-supplier-v1",
    decision: "allowed" as const,
    reason: "explicit-test-policy",
  }),
  resolveEntitlementOnAppTx: async () => ({
    policyVersion: "repository-fixture-v1",
    decision: "allowed" as const,
    reason: "explicit-test-policy",
  }),
  resolveCurrencyOnAppTx: async () => ({
    policyVersion: "repository-fixture-currency-v1",
    decision: "allowed" as const,
    reason: "explicit-test-currency-policy",
  }),
  reservePurchaseIntentOnAppTx: async () => undefined,
};
const identityActor = { userId: actor.actorId } as Actor;

async function verifyRepositoryLifecycle(database: unknown) {
  const repository = createDrizzleProvisioningRepository(database as never);
  await (database as any).execute(
    sql`insert into users (id, email) values (${actor.actorId}::uuid, 'test@example.invalid') on conflict (id) do nothing`,
  );
  await (database as any).execute(
    sql`insert into identity_workspaces (id, name, owner_user_id) values (${actor.workspaceId}::uuid, 'Integration', ${actor.actorId}::uuid) on conflict (id) do nothing`,
  );
  await (database as any).execute(
    sql`insert into identity_memberships (workspace_id, user_id) values (${actor.workspaceId}::uuid, ${actor.actorId}::uuid) on conflict do nothing`,
  );
  const [offer] = await repository.synchronizeSupplierOffers({
    supplierId: "supplier-test",
    offers: [
      {
        externalOfferId: "offer-test",
        platform: "tiktok",
        version: 1,
        attributes: { region: "US" },
        priceMinor: 1200,
        currency: "USD",
        availableCount: 5,
        verifiedAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 60_000).toISOString(),
        availability: "indicative",
        sourceEvidenceRef: "test-catalog-evidence",
      },
    ],
  });
  if (!offer) throw new Error("seed offer missing");
  const create = (idempotencyKey: string, orderId: string) => ({
    actor,
    identityActor,
    supplierReady: () => true,
    supplierId: "supplier-test",
    purchaseAdmission: testAdmission,
    orderId,
    operationId: crypto.randomUUID(),
    billingOperationId: crypto.randomUUID(),
    offerId: offer.id,
    offerVersion: offer.version,
    quotedPriceMinor: offer.priceMinor,
    currency: offer.currency,
    idempotencyKey,
    requestHash: `hash:${idempotencyKey}`,
  });
  const first = create("create-test-1", "00000000-0000-4000-8000-000000000011");
  const created = await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({ ...first, transaction }),
  );
  const replay = await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({
      ...first,
      transaction,
    }),
  );
  expect(created.replayed).toBe(false);
  expect(replay.replayed).toBe(true);
  expect(replay.order.id).toBe(first.orderId);
  const otherWorkspace = await repository.listOrders({
    workspaceId: "00000000-0000-4000-8000-000000000002",
    limit: 10,
  });
  expect(otherWorkspace.items).toEqual([]);
  const sameWorkspace = await repository.listOrders({
    workspaceId: actor.workspaceId,
    limit: 10,
  });
  expect(sameWorkspace.items).toHaveLength(1);
  const skippedActor = {
    actorId: "00000000-0000-4000-8000-000000000004",
    workspaceId: "00000000-0000-4000-8000-000000000005",
    role: "owner" as const,
  };
  await (database as any).execute(
    sql`insert into users (id, email) values (${skippedActor.actorId}::uuid, 'other@example.invalid') on conflict (id) do nothing`,
  );
  await (database as any).execute(
    sql`insert into identity_workspaces (id, name, owner_user_id) values (${skippedActor.workspaceId}::uuid, 'Other', ${skippedActor.actorId}::uuid) on conflict (id) do nothing`,
  );
  await (database as any).execute(
    sql`insert into identity_memberships (workspace_id, user_id) values (${skippedActor.workspaceId}::uuid, ${skippedActor.actorId}::uuid) on conflict do nothing`,
  );
  const skippedOrder = create(
    "create-skipped-actor",
    "00000000-0000-4000-8000-000000000014",
  );
  await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({
      ...skippedOrder,
      actor: skippedActor,
      transaction,
    }),
  );
  await (database as any)
    .update(provisioningOutbox)
    .set({ createdAt: new Date(0) })
    .where(eq(provisioningOutbox.workspaceId, skippedActor.workspaceId));
  const databaseClient = database as any;
  await databaseClient.insert(provisioningOutbox).values({
    workspaceId: actor.workspaceId,
    orderId: first.orderId,
    topic: "publishing.unhandled",
    idempotencyKey: "publishing-unhandled-test",
    payload: { event: "test" },
    createdAt: new Date(0),
  });
  const runner = createDrizzleProvisioningRunnerStore(
    database as never,
    (job, run) => {
      if (job.initiatorUserId === skippedActor.actorId) {
        const error = new Error("Initiator lost owner access") as Error & {
          code: string;
        };
        error.code = "NOT_FOUND";
        throw error;
      }
      return (database as any).transaction(run);
    },
  );
  const reservation = await runner.claimNext({
    workerId: "integration-worker",
    leaseMilliseconds: 10_000,
  });
  expect(reservation?.kind).toBe("payment.reserve");
  if (!reservation || reservation.kind !== "payment.reserve")
    throw new Error("payment reservation was not claimed");
  await runner.recordPaymentReservation(reservation, {
    authorizationRef: "authorization-test",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    evidenceRef: "payment-evidence-test",
  });
  const submit = await runner.claimNext({
    workerId: "integration-worker",
    leaseMilliseconds: 10_000,
  });
  expect(submit?.kind).toBe("supplier.submit");
  if (!submit || submit.kind !== "supplier.submit")
    throw new Error("supplier submission was not queued");
  expect(submit.billingAuthorizationRef).toBe("authorization-test");
  await runner.recordSupplierOutcome(submit, {
    operationId: submit.operationId,
    status: "accepted",
    externalReference: "supplier-order-reference",
    sourceVersion: "10",
  });
  await databaseClient
    .update(provisioningOutbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(provisioningOutbox.topic, "provisioning.supplier.lookup"));
  const lookup = await runner.claimNext({
    workerId: "integration-worker",
    leaseMilliseconds: 10_000,
  });
  expect(lookup?.kind).toBe("supplier.lookup");
  if (!lookup || lookup.kind !== "supplier.lookup")
    throw new Error("supplier lookup was not queued");
  await runner.recordSupplierOutcome(lookup, {
    operationId: lookup.operationId,
    status: "accepted",
    externalReference: "supplier-order-reference",
    sourceVersion: "8",
  });
  await databaseClient
    .update(provisioningOutbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(provisioningOutbox.topic, "provisioning.supplier.lookup"));
  const staleAfterQuarantine = await runner.claimNext({
    workerId: "integration-worker",
    leaseMilliseconds: 10_000,
  });
  if (!staleAfterQuarantine || staleAfterQuarantine.kind !== "supplier.lookup")
    throw new Error("reconciliation lookup was not queued");
  await runner.recordSupplierOutcome(staleAfterQuarantine, {
    operationId: staleAfterQuarantine.operationId,
    status: "accepted",
    externalReference: "supplier-order-reference",
    sourceVersion: "9",
  });
  const [acceptedOrder] = await repository
    .listOrders({ workspaceId: actor.workspaceId, limit: 10 })
    .then((page) => page.items.filter((item) => item.id === first.orderId));
  expect(acceptedOrder.fulfillment).toBe("accepted");
  expect(acceptedOrder.recovery).toBe("reconciliation_required");
  const staleEvents = await databaseClient
    .select()
    .from(provisioningEvents)
    .where(eq(provisioningEvents.processingStatus, "quarantined"));
  expect(staleEvents).toHaveLength(2);
  const cancelRequest = await (database as any).transaction(
    (transaction: AppTx) =>
      repository.requestCancellation({
        transaction,
        actor,
        operationId: crypto.randomUUID(),
        orderId: first.orderId,
        expectedVersion: acceptedOrder.version,
        idempotencyKey: "cancel-test-1",
        requestHash: "cancel-hash-1",
      }),
  );
  expect(cancelRequest.dispatched).toBe(true);
  const cancellation = await runner.claimNext({
    workerId: "integration-worker",
    leaseMilliseconds: 10_000,
  });
  expect(cancellation?.kind).toBe("supplier.cancel");
  if (!cancellation || cancellation.kind !== "supplier.cancel")
    throw new Error("supplier cancellation was not queued");
  expect(cancellation.externalReference).toBe("supplier-order-reference");

  const stale = create(
    "create-test-expired",
    "00000000-0000-4000-8000-000000000012",
  );
  const staleOrder = await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({ ...stale, transaction }),
  );
  expect(staleOrder.replayed).toBe(false);
  const expiredReservation = await runner.claimNext({
    workerId: "expiry-worker",
    leaseMilliseconds: 10_000,
  });
  if (!expiredReservation || expiredReservation.kind !== "payment.reserve")
    throw new Error("expired authorization setup failed");
  await runner.recordPaymentReservation(expiredReservation, {
    authorizationRef: "expired-authorization",
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    evidenceRef: "expired-payment-evidence",
  });
  await runner.claimNext({
    workerId: "expiry-worker",
    leaseMilliseconds: 10_000,
  });
  const afterExpiry = await runner.claimNext({
    workerId: "expiry-worker",
    leaseMilliseconds: 10_000,
  });
  expect(afterExpiry?.kind).toBe("payment.cancel_or_refund");
  if (afterExpiry?.kind !== "payment.cancel_or_refund")
    throw new Error("expired reservation cancellation was not queued");
  await runner.recordPaymentCancellation(afterExpiry, {
    status: "confirmed",
    paymentState: "failed",
    evidenceRef: "expired-reservation-released",
  });

  const [localOffer] = await repository.synchronizeSupplierOffers({
    supplierId: "supplier-local",
    offers: [
      {
        externalOfferId: "offer-local",
        platform: "tiktok",
        version: 1,
        attributes: { region: "US" },
        priceMinor: 1200,
        currency: "USD",
        availableCount: 1,
        verifiedAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 60_000).toISOString(),
        availability: "local",
        sourceEvidenceRef: "local-catalog-evidence",
      },
    ],
  });
  if (!localOffer) throw new Error("local offer missing");
  await databaseClient.insert(provisioningUnits).values({
    supplierId: "supplier-local",
    externalUnitId: "unit-local-reservation",
    offerId: localOffer.id,
    platform: "tiktok",
    state: "available",
    sourceEvidenceRef: "local-unit-evidence",
  });
  const localOrder = create(
    "create-local-reservation",
    "00000000-0000-4000-8000-000000000015",
  );
  const localCreated = await (database as any).transaction(
    (transaction: AppTx) =>
      repository.createOrder({
        ...localOrder,
        supplierId: "supplier-local",
        offerId: localOffer.id,
        offerVersion: localOffer.version,
        quotedPriceMinor: localOffer.priceMinor,
        currency: localOffer.currency,
        transaction,
      }),
  );
  const localPayment = await runner.claimNext({
    workerId: "local-quote-worker",
    leaseMilliseconds: 10_000,
  });
  if (!localPayment || localPayment.kind !== "payment.reserve")
    throw new Error("local quote payment reservation was not claimed");
  await runner.recordPaymentReservation(localPayment, {
    authorizationRef: "local-quote-auth",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    evidenceRef: "local-quote-auth-evidence",
  });
  await databaseClient
    .update(provisioningReservations)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(provisioningReservations.orderId, localCreated.order.id));
  await databaseClient
    .update(provisioningOffers)
    .set({ availabilityMode: "indicative" })
    .where(eq(provisioningOffers.id, localOffer.id));
  expect(
    await runner.claimNext({
      workerId: "local-quote-worker",
      leaseMilliseconds: 10_000,
    }),
  ).toBeNull();

  const refundOrder = create(
    "create-test-refund",
    "00000000-0000-4000-8000-000000000013",
  );
  await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({ ...refundOrder, transaction }),
  );
  const refundReservation = await runner.claimNext({
    workerId: "refund-worker",
    leaseMilliseconds: 10_000,
  });
  if (refundReservation?.kind !== "payment.reserve")
    throw new Error("refund test reservation was not claimed");
  await runner.recordPaymentReservation(refundReservation, {
    authorizationRef: "refund-auth",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    evidenceRef: "refund-auth-evidence",
  });
  const refundSubmit = await runner.claimNext({
    workerId: "refund-worker",
    leaseMilliseconds: 10_000,
  });
  if (refundSubmit?.kind !== "supplier.submit")
    throw new Error("refund test supplier submission was not claimed");
  await databaseClient
    .update(provisioningOffers)
    .set({ platform: "instagram" })
    .where(eq(provisioningOffers.id, offer.id));
  await runner.recordSupplierOutcome(refundSubmit, {
    operationId: refundSubmit.operationId,
    status: "delivered",
    externalReference: "refund-supplier-ref",
    evidenceRef: "delivered-evidence",
    sourceVersion: "1",
    unitId: "supplier-unit-refund",
    platform: "tiktok",
  });
  const capture = await runner.claimNext({
    workerId: "refund-worker",
    leaseMilliseconds: 10_000,
  });
  if (capture?.kind !== "payment.capture")
    throw new Error(
      `verified delivery capture was not queued: ${JSON.stringify(capture)}`,
    );
  expect(capture.orderId).toBe(refundOrder.orderId);
  const [deliveryEvent] = await databaseClient
    .select()
    .from(provisioningEvents)
    .where(eq(provisioningEvents.eventId, `${refundSubmit.operationId}:1`))
    .limit(1);
  await databaseClient.execute(sql`
		insert into billing_purchase_payments(operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,authorized_minor,authorization_expires_at,provider_payment_id,evidence_version)
		values(${refundOrder.billingOperationId},${actor.workspaceId},${actor.actorId},${refundOrder.orderId},1200,'USD','authorized',1200,${new Date(Date.now() + 60_000).toISOString()},'refund-auth',4)
	`);
  const [captureOutbox] = await databaseClient
    .select()
    .from(provisioningOutbox)
    .where(eq(provisioningOutbox.id, capture.id))
    .limit(1);
  expect(deliveryEvent?.processingStatus).toBe("processed");
  expect(captureOutbox?.payload.supplierEvidenceId).toBe(deliveryEvent?.id);
  const deliveryProof = {
    operationId: refundOrder.billingOperationId,
    workspaceId: actor.workspaceId,
    orderId: refundOrder.orderId,
    initiatorUserId: actor.actorId,
    supplierEvidenceId: deliveryEvent.id,
  };
  const verifyProof = (overrides: Partial<typeof deliveryProof> = {}) =>
    databaseClient.transaction((transaction: unknown) =>
      verifyProvisioningDeliveryOnAppTx(transaction as never, {
        ...deliveryProof,
        ...overrides,
      }),
    );
  await expect(verifyProof()).resolves.toMatchObject({
    verified: true,
    orderId: refundOrder.orderId,
  });
  await expect(
    verifyProof({ orderId: "00000000-0000-4000-8000-000000000099" }),
  ).rejects.toThrow();
  await expect(
    verifyProof({ workspaceId: "00000000-0000-4000-8000-000000000098" }),
  ).rejects.toThrow();
  await expect(
    verifyProof({ initiatorUserId: "00000000-0000-4000-8000-000000000096" }),
  ).rejects.toThrow();
  await expect(
    verifyProof({ supplierEvidenceId: "00000000-0000-4000-8000-000000000097" }),
  ).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set amount_minor=1201,authorized_minor=1201
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set amount_minor=1200,authorized_minor=1200,currency='EUR'
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set currency='USD',provider_payment_id='forged-provider-reference'
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set provider_payment_id='refund-auth',evidence_version=0
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set evidence_version=4,state='paid'
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set state='authorized'
		where operation_id=${refundOrder.billingOperationId}
	`);
  await databaseClient
    .update(provisioningOrders)
    .set({ billingAuthorizationRef: "different-order-authorization" })
    .where(eq(provisioningOrders.id, refundOrder.orderId));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningOrders)
    .set({ billingAuthorizationRef: "refund-auth" })
    .where(eq(provisioningOrders.id, refundOrder.orderId));
  await databaseClient
    .update(provisioningEvents)
    .set({ processingStatus: "awaiting_prerequisite" })
    .where(eq(provisioningEvents.id, deliveryEvent.id));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningEvents)
    .set({ processingStatus: "quarantined" })
    .where(eq(provisioningEvents.id, deliveryEvent.id));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningEvents)
    .set({ processingStatus: "processed" })
    .where(eq(provisioningEvents.id, deliveryEvent.id));
  await databaseClient
    .update(provisioningEvents)
    .set({
      authenticationMetadata: { transport: "https", authentication: "none" },
    })
    .where(eq(provisioningEvents.id, deliveryEvent.id));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningEvents)
    .set({
      authenticationMetadata: {
        transport: "https",
        authentication: "supplier_api_bearer",
      },
    })
    .where(eq(provisioningEvents.id, deliveryEvent.id));
  await databaseClient
    .update(provisioningUnits)
    .set({ state: "quarantined" })
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningUnits)
    .set({ state: "delivered" })
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
  await databaseClient
    .update(provisioningUnits)
    .set({ supplierId: "different-supplier" })
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningUnits)
    .set({ supplierId: "supplier-test" })
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
  await databaseClient
    .update(provisioningOrders)
    .set({ payment: "confirmed" })
    .where(eq(provisioningOrders.id, refundOrder.orderId));
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient
    .update(provisioningOrders)
    .set({ payment: "pending" })
    .where(eq(provisioningOrders.id, refundOrder.orderId));
  await databaseClient.execute(sql`
		update billing_purchase_payments set authorization_expires_at=${new Date(Date.now() - 1_000).toISOString()}
		where operation_id=${refundOrder.billingOperationId}
	`);
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		update billing_purchase_payments set authorization_expires_at=${new Date(Date.now() + 60_000).toISOString()}
		where operation_id=${refundOrder.billingOperationId}
	`);
  await databaseClient.insert(provisioningEvents).values({
    providerNamespace: "supplier",
    eventId: `${refundSubmit.operationId}:2`,
    payloadDigest: "later-delivery-version",
    sanitizedPayload: {
      operationId: refundSubmit.operationId,
      status: "delivered",
      externalReference: "refund-supplier-ref",
      evidenceRef: "later-delivery-evidence",
      sourceVersion: "2",
      unitId: "supplier-unit-refund",
      platform: "tiktok",
    },
    evidenceRef: "later-delivery-evidence",
    operationId: refundSubmit.operationId,
    sourceVersion: "2",
    authenticationMetadata: {
      transport: "https",
      authentication: "supplier_api_bearer",
    },
    processingStatus: "processed",
  });
  await expect(verifyProof()).rejects.toThrow();
  await databaseClient.execute(sql`
		delete from provisioning_events where event_id=${`${refundSubmit.operationId}:2`}
	`);
  const priorJobToken = process.env.INTERNAL_JOB_TOKEN;
  const priorJobScopes = process.env.INTERNAL_JOB_SCOPES;
  process.env.INTERNAL_JOB_TOKEN =
    "integration-test-token-012345678901234567890123";
  process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
  let verifiedAppTx: unknown;
  try {
    const service = serviceCapabilityForCli("provisioning.jobs.run");
    const serviceContext = issuePurchaseServiceContext({
      operationId: refundOrder.billingOperationId,
      identity: {
        workspaceId: actor.workspaceId,
        initiatorUserId: actor.actorId,
        role: "owner",
        service,
      } as never,
    });
    const provider: PurchasePaymentProvider = {
      createCheckout: async () => ({
        url: "https://checkout.invalid",
        paymentId: "session-test",
      }),
      retrieve: async (binding, payment) => ({
        provider: "stripe",
        providerPaymentId: payment.providerPaymentId,
        currency: binding.currency,
        amountMinor: binding.amountMinor,
        paidMinor: binding.amountMinor,
        authorizedMinor: "0",
        authorizationExpiresAt: null,
        authorizationValid: false,
        refundedMinor: "0",
        canceled: false,
        settled: true,
      }),
      cancel: async () => {},
      refund: async () => "refund-test",
      capture: async () => {},
    };
    const purchaseActions = createPurchasePaymentActions({
      repository: createPostgresPurchasePaymentRepository(
        database as unknown as BillingDatabase,
      ),
      provider,
      authorize: async () => {},
      supplierEvidence: {
        verifyDeliveredOrder: async (transaction, evidence) => {
          verifiedAppTx = transaction;
          return verifyProvisioningDeliveryOnAppTx(transaction, evidence);
        },
      },
    });
    const settled = await purchaseActions.captureVerifiedPurchase(
      serviceContext,
      {
        operationId: refundOrder.billingOperationId,
        expectedVersion: 4,
        requestId: "00000000-0000-4000-8000-000000000077",
        supplierEvidenceId: deliveryEvent.id,
      },
    );
    expect(settled.state).toBe("paid");
    expect(settled.paidMinor).toBe("1200");
    expect(settled.evidenceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(verifiedAppTx).toBeTruthy();
    await runner.recordPaymentCapture(capture, {
      status: "confirmed",
      evidenceRef: settled.evidenceId,
    });
  } finally {
    if (priorJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = priorJobToken;
    if (priorJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = priorJobScopes;
  }
  await databaseClient
    .update(provisioningUnits)
    .set({ secretRef: "secret://integration-unit" })
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
  const orderAfterCapture = await repository.getOrder({
    workspaceId: actor.workspaceId,
    orderId: refundOrder.orderId,
  });
  if (!orderAfterCapture) throw new Error("refund test order missing");
  expect(orderAfterCapture).toMatchObject({
    id: refundOrder.orderId,
    fulfillment: "fulfilled",
    payment: "confirmed",
    recovery: "clear",
  });
  await (database as any).transaction((transaction: AppTx) =>
    repository.assign({
      transaction,
      actor,
      orderId: refundOrder.orderId,
      expectedVersion: orderAfterCapture.version,
      idempotencyKey: "refund-assign-key",
      requestHash: "refund-assign-hash",
    }),
  );
  const refundOperationId = crypto.randomUUID();
  await databaseClient.insert(provisioningOperations).values({
    workspaceId: actor.workspaceId,
    orderId: refundOrder.orderId,
    kind: "refund",
    operationId: refundOperationId,
    providerNamespace: "purchase-payment",
    requestHash: "refund-evidence",
    dispatchStatus: "queued",
  });
  await databaseClient.insert(provisioningOutbox).values({
    workspaceId: actor.workspaceId,
    orderId: refundOrder.orderId,
    topic: "provisioning.payment.cancel_or_refund",
    idempotencyKey: `refund:${refundOperationId}`,
    payload: { operationId: refundOperationId },
  });
  const refundJob = await runner.claimNext({
    workerId: "refund-worker",
    leaseMilliseconds: 10_000,
  });
  if (refundJob?.kind !== "payment.cancel_or_refund")
    throw new Error("refund operation was not claimed");
  await runner.recordPaymentCancellation(refundJob, {
    status: "confirmed",
    paymentState: "refunded",
    evidenceRef: "refund-evidence",
  });
  const released = await repository.listAssignments({
    workspaceId: actor.workspaceId,
    limit: 10,
  });
  expect(
    released.items.some(
      (item) =>
        item.orderId === refundOrder.orderId && item.state === "released",
    ),
  ).toBe(true);
  const [quarantinedUnit] = await databaseClient
    .select()
    .from(provisioningUnits)
    .where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"))
    .limit(1);
  expect(quarantinedUnit.state).toBe("quarantined");

  const [localCaptureOffer] = await repository.synchronizeSupplierOffers({
    supplierId: "supplier-local-capture",
    offers: [
      {
        externalOfferId: "offer-local-capture",
        platform: "instagram",
        version: 1,
        attributes: { region: "US" },
        priceMinor: 1400,
        currency: "USD",
        availableCount: 1,
        verifiedAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 60_000).toISOString(),
        availability: "local",
        sourceEvidenceRef: "local-capture-catalog-evidence",
      },
    ],
  });
  if (!localCaptureOffer) throw new Error("local capture offer missing");
  await databaseClient.insert(provisioningUnits).values({
    supplierId: "supplier-local-capture",
    externalUnitId: "local-capture-unit",
    offerId: localCaptureOffer.id,
    platform: "instagram",
    state: "available",
    sourceEvidenceRef: "local-capture-ingestion-evidence",
  });
  const localCaptureOrder = create(
    "create-local-capture",
    "00000000-0000-4000-8000-000000000016",
  );
  await databaseClient.transaction((transaction: AppTx) =>
    repository.createOrder({
      ...localCaptureOrder,
      supplierId: "supplier-local-capture",
      offerId: localCaptureOffer.id,
      offerVersion: localCaptureOffer.version,
      quotedPriceMinor: localCaptureOffer.priceMinor,
      currency: localCaptureOffer.currency,
      transaction,
    }),
  );
  const localCapturePayment = await runner.claimNext({
    workerId: "local-capture-worker",
    leaseMilliseconds: 10_000,
  });
  if (localCapturePayment?.kind !== "payment.reserve")
    throw new Error("local capture payment job missing");
  await runner.recordPaymentReservation(localCapturePayment, {
    authorizationRef: "local-capture-auth",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    evidenceRef: "local-capture-payment-evidence",
  });
  await databaseClient.execute(sql`
		insert into billing_purchase_payments(operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,authorized_minor,authorization_expires_at,provider_payment_id,evidence_version)
		values(${localCaptureOrder.billingOperationId},${actor.workspaceId},${actor.actorId},${localCaptureOrder.orderId},1400,'USD','authorized',1400,${new Date(Date.now() + 60_000).toISOString()},'local-capture-auth',4)
	`);
  const localCaptureSubmit = await runner.claimNext({
    workerId: "local-capture-worker",
    leaseMilliseconds: 10_000,
  });
  if (localCaptureSubmit?.kind !== "supplier.submit")
    throw new Error("local capture supplier job missing");
  await runner.recordSupplierOutcome(localCaptureSubmit, {
    operationId: localCaptureSubmit.operationId,
    status: "delivered",
    externalReference: "local-capture-supplier-ref",
    evidenceRef: "local-delivery-evidence",
    sourceVersion: "0",
    unitId: "local-capture-unit",
    platform: "instagram",
  });
  const [localCaptureEvent] = await databaseClient
    .select()
    .from(provisioningEvents)
    .where(
      eq(provisioningEvents.eventId, `${localCaptureSubmit.operationId}:0`),
    )
    .limit(1);
  await expect(
    databaseClient.transaction((transaction: unknown) =>
      verifyProvisioningDeliveryOnAppTx(transaction as never, {
        operationId: localCaptureOrder.billingOperationId,
        workspaceId: actor.workspaceId,
        orderId: localCaptureOrder.orderId,
        initiatorUserId: actor.actorId,
        supplierEvidenceId: localCaptureEvent.id,
      }),
    ),
  ).resolves.toMatchObject({
    verified: true,
    orderId: localCaptureOrder.orderId,
  });

  const pendingCheckout = create(
    "create-pending-checkout",
    "00000000-0000-4000-8000-000000000017",
  );
  await databaseClient
    .update(provisioningOutbox)
    .set({ status: "delivered", deliveredAt: new Date() });
  await (database as any).transaction((transaction: AppTx) =>
    repository.createOrder({ ...pendingCheckout, transaction }),
  );
  await databaseClient
    .update(provisioningOutbox)
    .set({ createdAt: new Date("2000-01-01T00:00:00.000Z") })
    .where(eq(provisioningOutbox.orderId, pendingCheckout.orderId));
  const pendingJob = await runner.claimNext({
    workerId: "pending-checkout-worker",
    leaseMilliseconds: 10_000,
  });
  if (pendingJob?.kind !== "payment.reserve")
    throw new Error("pending checkout lookup job missing");
  await runner.recordPaymentPending(pendingJob, "billing-intent-pending");
  const pendingOrderResult = await repository.getOrder({
    workspaceId: actor.workspaceId,
    orderId: pendingCheckout.orderId,
  });
  expect(pendingOrderResult?.payment).toBe("pending");
  expect(
    await databaseClient
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.orderId, pendingCheckout.orderId),
          eq(provisioningOperations.kind, "submit"),
        ),
      ),
  ).toHaveLength(0);

  // A pending Billing checkout is not terminal: the exact same operation must
  // remain available for bounded read-only reconciliation after authorization.
  await databaseClient
    .update(provisioningOutbox)
    .set({ nextAttemptAt: new Date("2000-01-01T00:00:00.000Z") })
    .where(eq(provisioningOutbox.orderId, pendingCheckout.orderId));
  const authorizationReconciliation = await runner.claimNext({
    workerId: "pending-checkout-reconcile-worker",
    leaseMilliseconds: 10_000,
  });
  expect(authorizationReconciliation).toMatchObject({
    kind: "payment.lookup",
    operationId: pendingCheckout.billingOperationId,
  });
  if (
    !authorizationReconciliation ||
    authorizationReconciliation.kind !== "payment.lookup"
  )
    throw new Error("pending checkout lookup was not retained");
  await runner.recordPaymentReservation(authorizationReconciliation, {
    authorizationRef: "authorization-after-pending",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    evidenceRef: "authorization-after-pending-evidence",
  });
  const authorizedPendingOrder = await repository.getOrder({
    workspaceId: actor.workspaceId,
    orderId: pendingCheckout.orderId,
  });
  expect(authorizedPendingOrder).toMatchObject({ payment: "pending" });
  expect(
    await databaseClient
      .select({
        billingAuthorizationRef: provisioningOrders.billingAuthorizationRef,
      })
      .from(provisioningOrders)
      .where(eq(provisioningOrders.id, pendingCheckout.orderId)),
  ).toEqual([{ billingAuthorizationRef: "authorization-after-pending" }]);
  expect(
    await databaseClient
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.orderId, pendingCheckout.orderId),
          eq(provisioningOperations.kind, "submit"),
        ),
      ),
  ).toHaveLength(1);
}

describe("provisioning Drizzle repository integration", () => {
  it("runs offer/order/outbox lifecycle and idempotent replay against embedded PostgreSQL", async () => {
    const pg = new PGlite();
    try {
      await pg.exec(auditFixture);
      await pg.exec(migration);
      const database = drizzlePglite(pg);
      await verifyRepositoryLifecycle(database);
    } finally {
      await pg.close();
    }
  }, 30_000);

  const databaseUrl = process.env.TEST_DATABASE_URL;
  const nativeAllowed = (() => {
    if (!databaseUrl) return false;
    try {
      const url = new URL(databaseUrl);
      return (
        ["localhost", "127.0.0.1", "::1"].includes(url.hostname) &&
        (/test|slowlane|provision/i.test(url.pathname) ||
          url.pathname === "/backend_reschedule")
      );
    } catch {
      return false;
    }
  })();
  const nativeTest = nativeAllowed ? it : it.skip;
  nativeTest(
    "runs repository lifecycle against an explicitly named local TEST_DATABASE_URL",
    async () => {
      if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
      const schemaName = `provisioning_it_${crypto.randomUUID().replaceAll("-", "")}`;
      const client = postgres(databaseUrl, { max: 1 });
      try {
        await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
        await client.unsafe(`SET search_path TO "${schemaName}"`);
        await client.unsafe(auditFixture);
        await client.unsafe(migration);
        await verifyRepositoryLifecycle(drizzlePostgres(client));
      } finally {
        await client
          .unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
          .catch(() => []);
        await client.end({ timeout: 1 });
      }
    },
    30_000,
  );
  nativeTest(
    "serializes native two-client request, stock, reservation, and cancel/submit contention",
    async () => {
      if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");
      const schemaName = `provisioning_race_${crypto.randomUUID().replaceAll("-", "")}`;
      const firstClient = postgres(databaseUrl, { max: 1 });
      const secondClient = postgres(databaseUrl, { max: 1 });
      try {
        await firstClient.unsafe(`CREATE SCHEMA "${schemaName}"`);
        await Promise.all([
          firstClient.unsafe(`SET search_path TO "${schemaName}"`),
          secondClient.unsafe(`SET search_path TO "${schemaName}"`),
        ]);
        await firstClient.unsafe(auditFixture);
        await firstClient.unsafe(migration);
        const firstDb = drizzlePostgres(firstClient, { schema: appSchema });
        const secondDb = drizzlePostgres(secondClient, { schema: appSchema });
        const firstRepository = createDrizzleProvisioningRepository(firstDb);
        const secondRepository = createDrizzleProvisioningRepository(secondDb);
        await firstClient.unsafe(
          `insert into users (id, email) values ('${actor.actorId}', 'race@example.invalid'); insert into identity_workspaces (id, name, owner_user_id) values ('${actor.workspaceId}', 'Race', '${actor.actorId}'); insert into identity_memberships (workspace_id, user_id) values ('${actor.workspaceId}', '${actor.actorId}')`,
        );
        const [offer] = await firstRepository.synchronizeSupplierOffers({
          supplierId: "supplier-race",
          offers: [
            {
              externalOfferId: "offer-race",
              platform: "tiktok",
              version: 1,
              attributes: { region: "US" },
              priceMinor: 1200,
              currency: "USD",
              availableCount: 2,
              verifiedAt: new Date().toISOString(),
              validUntil: new Date(Date.now() + 60_000).toISOString(),
              availability: "indicative",
              sourceEvidenceRef: "race-catalog-evidence",
            },
          ],
        });
        if (!offer) throw new Error("native race offer missing");
        const orderInput = {
          actor,
          identityActor,
          supplierReady: () => true,
          supplierId: "supplier-race",
          purchaseAdmission: testAdmission,
          orderId: "00000000-0000-4000-8000-000000000031",
          operationId: "00000000-0000-4000-8000-000000000032",
          billingOperationId: "00000000-0000-4000-8000-000000000033",
          offerId: offer.id,
          offerVersion: offer.version,
          quotedPriceMinor: offer.priceMinor,
          currency: offer.currency,
          idempotencyKey: "native-race-create",
          requestHash: "native-race-create-hash",
        };
        const creates = await Promise.all([
          firstDb.transaction((transaction) =>
            firstRepository.createOrder({ ...orderInput, transaction }),
          ),
          secondDb.transaction((transaction) =>
            secondRepository.createOrder({ ...orderInput, transaction }),
          ),
        ]);
        expect(creates.filter((result) => result.replayed).length).toBe(1);
        const firstRunner = createDrizzleProvisioningRunnerStore(
          firstDb,
          (_job, run) => firstDb.transaction(run),
        );
        const secondRunner = createDrizzleProvisioningRunnerStore(
          secondDb,
          (_job, run) => secondDb.transaction(run),
        );
        const initialClaims = await Promise.all([
          firstRunner.claimNext({
            workerId: "race-a",
            leaseMilliseconds: 10_000,
          }),
          secondRunner.claimNext({
            workerId: "race-b",
            leaseMilliseconds: 10_000,
          }),
        ]);
        expect(
          initialClaims.filter((job) => job?.kind === "payment.reserve"),
        ).toHaveLength(1);
        const reservationIndex = initialClaims.findIndex(
          (job) => job?.kind === "payment.reserve",
        );
        const reservation = initialClaims[reservationIndex];
        if (!reservation || reservation.kind !== "payment.reserve")
          throw new Error("native reservation claim missing");
        await (reservationIndex === 0
          ? firstRunner
          : secondRunner
        ).recordPaymentReservation(reservation, {
          authorizationRef: "native-auth",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          evidenceRef: "native-auth-evidence",
        });
        const currentOrder = await firstRepository.getOrder({
          workspaceId: actor.workspaceId,
          orderId: orderInput.orderId,
        });
        if (!currentOrder) throw new Error("native contention order missing");
        const cancel = (
          repository: typeof firstRepository,
          db: typeof firstDb,
        ) =>
          db.transaction((transaction) =>
            repository.requestCancellation({
              transaction,
              actor,
              operationId: "00000000-0000-4000-8000-000000000034",
              orderId: orderInput.orderId,
              expectedVersion: currentOrder.version,
              idempotencyKey: "native-race-cancel",
              requestHash: "native-race-cancel-hash",
            }),
          );
        const [submitClaims, cancellations] = await Promise.all([
          Promise.all([
            firstRunner.claimNext({
              workerId: "race-a",
              leaseMilliseconds: 10_000,
            }),
            secondRunner.claimNext({
              workerId: "race-b",
              leaseMilliseconds: 10_000,
            }),
          ]),
          Promise.all([
            cancel(firstRepository, firstDb),
            cancel(secondRepository, secondDb),
          ]),
        ]);
        expect(cancellations.filter((result) => result.replayed).length).toBe(
          1,
        );
        const immediateFollowupClaims = await Promise.all([
          firstRunner.claimNext({
            workerId: "race-a",
            leaseMilliseconds: 10_000,
          }),
          secondRunner.claimNext({
            workerId: "race-b",
            leaseMilliseconds: 10_000,
          }),
        ]);
        const allClaims = [...submitClaims, ...immediateFollowupClaims];
        expect(
          allClaims.filter((job) => job?.kind === "supplier.submit").length,
        ).toBeLessThanOrEqual(1);
        if (cancellations[0]?.dispatched) {
          expect(
            allClaims.filter((job) => job?.kind === "supplier.cancel"),
          ).toHaveLength(1);
        } else {
          expect(
            allClaims.filter((job) => job?.kind === "supplier.submit"),
          ).toHaveLength(0);
          expect(
            allClaims.filter((job) => job?.kind === "payment.cancel_or_refund"),
          ).toHaveLength(1);
        }

        const [localOffer] = await firstRepository.synchronizeSupplierOffers({
          supplierId: "supplier-race",
          offers: [
            {
              externalOfferId: "offer-race-single-stock",
              platform: "instagram",
              version: 1,
              attributes: { region: "US" },
              priceMinor: 1500,
              currency: "USD",
              availableCount: 1,
              verifiedAt: new Date().toISOString(),
              validUntil: new Date(Date.now() + 60_000).toISOString(),
              availability: "local",
              sourceEvidenceRef: "race-local-catalog-evidence",
            },
          ],
        });
        if (!localOffer) throw new Error("native local stock offer missing");
        await firstDb.insert(provisioningUnits).values({
          supplierId: "supplier-race",
          externalUnitId: "native-single-unit",
          offerId: localOffer.id,
          platform: "instagram",
          state: "available",
          sourceEvidenceRef: "native-single-unit-evidence",
        });
        const localOrder = (suffix: string) => ({
          actor,
          identityActor,
          supplierReady: () => true,
          supplierId: "supplier-race",
          purchaseAdmission: testAdmission,
          orderId: `00000000-0000-4000-8000-00000000004${suffix}`,
          operationId: `00000000-0000-4000-8000-00000000005${suffix}`,
          billingOperationId: `00000000-0000-4000-8000-00000000006${suffix}`,
          offerId: localOffer.id,
          offerVersion: localOffer.version,
          quotedPriceMinor: localOffer.priceMinor,
          currency: localOffer.currency,
          idempotencyKey: `native-stock-${suffix}`,
          requestHash: `native-stock-hash-${suffix}`,
        });
        const stockRace = await Promise.allSettled([
          firstDb.transaction((transaction) =>
            firstRepository.createOrder({
              ...localOrder("1"),
              transaction,
            }),
          ),
          secondDb.transaction((transaction) =>
            secondRepository.createOrder({
              ...localOrder("2"),
              transaction,
            }),
          ),
        ]);
        expect(
          stockRace.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          stockRace.filter((result) => result.status === "rejected"),
        ).toHaveLength(1);
      } finally {
        await Promise.all([
          firstClient
            .unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
            .catch(() => []),
          secondClient.end({ timeout: 1 }),
          firstClient.end({ timeout: 1 }),
        ]);
      }
    },
    45_000,
  );
});
