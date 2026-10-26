import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { readFile } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli, withServiceWorkspaceMutation } from "@/lib/jobs/service";
import * as schema from "@/lib/db/schema";
import { createDrizzleProvisioningRunnerStore } from "./drizzle-provisioning-repository";
import { provisioningEvents, provisioningOperations, provisioningOrders, provisioningOutbox } from "./schema";

const binding = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/db")>();
	return { ...actual, getDb: () => binding.database as AppDb };
});

const nativeUrl = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_DATABASE_URL;
const nativeOid = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_DATABASE_OID;
const nativeOptIn = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_NATIVE_OPT_IN;
const nativeServerCidr = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_SERVER_CIDR;
const nativeServerPort = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_SERVER_PORT;
const nativePostmasterStart = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_POSTMASTER_START;
const nativeTargetName = "slowlane_test_ordinary_job_tuple_20261026";

const migrationFiles = [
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

const migrationHashes: Record<(typeof migrationFiles)[number], string> = {
	"0000_create_users.sql": "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
	"0001_sudden_salo.sql": "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
	"0002_identity_foundation.sql": "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
	"0003_brand.sql": "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
	"0004_intelligence.sql": "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
	"0005_planning.sql": "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
	"0006_creative.sql": "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
	"0007_publishing.sql": "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
	"0008_advertising.sql": "2322a57c46b5374630af7df3dab9190f196158e3b0b65436180e479e69d9114f4",
	"0009_performance.sql": "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
	"0010_billing.sql": "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
	"0011_provisioning.sql": "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
	"0012_billing_resource_allocation_workspace_id_unique.sql": "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de",
};

type NativeConfig = {
	url: string;
	databaseOid: string;
	serverCidr: string;
	serverPort: number;
	postmasterStart: string;
};

function parseNativeConfig(input: {
	url?: string;
	databaseOid?: string;
	optIn?: string;
	serverCidr?: string;
	serverPort?: string;
	postmasterStart?: string;
}): NativeConfig {
	if (
		input.optIn !== "root-approved-local-only" ||
		!input.url ||
		!input.databaseOid ||
		!input.serverCidr ||
		!input.serverPort ||
		!input.postmasterStart
	)
		throw new Error("Root-approved native target identity is required");
	let url: URL;
	try {
		url = new URL(input.url);
	} catch {
		throw new Error("Native provisioning target URL is invalid");
	}
	const cidrAddress = input.serverCidr.split("/")[0] ?? "";
	const serverPort = Number(input.serverPort);
	if (
		!["postgres:", "postgresql:"].includes(url.protocol) ||
		url.hostname !== "127.0.0.1" ||
		url.port !== "55432" ||
		url.pathname !== `/${nativeTargetName}` ||
		decodeURIComponent(url.username) !== "slowlane_test" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		!/^[1-9][0-9]*$/.test(input.databaseOid) ||
		!Number.isSafeInteger(Number(input.databaseOid)) ||
		isIP(cidrAddress) !== 4 ||
		input.serverCidr !== `${cidrAddress}/32` ||
		!Number.isSafeInteger(serverPort) ||
		serverPort < 1 ||
		serverPort > 65_535 ||
		input.postmasterStart.length < 10 ||
		input.postmasterStart.length > 64
	)
		throw new Error("Native provisioning target identity is not the reviewed local target");
	return {
		url: input.url,
		databaseOid: input.databaseOid,
		serverCidr: input.serverCidr,
		serverPort,
		postmasterStart: input.postmasterStart,
	};
}

describe("ordinary provisioning native target guard", () => {
	it("rejects password, URL overrides, wrong target, and unpinned server identity before connecting", () => {
		const common = {
			url: `postgres://slowlane_test@127.0.0.1:55432/${nativeTargetName}`,
			databaseOid: "12345",
			optIn: "root-approved-local-only",
			serverCidr: "127.0.0.1/32",
			serverPort: "55432",
			postmasterStart: "2026-10-26 00:00:00+00",
		};
		expect(() => parseNativeConfig({ ...common, url: common.url.replace("slowlane_test@", "slowlane_test:secret@") })).toThrow();
		expect(() => parseNativeConfig({ ...common, url: `${common.url}?sslmode=disable` })).toThrow();
		expect(() => parseNativeConfig({ ...common, url: common.url.replace(nativeTargetName, "postgres") })).toThrow();
		expect(() => parseNativeConfig({ ...common, serverCidr: "127.0.0.1" })).toThrow();
	});
});

describe.skipIf(!nativeUrl || !nativeOid || !nativeServerCidr || !nativeServerPort || !nativePostmasterStart || nativeOptIn !== "root-approved-local-only")(
	"guarded native ordinary provisioning job tuple",
	() => {
		let admin: ReturnType<typeof postgres> | undefined;
		let client: ReturnType<typeof postgres> | undefined;
		let database: ReturnType<typeof drizzle<typeof schema>> | undefined;
		let runner: ReturnType<typeof createDrizzleProvisioningRunnerStore> | undefined;
		let capability: ReturnType<typeof serviceCapabilityForCli> | undefined;
		let schemaCreated = false;
		const testSchema = `ordinary_tuple_${crypto.randomUUID().replaceAll("-", "")}`;
		const ownerId = "10000000-0000-4000-8000-000000000001";
		const workspaceId = "20000000-0000-4000-8000-000000000001";
		const secondWorkspaceId = "20000000-0000-4000-8000-000000000002";
		const offerId = "50000000-0000-4000-8000-000000000001";
		let idCounter = 10;
		const outbound = vi.fn(() => {
			throw new Error("Provider and external HTTP calls are forbidden in this fixture");
		});

		function newId(): string {
			idCounter += 1;
			return `70000000-0000-4000-8000-${String(idCounter).padStart(12, "0")}`;
		}

		function currentDb() {
			if (!database) throw new Error("Guarded native database is not initialized");
			return database;
		}

		function currentClient() {
			if (!client) throw new Error("Guarded native client is not initialized");
			return client;
		}

		async function seedOrder(input: {
			id?: string;
			workspaceId?: string;
			creatorId?: string;
			kind?: string;
			operationId?: string;
			namespace?: string;
			topic?: string;
			payload?: unknown;
			createdAt?: string;
			externalReference?: string | null;
			billingAuthorizationRef?: string | null;
			quoteSnapshot?: Record<string, unknown>;
			noOutbox?: boolean;
		}) {
			const client = currentClient();
			const localOrder = input.id ?? newId();
			const localWorkspace = input.workspaceId ?? workspaceId;
			const operationId = input.operationId ?? newId();
			const topic = input.topic ?? "provisioning.payment.reserve";
			const namespace = input.namespace ?? (topic.startsWith("provisioning.supplier.") ? "supplier" : "purchase-payment");
			const kind = input.kind ?? (topic.startsWith("provisioning.supplier.") ? "submit" : "checkout");
			const eventId = newId();
			const payload = input.payload ?? {
				orderId: localOrder,
				operationId,
				nextOperationId: newId(),
			};
			const snapshot = input.quoteSnapshot ?? {
				supplierId: "ordinary-tuple-supplier",
				externalOfferId: "ordinary-tuple-offer",
				availabilityMode: "indicative",
				platform: "tiktok",
				attributes: {},
				priceMinor: 1000,
				currency: "USD",
			};
			await client.begin(async (tx) => {
				await tx`
					insert into provisioning_orders
					(id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot,billing_authorization_ref,billing_authorization_expires_at)
					values (${localOrder},${localWorkspace},${input.creatorId ?? ownerId},${offerId},1,1000,'USD',${JSON.stringify(snapshot)}::jsonb,${input.billingAuthorizationRef === undefined ? (kind === "submit" ? "tuple-auth" : null) : input.billingAuthorizationRef},${input.billingAuthorizationRef || kind === "submit" ? new Date(Date.now() + 86_400_000) : null})
				`;
				await tx`
					insert into provisioning_operations
					(workspace_id,order_id,kind,operation_id,generation,provider_namespace,request_hash,dispatch_status,external_reference)
					values (${localWorkspace},${localOrder},${kind},${operationId},1,${namespace},'tuple-fixture-request','queued',${input.externalReference ?? null})
				`;
				if (!input.noOutbox) await tx`
					insert into provisioning_outbox
					(event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
					values (${eventId},${localWorkspace},${localOrder},${topic},${`ordinary-tuple:${eventId}`},${JSON.stringify(payload)}::jsonb,'pending',${input.createdAt ?? new Date().toISOString()})
				`;
			});
			return { orderId: localOrder, workspaceId: localWorkspace, operationId, eventId, topic };
		}

		async function seedOutboxPointingAt(input: {
			localOrderId: string;
			localWorkspaceId?: string;
			foreignOperationId: string;
			createdAt: string;
		}) {
			const eventId = newId();
			await currentClient()`
				insert into provisioning_outbox
				(event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
				values (${eventId},${input.localWorkspaceId ?? workspaceId},${input.localOrderId},'provisioning.payment.reserve',${`ordinary-tuple:${eventId}`},${JSON.stringify({ orderId: input.localOrderId, operationId: input.foreignOperationId, nextOperationId: newId() })}::jsonb,'pending',${input.createdAt})
			`;
			return eventId;
		}

		async function createRunner() {
			const serviceCapability = capability;
			if (!serviceCapability) throw new Error("Guarded service capability is not initialized");
			return createDrizzleProvisioningRunnerStore(currentDb() as unknown as AppDb, (job, run) =>
				withServiceWorkspaceMutation(serviceCapability, job, "owner", (tx) => run(tx)),
			);
		}

		beforeAll(async () => {
			const config = parseNativeConfig({
				url: nativeUrl,
				databaseOid: nativeOid,
				optIn: nativeOptIn,
				serverCidr: nativeServerCidr,
				serverPort: nativeServerPort,
				postmasterStart: nativePostmasterStart,
			});
			const migrationTexts = await Promise.all(migrationFiles.map(async (file) => {
				const contents = await readFile(new URL(`../../../../drizzle/${file}`, import.meta.url), "utf8");
				const digest = createHash("sha256").update(contents).digest("hex");
				if (digest !== migrationHashes[file]) throw new Error(`Canonical migration changed: ${file}`);
				return [file, contents] as const;
			}));
			admin = postgres(config.url, {
				max: 1, prepare: false, connect_timeout: 10,
				connection: { application_name: "ordinary-tuple-guard", statement_timeout: 10_000, lock_timeout: 3_000 },
				onnotice: () => {},
			});
			const [target] = await admin`
				select current_database() as database_name,d.oid::text as database_oid,
					session_user as session_user,current_user as current_user,
					pg_get_userbyid(d.datdba) as database_owner,
					current_setting('server_version_num')::int as version_num,
					inet_server_addr()::text as server_address,inet_server_port() as server_port,
					pg_postmaster_start_time()::text as postmaster_start
				from pg_database d where d.datname=current_database()
			`;
			if (
				target?.database_name !== nativeTargetName || target.database_oid !== config.databaseOid ||
				target.session_user !== "slowlane_test" || target.current_user !== "slowlane_test" ||
				target.database_owner !== "slowlane_test" || target.version_num !== 180006 ||
				`${target.server_address}/32` !== config.serverCidr || target.server_port !== config.serverPort ||
				target.postmaster_start !== config.postmasterStart
			)
				throw new Error("Native server, database, postmaster, role, or owner identity changed");
			await admin.unsafe(`create schema "${testSchema}"`);
			schemaCreated = true;
			const [emptyProfile] = await admin`
				select count(*)::int as relation_count from pg_class c
				join pg_namespace n on n.oid=c.relnamespace
				where n.nspname=${testSchema} and c.relkind in ('r','p','v','m','S','f')
			`;
			if (emptyProfile?.relation_count !== 0)
				throw new Error("Newly owned native schema was not empty before canonical migrations");
			client = postgres(config.url, {
				max: 4, prepare: false, connect_timeout: 10,
				connection: { search_path: testSchema, application_name: `ordinary-tuple-${testSchema.slice(-10)}`, statement_timeout: 15_000, lock_timeout: 3_000 },
				onnotice: () => {},
			});
			database = drizzle(client, { schema });
			binding.database = database as unknown as AppDb;
			for (const [file, canonical] of migrationTexts) {
				let migration = canonical;
				if (file === "0002_identity_foundation.sql")
					migration = migration.replaceAll('"public".', `"${testSchema}".`);
				for (const statement of migration.split(/-->\s*statement-breakpoint/g).map((part) => part.trim()).filter(Boolean))
					await currentClient().unsafe(statement);
			}
			await currentClient().begin(async (tx) => {
				await tx`insert into users (id,email,clerk_user_id) values (${ownerId},'ordinary-tuple-owner@example.invalid','ordinary-tuple-owner')`;
				await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceId},'ordinary tuple workspace',${ownerId}),(${secondWorkspaceId},'ordinary tuple second workspace',${ownerId})`;
				await tx`insert into identity_memberships (id,workspace_id,user_id) values (${newId()},${workspaceId},${ownerId}),(${newId()},${secondWorkspaceId},${ownerId})`;
				await tx`insert into provisioning_offers (id,supplier_id,external_offer_id,platform,version,attributes,price_minor,currency,available_count,verified_at,valid_until,active,source_evidence_ref,availability_mode) values (${offerId},'ordinary-tuple-supplier','ordinary-tuple-offer','tiktok',1,'{}'::jsonb,1000,'USD',1,now(),now()+interval '1 day',true,'tuple-catalog','indicative')`;
			});
			vi.stubEnv("INTERNAL_JOB_TOKEN", "ordinary-tuple-native-capability-token-0000000000000000");
			vi.stubEnv("INTERNAL_JOB_SCOPES", "provisioning.jobs.run");
			capability = serviceCapabilityForCli("provisioning.jobs.run");
			runner = await createRunner();
			vi.stubGlobal("fetch", outbound);
		}, 180_000);

		afterAll(async () => {
			const cleanupErrors: unknown[] = [];
			const deadline = Date.now() + 20_000;
			const close = async (action: () => Promise<unknown>) => {
				if (Date.now() >= deadline) throw new Error("Native cleanup deadline expired before next operation");
				await action();
			};
			try {
				expect(outbound).not.toHaveBeenCalled();
			} catch (error) {
				cleanupErrors.push(error);
			} finally {
				vi.unstubAllGlobals();
				vi.unstubAllEnvs();
				binding.database = undefined;
				for (const action of [
					async () => { if (client) await close(() => client!.end({ timeout: 5 })); },
					async () => { if (admin && schemaCreated) await close(() => admin!.unsafe(`drop schema if exists "${testSchema}" cascade`)); },
					async () => { if (admin) await close(() => admin!.end({ timeout: 5 })); },
				]) {
					try { await action(); } catch (error) { cleanupErrors.push(error); }
				}
			}
			if (cleanupErrors.length === 1) throw cleanupErrors[0];
			if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, "Native tuple assertion or cleanup failed");
		});

		it("claims valid work past eleven unchanged foreign-operation candidates and accepts a genuine same-operation result", async () => {
			const invalidOrder = newId();
			await currentClient()`
				insert into provisioning_orders (id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot)
				values (${invalidOrder},${workspaceId},${ownerId},${offerId},1,1000,'USD','{}'::jsonb)
			`;
			const base = Date.now() - 60_000;
			const invalidOutboxes: string[] = [];
			const foreignOperationIds: string[] = [];
			for (let index = 0; index < 11; index += 1) {
				const foreignWorkspace = index % 2 === 0 ? workspaceId : secondWorkspaceId;
				const foreignTuple = await seedOrder({ workspaceId: foreignWorkspace, noOutbox: true });
				foreignOperationIds.push(foreignTuple.operationId);
				invalidOutboxes.push(await seedOutboxPointingAt({
					localOrderId: invalidOrder,
					foreignOperationId: foreignTuple.operationId,
					createdAt: new Date(base + index).toISOString(),
				}));
			}
			const valid = await seedOrder({
				id: newId(),
				payload: undefined,
				createdAt: new Date(base + 1000).toISOString(),
			});
			const before = await currentDb().select().from(provisioningOutbox).where(inArray(provisioningOutbox.eventId, invalidOutboxes));
			const beforeForeignOperations = await currentDb().select().from(provisioningOperations).where(inArray(provisioningOperations.operationId, foreignOperationIds));
			const beforeInvalidOrder = await currentDb().select().from(provisioningOrders).where(eq(provisioningOrders.id, invalidOrder));
			const claimStore = runner ?? await createRunner();
			const job = await claimStore.claimNext({ workerId: "ordinary-native-worker", leaseMilliseconds: 30_000 });
			expect(job).toMatchObject({ id: expect.any(String), orderId: valid.orderId, operationId: valid.operationId, kind: "payment.reserve" });
			if (!job) throw new Error("valid job behind invalid tuple prefix was not claimed");
			await claimStore.markUnknown(job, "transport");
			const after = await currentDb().select().from(provisioningOutbox).where(inArray(provisioningOutbox.eventId, invalidOutboxes));
			expect(after).toEqual(before);
			expect(await currentDb().select().from(provisioningOperations).where(inArray(provisioningOperations.operationId, foreignOperationIds))).toEqual(beforeForeignOperations);
			expect(await currentDb().select().from(provisioningOrders).where(eq(provisioningOrders.id, invalidOrder))).toEqual(beforeInvalidOrder);
			const recreated = await createRunner();
			await expect(recreated.claimNext({ workerId: "ordinary-native-worker-2", leaseMilliseconds: 30_000 })).resolves.toBeNull();
			expect(outbound).not.toHaveBeenCalled();
		});

		it.each([
			["payment lookup", "provisioning.payment.lookup", "checkout", "purchase-payment", "payment.lookup"],
			["payment cancellation", "provisioning.payment.cancel_or_refund", "refund", "purchase-payment", "payment.cancel_or_refund"],
			["payment cancellation lookup", "provisioning.payment.cancel_lookup", "refund", "purchase-payment", "payment.cancel_lookup"],
			["payment capture", "provisioning.payment.capture", "handoff", "purchase-payment", "payment.capture"],
			["supplier lookup", "provisioning.supplier.lookup", "submit", "supplier", "supplier.lookup"],
			["supplier cancellation", "provisioning.supplier.cancel", "cancel", "supplier", "supplier.cancel"],
		] as const)("claims the valid %s route and records its unknown result through the genuine store", async (label, topic, kind, namespace, expectedKind) => {
			const routeOrderId = newId();
			const routeOperationId = newId();
			const payload: Record<string, unknown> = { orderId: routeOrderId, operationId: routeOperationId };
			if (topic === "provisioning.payment.lookup") payload.nextOperationId = newId();
			const isCapture = topic === "provisioning.payment.capture";
			if (isCapture) {
				payload.supplierEvidenceRef = "synthetic-delivery-evidence";
				payload.supplierEvidenceId = newId();
			}
			const tuple = await seedOrder({
				id: routeOrderId,
				operationId: routeOperationId,
				kind,
				namespace,
				topic,
				payload,
				billingAuthorizationRef: isCapture || kind === "submit" || kind === "refund" ? `auth-${label}` : null,
				externalReference: kind === "cancel" ? `supplier-ref-${label}` : null,
			});
			if (isCapture) {
				await currentClient()`
					update provisioning_orders set fulfillment_state='fulfilled'
					where id=${tuple.orderId}
				`;
				await currentClient()`
					insert into provisioning_units
					(supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref,origin_workspace_id,origin_order_id)
					values ('ordinary-tuple-supplier',${`unit-${label}`},${offerId},'tiktok','delivered','synthetic-delivery-evidence',${workspaceId},${tuple.orderId})
				`;
			}
			const claimStore = runner ?? await createRunner();
			const job = await claimStore.claimNext({ workerId: `route-worker-${label}`.slice(0, 128), leaseMilliseconds: 30_000 });
			if (!job || job.kind !== expectedKind || job.operationId !== tuple.operationId)
				throw new Error(`valid ${label} route was not claimed`);
			if (job.kind === "payment.cancel_or_refund" || job.kind === "payment.cancel_lookup")
				await claimStore.recordPaymentCancellation(job, { status: "unknown", paymentState: "failed" });
			else
				await claimStore.markUnknown(job, "transport");
			const [outbox] = await currentDb().select().from(provisioningOutbox).where(eq(provisioningOutbox.id, job.id));
			expect(outbox?.topic).toBe(
				topic === "provisioning.payment.capture" ? "provisioning.payment.capture_lookup"
					: topic === "provisioning.payment.cancel_or_refund" || topic === "provisioning.payment.cancel_lookup" ? "provisioning.payment.cancel_lookup"
						: topic === "provisioning.supplier.cancel" ? "provisioning.supplier.lookup"
							: topic,
			);
			if (topic === "provisioning.payment.capture")
				await expect(claimStore.claimNext({ workerId: "ordinary-native-capture-lookup", leaseMilliseconds: 30_000 })).resolves.toBeNull();
			expect(outbound).not.toHaveBeenCalled();
		});

		it.each([
			["same-workspace event", "same" as const, "match" as const],
			["same-workspace conflicting event", "same" as const, "different" as const],
			["cross-workspace event", "cross" as const, "match" as const],
			["cross-workspace conflicting event", "cross" as const, "different" as const],
			["null-owner event", "null" as const, "match" as const],
			["null-owner conflicting event", "null" as const, "different" as const],
		])("rejects a %s without changing either tuple or event", async (_label, ownership, digestMode) => {
			const foreignWorkspace = ownership === "cross" ? secondWorkspaceId : workspaceId;
			const foreign = await seedOrder({ workspaceId: foreignWorkspace, kind: "submit", namespace: "supplier", topic: "provisioning.supplier.submit", noOutbox: true });
			const local = await seedOrder({ kind: "submit", namespace: "supplier", topic: "provisioning.supplier.submit" });
			const claimStore = runner ?? await createRunner();
			const job = await claimStore.claimNext({ workerId: "supplier-native-worker", leaseMilliseconds: 30_000 });
			if (!job || job.kind !== "supplier.submit" || job.operationId !== local.operationId)
				throw new Error("target supplier job was not claimed from its genuine tuple");
			await expect(claimStore.recordPaymentCancellation(job as never, { status: "unknown", paymentState: "failed" })).rejects.toThrow();
			const result = {
				operationId: local.operationId,
				status: "rejected" as const,
			};
			const safePayload = {
				operationId: result.operationId,
				status: result.status,
				externalReference: null,
				evidenceRef: null,
				sourceVersion: null,
				unitId: null,
				platform: null,
			};
			const matchingDigest = createHash("sha256").update(JSON.stringify(safePayload)).digest("hex");
			const eventId = `${local.operationId}:rejected`;
			await currentClient()`
				insert into provisioning_events (provider_namespace,event_id,payload_digest,sanitized_payload,operation_id,processing_status)
				values ('supplier',${eventId},${digestMode === "match" ? matchingDigest : "foreign-payload-digest"},${JSON.stringify(safePayload)}::jsonb,${ownership === "null" ? null : foreign.operationId},'processed')
			`;
			const beforeEvent = await currentDb().select().from(provisioningEvents).where(eq(provisioningEvents.eventId, eventId));
			const beforeOrder = await currentDb().select().from(provisioningOrders).where(eq(provisioningOrders.id, local.orderId));
			const beforeOperation = await currentDb().select().from(provisioningOperations).where(eq(provisioningOperations.operationId, local.operationId));
			const beforeOutbox = await currentDb().select().from(provisioningOutbox).where(eq(provisioningOutbox.eventId, local.eventId));
			await expect(claimStore.recordSupplierOutcome(job, { ...result, operationId: foreign.operationId })).rejects.toThrow();
			await expect(claimStore.recordSupplierOutcome(job, result)).rejects.toThrow();
			expect(await currentDb().select().from(provisioningEvents).where(eq(provisioningEvents.eventId, eventId))).toEqual(beforeEvent);
			expect(await currentDb().select().from(provisioningOrders).where(eq(provisioningOrders.id, local.orderId))).toEqual(beforeOrder);
			expect(await currentDb().select().from(provisioningOperations).where(eq(provisioningOperations.operationId, local.operationId))).toEqual(beforeOperation);
			expect(await currentDb().select().from(provisioningOutbox).where(eq(provisioningOutbox.eventId, local.eventId))).toEqual(beforeOutbox);
				expect(outbound).not.toHaveBeenCalled();
			}, 180_000);
		});
