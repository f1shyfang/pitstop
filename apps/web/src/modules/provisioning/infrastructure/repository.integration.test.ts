import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import * as appSchema from "@/lib/db/schema";
import {
	createDrizzleProvisioningRepository,
	createDrizzleProvisioningRunnerStore,
} from "./drizzle-provisioning-repository";
import {
	provisioningEvents,
	provisioningOffers,
	provisioningOperations,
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
	await (database as any).transaction((transaction: unknown) =>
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
		(transaction: unknown) =>
			repository.createOrder({
				...localOrder,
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
	nativeTest(
		"serializes native two-client reservation and cancel dispatch contention",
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
					orderId: "00000000-0000-4000-8000-000000000031",
					operationId: "00000000-0000-4000-8000-000000000032",
					billingOperationId: "00000000-0000-4000-8000-000000000033",
					offerId: offer.id,
					offerVersion: offer.version,
					quotedPriceMinor: offer.priceMinor,
					currency: offer.currency,
					idempotencyKey: "native-race-create",
					requestHash: "native-race-create-hash",
					billingAuthorizationRef: null,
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
				const submitClaims = await Promise.all([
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
					submitClaims.filter((job) => job?.kind === "supplier.submit"),
				).toHaveLength(1);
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
				const cancellations = await Promise.all([
					cancel(firstRepository, firstDb),
					cancel(secondRepository, secondDb),
				]);
				expect(cancellations.filter((result) => result.replayed).length).toBe(
					1,
				);
				const cancelClaims = await Promise.all([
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
					cancelClaims.filter((job) => job?.kind === "supplier.cancel"),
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
