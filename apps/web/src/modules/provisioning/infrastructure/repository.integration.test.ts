import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
	createDrizzleProvisioningRepository,
	createDrizzleProvisioningRunnerStore,
} from "./drizzle-provisioning-repository";
import {
	provisioningEvents,
	provisioningOperations,
	provisioningOutbox,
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
CREATE TABLE identity_audit_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES identity_workspaces(id), actor_user_id uuid REFERENCES users(id), actor_kind varchar(8) NOT NULL, action varchar(100) NOT NULL, target_type varchar(40) NOT NULL, target_id varchar(120) NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());
`;
const actor = {
	actorId: "00000000-0000-4000-8000-000000000003",
	workspaceId: "00000000-0000-4000-8000-000000000001",
	role: "owner" as const,
};

async function verifyRepositoryLifecycle(database: unknown) {
	const repository = createDrizzleProvisioningRepository(database as never);
	await (database as any).execute(
		sql`insert into users (id, email) values (${actor.actorId}::uuid, 'test@example.invalid') on conflict (id) do nothing`,
	);
	await (database as any).execute(
		sql`insert into identity_workspaces (id, name, owner_user_id) values (${actor.workspaceId}::uuid, 'Integration', ${actor.actorId}::uuid) on conflict (id) do nothing`,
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
		orderId,
		operationId: crypto.randomUUID(),
		billingOperationId: crypto.randomUUID(),
		offerId: offer.id,
		offerVersion: offer.version,
		quotedPriceMinor: offer.priceMinor,
		currency: offer.currency,
		idempotencyKey,
		requestHash: `hash:${idempotencyKey}`,
		billingAuthorizationRef: null,
	});
	const first = create("create-test-1", "00000000-0000-4000-8000-000000000011");
	const created = await (database as any).transaction((transaction: unknown) =>
		repository.createOrder({ ...first, transaction }),
	);
	const replay = await (database as any).transaction((transaction: unknown) =>
		repository.createOrder({
			...first,
			orderId: "00000000-0000-4000-8000-000000000099",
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
		(job, run) => (database as any).transaction(run),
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
		(transaction: unknown) =>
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
	const staleOrder = await (database as any).transaction(
		(transaction: unknown) => repository.createOrder({ ...stale, transaction }),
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

	const refundOrder = create(
		"create-test-refund",
		"00000000-0000-4000-8000-000000000013",
	);
	await (database as any).transaction((transaction: unknown) =>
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
	await runner.recordSupplierOutcome(refundSubmit, {
		operationId: refundSubmit.operationId,
		status: "accepted",
		externalReference: "refund-supplier-ref",
		sourceVersion: "1",
	});
	await databaseClient
		.update(provisioningOutbox)
		.set({ nextAttemptAt: new Date(0) })
		.where(
			and(
				eq(provisioningOutbox.orderId, refundOrder.orderId),
				eq(provisioningOutbox.topic, "provisioning.supplier.lookup"),
			),
		);
	const refundLookup = await runner.claimNext({
		workerId: "refund-worker",
		leaseMilliseconds: 10_000,
	});
	if (refundLookup?.kind !== "supplier.lookup")
		throw new Error("refund test supplier lookup was not claimed");
	await runner.recordSupplierOutcome(refundLookup, {
		operationId: refundLookup.operationId,
		status: "delivered",
		externalReference: "refund-supplier-ref",
		evidenceRef: "delivered-evidence",
		sourceVersion: "2",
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
	await runner.recordPaymentCapture(capture, {
		status: "confirmed",
		evidenceRef: "captured-payment",
	});
	await databaseClient
		.update(provisioningUnits)
		.set({ secretRef: "secret://integration-unit" })
		.where(eq(provisioningUnits.externalUnitId, "supplier-unit-refund"));
	const orderAfterCapture = await repository.getOrder({
		workspaceId: actor.workspaceId,
		orderId: refundOrder.orderId,
	});
	if (!orderAfterCapture) throw new Error("refund test order missing");
	await (database as any).transaction((transaction: unknown) =>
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
				/test|slowlane|provision/i.test(url.pathname)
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
});
