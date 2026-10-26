import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_DATABASE = "slowlane_test_provisioning_projection_20261026";
const connectionString =
  process.env.SLOWLANE_PROVISIONING_PROJECTION_DATABASE_URL;
const expectedDatabaseOid =
  process.env.SLOWLANE_PROVISIONING_PROJECTION_EXPECTED_DATABASE_OID;
const native = describe.skipIf(!connectionString)(
  "Provisioning terminal capture projection on guarded PostgreSQL",
  () => {
    let admin: ReturnType<typeof postgres> | undefined;
    let db: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let barriers: ReturnType<typeof postgres> | undefined;
    let schemaCreated = false;
    const schema = `provisioning_capture_${randomUUID().replaceAll("-", "")}`;
    const appName = `provisioning-capture-${schema.slice(-16)}`;
    const appUrl = () => {
      if (!connectionString)
        throw new Error("Missing guarded Provisioning projection connection.");
      const url = new URL(connectionString);
      url.searchParams.set("options", `-c search_path=${schema}`);
      url.searchParams.set("application_name", appName);
      return url.toString();
    };

    beforeAll(async () => {
      if (!connectionString)
        throw new Error(
          "Native projection tests require the guarded database URL.",
        );
      const url = new URL(connectionString);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== "127.0.0.1" ||
        url.port !== "55432" ||
        url.username !== "slowlane_test" ||
        url.pathname !== `/${TEST_DATABASE}` ||
        url.search ||
        url.hash
      )
        throw new Error(
          "Projection tests require the exact loopback database, role, port, and a URL without query or fragment.",
        );
      if (!expectedDatabaseOid || !/^[1-9]\d*$/.test(expectedDatabaseOid))
        throw new Error(
          "Projection tests require a positive root-verified database OID.",
        );

      const baseOptions = {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: appName,
          statement_timeout: 15_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      } as const;
      admin = postgres(connectionString, baseOptions);
      const [identity] = await admin<
        {
          database_name: string;
          database_oid: string;
          database_owner: string;
          current_role: string;
          version_num: number;
        }[]
      >`
        select current_database() as database_name,
          d.oid::text as database_oid,
          d.datdba::regrole::text as database_owner,
          current_user as current_role,
          current_setting('server_version_num')::integer as version_num
        from pg_database d where d.datname=current_database()
      `;
      if (
        identity?.database_name !== TEST_DATABASE ||
        identity.database_oid !== expectedDatabaseOid ||
        identity.database_owner !== "slowlane_test" ||
        identity.current_role !== "slowlane_test" ||
        identity.version_num !== 180006
      )
        throw new Error(
          "Projection test database identity, owner, role, OID, or PostgreSQL 18.6 version did not match the root-approved target.",
        );

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      const appOptions = {
        ...baseOptions,
        max: 8,
        connection: {
          ...baseOptions.connection,
          search_path: schema,
        },
      } as const;
      db = postgres(connectionString, appOptions);
      observer = postgres(connectionString, {
        ...appOptions,
        max: 1,
        connection: {
          ...appOptions.connection,
          application_name: `${appName}-observer`,
        },
      });
      barriers = postgres(connectionString, {
        ...appOptions,
        max: 8,
        connection: {
          ...appOptions.connection,
          application_name: `${appName}-barrier`,
        },
      });

      for (let version = 0; version <= 12; version++) {
        const migrationNames = [
          "",
          "sudden_salo",
          "identity_foundation",
          "brand",
          "intelligence",
          "planning",
          "creative",
          "publishing",
          "advertising",
          "performance",
          "billing",
          "provisioning",
          "billing_resource_allocation_workspace_id_unique",
        ];
        const name =
          version === 0
            ? "0000_create_users.sql"
            : `${String(version).padStart(4, "0")}_${migrationNames[version]}.sql`;
        let migration = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        if (version === 2)
          migration = migration.replaceAll('"public".', `"${schema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await db.unsafe(statement);
      }
    }, 60_000);

    async function closeDbModule() {
      try {
        const module = await import("@/lib/db");
        await module.closeDb();
      } finally {
        const globals = globalThis as typeof globalThis & {
          __slowlanePostgres?: unknown;
          __slowlaneDb?: unknown;
        };
        delete globals.__slowlanePostgres;
        delete globals.__slowlaneDb;
      }
    }

    afterAll(async () => {
      if (process.env.DATABASE_URL?.includes(schema)) await closeDbModule();
      await Promise.all(
        [barriers, observer, db].map(async (client) => {
          if (client) await client.end({ timeout: 5 });
        }),
      );
      if (admin) {
        if (schemaCreated)
          await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        await admin.end({ timeout: 5 });
      }
    }, 30_000);

    it("projects only actual persisted capture evidence after the creator leaves", async () => {
      if (!connectionString || !db || !observer || !barriers)
        throw new Error("Guarded PostgreSQL fixture is unavailable.");
      const applicationDb = db;
      const observerDb = observer;
      const barrierDb = barriers;
      const previousEnv = {
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
        TEST_DATABASE_URL_UNPOOLED: process.env.TEST_DATABASE_URL_UNPOOLED,
        APP_ORIGIN: process.env.APP_ORIGIN,
        STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
        STRIPE_RETURN_BASE_URL: process.env.STRIPE_RETURN_BASE_URL,
        STRIPE_PRICE_IDS: process.env.STRIPE_PRICE_IDS,
        PROVISIONING_SUPPLIER_BASE_URL:
          process.env.PROVISIONING_SUPPLIER_BASE_URL,
        PROVISIONING_SUPPLIER_API_KEY:
          process.env.PROVISIONING_SUPPLIER_API_KEY,
        INTERNAL_JOB_TOKEN: process.env.INTERNAL_JOB_TOKEN,
        INTERNAL_JOB_SCOPES: process.env.INTERNAL_JOB_SCOPES,
      };
      const previousFetch = globalThis.fetch;
      const workspaceId = randomUUID();
      const creatorId = randomUUID();
      const newOwnerId = randomUUID();
      const orderId = randomUUID();
      const supplierOperationId = randomUUID();
      const unresolvedOperationId = randomUUID();
      const supplierEvidenceId = randomUUID();
      const handoffOperationId = randomUUID();
      const supplierEvidenceRef = `delivery-${randomUUID()}`;
      const requestId = handoffOperationId;
      const stripeSessionId = "cs_test_projection";
      const stripePaymentIntentId = "pi_projection";
      const token = "provisioning-projection-test-token-012345678901";
      const authorizationExpiresAt = new Date(Date.now() + 10 * 60_000);
      let stripePaymentState: "requires_capture" | "succeeded" =
        "requires_capture";
      let capturePosts = 0;
      let loseNextPaymentRead = false;
      let lostImmediatePaymentReads = 0;
      const requestLog: Array<{ method: string; path: string }> = [];
      const mockFetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          const method = init?.method ?? "GET";
          requestLog.push({ method, path: url.pathname });
          if (url.origin !== "https://api.stripe.com")
            throw new Error(`Unexpected external request to ${url.origin}`);
          if (
            method === "GET" &&
            url.pathname === `/v1/checkout/sessions/${stripeSessionId}`
          )
            return Response.json({
              id: stripeSessionId,
              status: "complete",
              payment_status:
                stripePaymentState === "succeeded" ? "paid" : "unpaid",
              amount_total: 1200,
              currency: "usd",
              payment_intent: stripePaymentIntentId,
            });
          if (
            method === "GET" &&
            url.pathname === `/v1/payment_intents/${stripePaymentIntentId}`
          ) {
            if (loseNextPaymentRead) {
              loseNextPaymentRead = false;
              lostImmediatePaymentReads += 1;
              throw new TypeError("synthetic immediate retrieve loss");
            }
            return Response.json({
              id: stripePaymentIntentId,
              status: stripePaymentState,
              amount: 1200,
              amount_capturable: stripePaymentState === "succeeded" ? 0 : 1200,
              amount_received: stripePaymentState === "succeeded" ? 1200 : 0,
              currency: "usd",
              latest_charge: {
                id: "ch_projection",
                amount: 1200,
                amount_refunded: 0,
                currency: "usd",
                captured: stripePaymentState === "succeeded",
                paid: stripePaymentState === "succeeded",
                payment_method_details: {
                  card: {
                    capture_before: Math.floor(
                      authorizationExpiresAt.getTime() / 1000,
                    ),
                  },
                },
              },
            });
          }
          if (
            method === "POST" &&
            url.pathname ===
              `/v1/payment_intents/${stripePaymentIntentId}/capture`
          ) {
            capturePosts += 1;
            stripePaymentState = "succeeded";
            loseNextPaymentRead = true;
            throw new TypeError("synthetic capture response loss");
          }
          throw new Error(
            `Unexpected Stripe request: ${method} ${url.pathname}`,
          );
        },
      );

      Object.assign(process.env, {
        DATABASE_URL: appUrl(),
        DATABASE_URL_UNPOOLED: appUrl(),
        TEST_DATABASE_URL_UNPOOLED: appUrl(),
        APP_ORIGIN: "https://provisioning-projection.test",
        STRIPE_SECRET_KEY: "sk_test_projection123456789012345678",
        STRIPE_WEBHOOK_SECRET: "whsec_projection123456789012345678",
        STRIPE_RETURN_BASE_URL: "https://provisioning-projection.test",
        STRIPE_PRICE_IDS: "{}",
        PROVISIONING_SUPPLIER_BASE_URL: "https://supplier.invalid",
        PROVISIONING_SUPPLIER_API_KEY: "projection-test-supplier-key",
        INTERNAL_JOB_TOKEN: token,
        INTERNAL_JOB_SCOPES: "provisioning.jobs.run,billing.jobs.run",
      });
      globalThis.fetch = mockFetch as typeof fetch;
      try {
        await closeDbModule();
        vi.resetModules();
        const appDb = await import("@/lib/db");
        const { sql } = await import("drizzle-orm");
        const { stableOperationId } = await import("../application/validation");
        const { identityMemberships, identityWorkspaces } = await import(
          "@/lib/db/schema"
        );
        const { users } = await import("@/modules/users/infrastructure/schema");
        const {
          provisioningEvents,
          provisioningOperations,
          provisioningOrders,
          provisioningOutbox,
          provisioningOffers,
          provisioningUnits,
        } = await import("./schema");
        const { transferOwnershipWithDb, leaveWorkspaceWithDb } = await import(
          "@/modules/identity/application/workspaces"
        );
        const { serviceCapabilityForCli, withServiceWorkspaceMutation } =
          await import("@/lib/jobs/service");
        const { runProvisioningJobs } = await import("../presentation/runtime");
        const {
          createDefaultBillingEffects,
          createDefaultPurchasePaymentActions,
        } = await import("@/modules/billing/infrastructure/effect-runtime");
        const { issuePurchaseServiceContext } = await import(
          "@/modules/billing/infrastructure/purchase-service-context"
        );
        const { createDrizzleProvisioningRunnerStore } = await import(
          "./drizzle-provisioning-repository"
        );
        const { createDrizzleCaptureProjectionStore } = await import(
          "./capture-projection-store"
        );

        const paymentId = stableOperationId(`purchase-payment:${orderId}`);
        const supplierPayload = {
          operationId: supplierOperationId,
          status: "delivered",
          externalReference: `supplier-order-${orderId}`,
          evidenceRef: supplierEvidenceRef,
          sourceVersion: "1",
          unitId: `unit-${orderId}`,
          platform: "tiktok",
        };
        const persistedPayload = {
          operationId: supplierPayload.operationId,
          status: supplierPayload.status,
          externalReference: supplierPayload.externalReference,
          evidenceRef: supplierPayload.evidenceRef,
          sourceVersion: supplierPayload.sourceVersion,
          unitId: supplierPayload.unitId,
          platform: supplierPayload.platform,
        };
        const payloadDigest = createHash("sha256")
          .update(JSON.stringify(persistedPayload))
          .digest("hex");

        await appDb.getDb().transaction(async (tx) => {
          await tx.insert(users).values([
            { id: creatorId, email: `creator-${creatorId}@example.invalid` },
            { id: newOwnerId, email: `owner-${newOwnerId}@example.invalid` },
          ]);
          await tx.insert(identityWorkspaces).values({
            id: workspaceId,
            name: "Projection integration",
            ownerUserId: creatorId,
          });
          await tx.insert(identityMemberships).values([
            { workspaceId, userId: creatorId },
            { workspaceId, userId: newOwnerId },
          ]);
          const [offer] = await tx
            .insert(provisioningOffers)
            .values({
              supplierId: "projection-supplier",
              externalOfferId: `offer-${orderId}`,
              platform: "tiktok",
              version: 1,
              attributes: {},
              priceMinor: 1200,
              currency: "USD",
              availableCount: 0,
              verifiedAt: new Date(Date.now() - 60_000),
              validUntil: authorizationExpiresAt,
              sourceEvidenceRef: `catalog-${orderId}`,
              availabilityMode: "indicative",
            })
            .returning();
          if (!offer)
            throw new Error("Projection offer fixture was not inserted.");
          await tx.insert(provisioningOrders).values({
            id: orderId,
            workspaceId,
            creatorActorId: creatorId,
            offerId: offer.id,
            offerVersion: 1,
            quotePriceMinor: 1200,
            currency: "USD",
            quoteSnapshot: {
              supplierId: "projection-supplier",
              externalOfferId: `offer-${orderId}`,
              availabilityMode: "indicative",
              platform: "tiktok",
              attributes: {},
              priceMinor: 1200,
              currency: "USD",
              verifiedAt: new Date(Date.now() - 60_000).toISOString(),
              validUntil: authorizationExpiresAt.toISOString(),
              sourceEvidenceRef: `catalog-${orderId}`,
            },
            billingAuthorizationRef: stripeSessionId,
            billingAuthorizationExpiresAt: authorizationExpiresAt,
            fulfillment: "fulfilled",
            payment: "pending",
            recovery: "clear",
            version: 1,
          });
          await tx.insert(provisioningOperations).values([
            {
              workspaceId,
              orderId,
              kind: "checkout",
              operationId: paymentId,
              providerNamespace: "purchase-payment",
              requestHash: `checkout:${orderId}`,
              dispatchStatus: "confirmed",
            },
            {
              workspaceId,
              orderId,
              kind: "submit",
              operationId: supplierOperationId,
              providerNamespace: "supplier",
              requestHash: `supplier:${orderId}`,
              dispatchStatus: "confirmed",
              evidenceRef: supplierEvidenceRef,
            },
            {
              workspaceId,
              orderId,
              kind: "handoff",
              operationId: handoffOperationId,
              providerNamespace: "purchase-payment",
              requestHash: `capture:${orderId}:${supplierEvidenceRef}`,
              dispatchStatus: "queued",
            },
          ]);
          await tx.insert(provisioningUnits).values({
            supplierId: "projection-supplier",
            externalUnitId: supplierPayload.unitId,
            offerId: offer.id,
            platform: "tiktok",
            state: "delivered",
            sourceEvidenceRef: supplierEvidenceRef,
            originWorkspaceId: workspaceId,
            originOrderId: orderId,
          });
          await tx.insert(provisioningEvents).values({
            id: supplierEvidenceId,
            providerNamespace: "supplier",
            eventId: `${supplierOperationId}:1`,
            payloadDigest,
            sanitizedPayload: supplierPayload,
            evidenceRef: supplierEvidenceRef,
            authenticationMetadata: {
              transport: "https",
              authentication: "supplier_api_bearer",
            },
            operationId: supplierOperationId,
            sourceVersion: "1",
            processingStatus: "processed",
          });
          await tx.execute(sql`
            insert into billing_purchase_payments
              (operation_id,workspace_id,initiator_user_id,order_id,
                amount_minor,currency,state,authorized_minor,
                authorization_expires_at,provider_payment_id,checkout_session_id,
                evidence_version,checkout_intent_key)
            values(${paymentId},${workspaceId},${creatorId},${orderId},
              1200,'USD','authorized',1200,${authorizationExpiresAt.toISOString()},
              ${stripeSessionId},${stripeSessionId},4,${`purchase:${paymentId}`})
          `);
          await tx.insert(provisioningOutbox).values({
            workspaceId,
            orderId,
            topic: "provisioning.payment.capture",
            idempotencyKey: `payment-capture:${handoffOperationId}`,
            payload: {
              operationId: handoffOperationId,
              supplierEvidenceId,
              supplierEvidenceRef,
            },
            status: "pending",
          });
        });

        const provisioningCapability = serviceCapabilityForCli(
          "provisioning.jobs.run",
        );
        const projectionStore = createDrizzleCaptureProjectionStore(
          appDb.getDb(),
          provisioningCapability,
        );
        const resetLookupForTest = async () => {
          await applicationDb`
            update provisioning_operations set dispatch_status='unknown',
              attempts=0,lease_owner=null,lease_until=null
            where operation_id=${handoffOperationId}
          `;
          await applicationDb`
            update provisioning_outbox set status='pending',delivered_at=null,
              lease_owner=null,lease_until=null,next_attempt_at=null
            where topic='provisioning.payment.capture_lookup'
              and order_id=${orderId}
          `;
        };
        const claimLookupForTest = async (workerId: string) => {
          await resetLookupForTest();
          const claim = await projectionStore.claimCaptureLookup({
            workerId,
            leaseMilliseconds: 30_000,
          });
          if (!claim) {
            const state = await observerDb<
              {
                outbox_id: string;
                outbox_event_id: string;
                outbox_status: string;
                outbox_next_attempt_at: Date | null;
                outbox_lease_until: Date | null;
                payload: unknown;
                operation_id: string | null;
                operation_status: string | null;
                operation_lease_until: Date | null;
                operation_fence_version: number | null;
                request_hash: string | null;
              }[]
            >`
              select outbox.id as outbox_id,outbox.event_id as outbox_event_id,
                outbox.status as outbox_status,outbox.next_attempt_at as outbox_next_attempt_at,
                outbox.lease_until as outbox_lease_until,outbox.payload,
                operation.operation_id,operation.dispatch_status as operation_status,
                operation.lease_until as operation_lease_until,
                operation.fence_version as operation_fence_version,
                operation.request_hash
              from provisioning_outbox outbox
              left join provisioning_operations operation
                on operation.operation_id::text=outbox.payload->>'operationId'
              where outbox.order_id=${orderId}
                and outbox.topic='provisioning.payment.capture_lookup'
            `;
            const operations = await observerDb<
              {
                operation_id: string;
                kind: string;
                provider_namespace: string;
                request_hash: string;
                dispatch_status: string;
              }[]
            >`
              select operation_id::text as operation_id,kind,provider_namespace,
                request_hash,dispatch_status from provisioning_operations
              where order_id=${orderId}
            `;
            throw new Error(
              `Capture projection test claim failed for ${workerId}: ${JSON.stringify({ state, operations })}`,
            );
          }
          return claim;
        };
        const proofSnapshot = async () => ({
          order: await observerDb`
            select payment_state,recovery_state,fulfillment_state,
              cancel_requested_at,creator_actor_id,version
            from provisioning_orders where id=${orderId}
          `,
          payment: await observerDb`
            select state,paid_minor::text as paid_minor,
              refunded_minor::text as refunded_minor,
              pending_refund_minor::text as pending_refund_minor,evidence_version
            from billing_purchase_payments where operation_id=${paymentId}
          `,
          effect: await observerDb`
            select state,amount_minor::text as amount_minor,expected_version,
              supplier_evidence_id,supplier_evidence_revision,
              supplier_evidence_hash
            from billing_purchase_effects
            where operation_id=${paymentId} and request_id=${requestId}
          `,
          billingOutbox: await observerDb`
            select state,effect_key,payload from billing_provider_outbox
            where effect_key=${`purchase:${paymentId}:capture:${requestId}`}
          `,
        });
        const leaseStateSnapshot = async () => ({
          proof: await proofSnapshot(),
          operation: await observerDb`
            select kind,provider_namespace,request_hash,dispatch_status,attempts,
              lease_owner,lease_until,fence_version
            from provisioning_operations where operation_id=${handoffOperationId}
          `,
          outbox: await observerDb`
            select event_id,topic,workspace_id,order_id,payload,status,
              lease_owner,lease_until,delivered_at
            from provisioning_outbox where topic='provisioning.payment.capture_lookup'
              and order_id=${orderId}
          `,
        });
        const stateSnapshot = async () => ({
          order: await observerDb`
            select payment_state,recovery_state,fulfillment_state,
              cancel_requested_at,creator_actor_id,billing_authorization_ref,
              quote_snapshot,version
            from provisioning_orders where id=${orderId}
          `,
          payment: await observerDb`
            select state,amount_minor::text as amount_minor,currency,
              provider_payment_id,checkout_session_id,paid_minor::text as paid_minor,
              refunded_minor::text as refunded_minor,
              pending_refund_minor::text as pending_refund_minor,evidence_version
            from billing_purchase_payments where operation_id=${paymentId}
          `,
        });
        const assertProofMismatchRetries = async (
          label: string,
          corrupt: () => Promise<unknown>,
          restore: () => Promise<unknown>,
        ) => {
          await corrupt();
          const before = await stateSnapshot();
          const claim = await claimLookupForTest(`projection-proof-${label}`);
          expect(
            await projectionStore.projectCaptureLookup(
              provisioningCapability,
              claim,
            ),
          ).toEqual({ disposition: "retry" });
          expect(await stateSnapshot(), label).toEqual(before);
          const [retryState] = await observerDb<
            {
              dispatch_status: string;
              operation_lease_owner: string | null;
              outbox_status: string;
              outbox_lease_owner: string | null;
            }[]
          >`
            select operation.dispatch_status,
              operation.lease_owner as operation_lease_owner,
              outbox.status as outbox_status,
              outbox.lease_owner as outbox_lease_owner
            from provisioning_operations operation
            join provisioning_outbox outbox on outbox.order_id=operation.order_id
            where operation.operation_id=${handoffOperationId}
              and outbox.topic='provisioning.payment.capture_lookup'
          `;
          expect(retryState).toMatchObject({
            dispatch_status: "unknown",
            operation_lease_owner: null,
            outbox_status: "pending",
            outbox_lease_owner: null,
          });
          await restore();
        };
        const assertClaimMismatchIsLost = async (
          label: string,
          corrupt: (
            claim: Awaited<ReturnType<typeof claimLookupForTest>>,
          ) => Promise<unknown>,
          restore: (
            claim: Awaited<ReturnType<typeof claimLookupForTest>>,
          ) => Promise<unknown>,
        ) => {
          const claim = await claimLookupForTest(`projection-claim-${label}`);
          await corrupt(claim);
          const before = await leaseStateSnapshot();
          expect(
            await projectionStore.projectCaptureLookup(
              provisioningCapability,
              claim,
            ),
            label,
          ).toEqual({ disposition: "lease_lost" });
          expect(await leaseStateSnapshot(), label).toEqual(before);
          await restore(claim);
          await resetLookupForTest();
        };
        const directActions = createDefaultPurchasePaymentActions(
          appDb.getDb() as never,
        );
        const purchaseContext = await withServiceWorkspaceMutation(
          provisioningCapability,
          { workspaceId, initiatorUserId: creatorId },
          "owner",
          async (_tx, identity) =>
            issuePurchaseServiceContext({
              operationId: paymentId,
              identity,
            }),
        );
        const runnerStore = createDrizzleProvisioningRunnerStore(
          appDb.getDb(),
          (job, run) =>
            withServiceWorkspaceMutation(
              provisioningCapability,
              {
                workspaceId: job.workspaceId,
                initiatorUserId: job.initiatorUserId,
              },
              "owner",
              (tx) => run(tx),
            ),
        );
        const runProjectionOnce = () =>
          runProvisioningJobs(
            new Request("https://provisioning-projection.test/internal/jobs", {
              headers: { authorization: `Bearer ${token}` },
            }),
            { maxJobs: 1, leaseMilliseconds: 30_000 },
          );
        const projectFreshLookup = async () => {
          await resetLookupForTest();
          return runProjectionOnce();
        };
        const captureJob = await runnerStore.claimNext({
          workerId: "projection-capture-admission",
          leaseMilliseconds: 30_000,
        });
        expect(captureJob).toMatchObject({
          kind: "payment.capture",
          operationId: handoffOperationId,
          supplierEvidenceId,
        });
        if (captureJob?.kind !== "payment.capture")
          throw new Error("Initial capture job was not claimable.");
        await expect(
          directActions.captureVerifiedPurchase(purchaseContext, {
            operationId: paymentId,
            expectedVersion: 4,
            requestId,
            supplierEvidenceId,
          }),
        ).rejects.toThrow();
        await runnerStore.markUnknown(captureJob, "payment_response");
        expect(capturePosts).toBe(1);
        expect(lostImmediatePaymentReads).toBe(1);
        await observerDb`
          update provisioning_outbox set next_attempt_at=null
          where order_id=${orderId}
            and topic='provisioning.payment.capture_lookup'
        `;
        const effectKey = `purchase:${paymentId}:capture:${requestId}`;
        const [unknownEffect] = await observerDb<
          {
            state: string;
            supplier_evidence_id: string;
            supplier_evidence_revision: number;
            supplier_evidence_hash: string;
          }[]
        >`
          select state,supplier_evidence_id,supplier_evidence_revision,
            supplier_evidence_hash from billing_purchase_effects
          where operation_id=${paymentId} and request_id=${requestId}
        `;
        expect(unknownEffect).toMatchObject({
          state: "unknown",
          supplier_evidence_id: supplierEvidenceId,
          supplier_evidence_revision: 1,
        });
        expect(unknownEffect?.supplier_evidence_hash).toMatch(/^[0-9a-f]{64}$/);
        const [retryOutbox] = await observerDb<
          {
            state: string;
            payload: unknown;
          }[]
        >`
          select state,payload from billing_provider_outbox
          where effect_key=${effectKey}
        `;
        expect(retryOutbox?.state).toBe("retry");
        expect(retryOutbox?.payload).toMatchObject({
          operationId: paymentId,
          requestId,
          supplierEvidenceId,
          supplierEvidenceRevision: unknownEffect?.supplier_evidence_revision,
          supplierEvidenceHash: unknownEffect?.supplier_evidence_hash,
        });
        const [captureLookup] = await observerDb<
          { status: string; topic: string; event_id: string }[]
        >`
          select status,topic,event_id from provisioning_outbox
          where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
        `;
        expect(captureLookup).toMatchObject({ status: "pending" });
        expect(captureLookup?.event_id).not.toBe(supplierEvidenceId);
        expect(captureLookup?.event_id).not.toBe(`${supplierOperationId}:1`);
        expect(supplierEvidenceId).not.toBe(`${supplierOperationId}:1`);

        const billingEffects = createDefaultBillingEffects(
          appDb.getDb() as never,
        );
        if (!billingEffects)
          throw new Error("Default Billing effects runner was unavailable.");
        expect(await billingEffects.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const [billingProof] = await observerDb<
          {
            state: string;
            paid_minor: string;
          }[]
        >`
          select state,paid_minor::text as paid_minor
          from billing_purchase_payments where operation_id=${paymentId}
        `;
        expect(billingProof).toMatchObject({
          state: "paid",
          paid_minor: "1200",
        });
        const [effectProof] = await observerDb<
          {
            state: string;
            supplier_evidence_id: string;
            supplier_evidence_revision: number;
            supplier_evidence_hash: string;
          }[]
        >`
          select state,supplier_evidence_id,supplier_evidence_revision,
            supplier_evidence_hash from billing_purchase_effects
          where operation_id=${paymentId} and request_id=${requestId}
        `;
        expect(effectProof).toMatchObject({
          state: "confirmed",
          supplier_evidence_id: supplierEvidenceId,
          supplier_evidence_revision: 1,
        });
        expect(effectProof?.supplier_evidence_hash).toMatch(/^[0-9a-f]{64}$/);
        const [captureOutbox] = await observerDb<
          { state: string; payload: unknown }[]
        >`
          select state,payload from billing_provider_outbox
          where effect_key=${`purchase:${paymentId}:capture:${requestId}`}
        `;
        expect(captureOutbox?.state).toBe("completed");
        expect(captureOutbox?.payload).toMatchObject({
          supplierEvidenceId,
          supplierEvidenceRevision: effectProof?.supplier_evidence_revision,
          supplierEvidenceHash: effectProof?.supplier_evidence_hash,
        });
        const [historicalRevision] = await observerDb<{ version: number }[]>`
          select version from provisioning_orders where id=${orderId}
        `;
        expect(historicalRevision?.version).toBeGreaterThan(
          effectProof?.supplier_evidence_revision ?? 0,
        );

        const identityDb = drizzle(applicationDb);
        const actor = {
          userId: creatorId,
          clerkUserId: `clerk-${creatorId}`,
          sessionId: `session-${creatorId}`,
        } as never;
        await transferOwnershipWithDb(
          identityDb as never,
          actor,
          workspaceId,
          newOwnerId,
          1,
        );
        await leaveWorkspaceWithDb(identityDb as never, actor, workspaceId);
        const [memberships] = await observerDb<{ count: number }[]>`
          select count(*)::integer as count from identity_memberships
          where workspace_id=${workspaceId} and user_id=${creatorId}
        `;
        expect(memberships?.count).toBe(0);
        process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
        const beforeProjectionRequests = requestLog.length;
        const projected = await runProvisioningJobs(
          new Request("https://provisioning-projection.test/internal/jobs", {
            headers: { authorization: `Bearer ${token}` },
          }),
          { maxJobs: 1, leaseMilliseconds: 30_000 },
        );
        expect(projected).toEqual({
          claimed: 1,
          completed: 1,
          unknown: 0,
          failed: 0,
        });
        expect(requestLog).toHaveLength(beforeProjectionRequests);
        expect(mockFetch).toHaveBeenCalledTimes(requestLog.length);
        const [orderState] = await observerDb<
          {
            payment_state: string;
            recovery_state: string;
            fulfillment_state: string;
            creator_actor_id: string;
          }[]
        >`
          select payment_state,recovery_state,fulfillment_state,creator_actor_id
          from provisioning_orders where id=${orderId}
        `;
        expect(orderState).toEqual({
          payment_state: "confirmed",
          recovery_state: "clear",
          fulfillment_state: "fulfilled",
          creator_actor_id: creatorId,
        });
        const [handoff] = await observerDb<
          {
            dispatch_status: string;
            evidence_ref: string;
          }[]
        >`
          select dispatch_status,evidence_ref from provisioning_operations
          where operation_id=${handoffOperationId}
        `;
        expect(handoff).toMatchObject({
          dispatch_status: "confirmed",
          evidence_ref: expect.any(String),
        });
        const [projectionOutbox] = await observerDb<{ status: string }[]>`
          select status from provisioning_outbox
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        expect(projectionOutbox?.status).toBe("delivered");
        const [owner] = await observerDb<{ owner_user_id: string }[]>`
          select owner_user_id from identity_workspaces where id=${workspaceId}
        `;
        expect(owner?.owner_user_id).toBe(newOwnerId);
        const [barrierUnit] = await observerDb<{ id: string }[]>`
          select id from provisioning_units
          where origin_workspace_id=${workspaceId} and origin_order_id=${orderId}
        `;
        if (!barrierUnit)
          throw new Error("Origin unit barrier is unavailable.");
        const lockRows = [
          {
            name: "workspace",
            query: "select id from identity_workspaces where id=$1 for update",
            value: workspaceId,
          },
          {
            name: "payment",
            query:
              "select id from billing_purchase_payments where operation_id=$1 for update",
            value: paymentId,
          },
          {
            name: "effect",
            query:
              "select id from billing_purchase_effects where operation_id=$1 and request_id=$2 for update",
            value: [paymentId, requestId],
          },
          {
            name: "billing-outbox",
            query:
              "select id from billing_provider_outbox where effect_key=$1 for update",
            value: [`purchase:${paymentId}:capture:${requestId}`],
          },
          {
            name: "order",
            query: "select id from provisioning_orders where id=$1 for update",
            value: [orderId],
          },
          {
            name: "handoff",
            query:
              "select id from provisioning_operations where operation_id=$1 for update",
            value: [handoffOperationId],
          },
          {
            name: "provisioning-outbox",
            query:
              "select id from provisioning_outbox where order_id=$1 and topic='provisioning.payment.capture_lookup' for update",
            value: [orderId],
          },
          {
            name: "unit",
            query: "select id from provisioning_units where id=$1 for update",
            value: [barrierUnit.id],
          },
        ] as const;
        await observerDb`
          update provisioning_orders set payment_state='pending',version=version+1
          where id=${orderId}
        `;
        const barrierClaim = await claimLookupForTest(
          "projection-full-lock-graph",
        );
        const heldBarriers = new Map<
          string,
          { release: () => void; done: Promise<unknown> }
        >();
        for (const row of lockRows) {
          let announceLocked: () => void = () => {};
          let releaseHeld: () => void = () => {};
          const locked = new Promise<void>((resolve) => {
            announceLocked = resolve;
          });
          const held = new Promise<void>((resolve) => {
            releaseHeld = resolve;
          });
          const done = barrierDb.begin(async (tx) => {
            await tx`select set_config('application_name', ${`projection-barrier-${row.name}`}, true)`;
            await tx.unsafe(
              row.query,
              Array.isArray(row.value) ? [...row.value] : [row.value],
            );
            announceLocked();
            await held;
          });
          heldBarriers.set(row.name, { release: releaseHeld, done });
          await locked;
        }
        const waitForBarrier = async (name: string) => {
          const deadline = Date.now() + 5_000;
          while (Date.now() < deadline) {
            const [block] = await observerDb<{ blocker_application: string }[]>`
              select blocker.application_name as blocker_application
              from pg_stat_activity waiting
              cross join lateral unnest(pg_blocking_pids(waiting.pid)) as blocker_pid(pid)
              join pg_stat_activity blocker on blocker.pid=blocker_pid.pid
              where waiting.application_name=${appName}
                and blocker.application_name=${`projection-barrier-${name}`}
            `;
            if (block?.blocker_application === `projection-barrier-${name}`)
              return;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw new Error(`Projection did not block on ${name} in lock order.`);
        };
        const barrierProjection = projectionStore.projectCaptureLookup(
          provisioningCapability,
          barrierClaim,
        );
        try {
          for (const row of lockRows) {
            await waitForBarrier(row.name);
            if (row.name === "unit") {
              for (const prior of lockRows.slice(0, -1))
                await expect(
                  observerDb.unsafe(
                    prior.query.replace(" for update", " for update nowait"),
                    Array.isArray(prior.value)
                      ? [...prior.value]
                      : [prior.value],
                  ),
                ).rejects.toMatchObject({ code: "55P03" });
            }
            const barrier = heldBarriers.get(row.name);
            if (!barrier) throw new Error(`Missing ${row.name} lock barrier.`);
            barrier.release();
            await barrier.done;
          }
          expect(await barrierProjection).toEqual({
            disposition: "completed",
            outcome: "paid",
          });
          const [barrierAudit] = await observerDb<{ count: number }[]>`
            select count(*)::integer as count from identity_audit_events
            where action='provisioning.payment.capture_confirmed'
              and target_id=${orderId}
          `;
          expect(barrierAudit?.count).toBe(2);
        } finally {
          for (const barrier of heldBarriers.values()) barrier.release();
          await Promise.all([...heldBarriers.values()].map(({ done }) => done));
        }
        const expiryClaim = await claimLookupForTest(
          "projection-expiry-during-payment-lock",
        );
        let paymentLocked: () => void = () => {};
        let releasePayment: () => void = () => {};
        const paymentLockAcquired = new Promise<void>((resolve) => {
          paymentLocked = resolve;
        });
        const releasePaymentLock = new Promise<void>((resolve) => {
          releasePayment = resolve;
        });
        const paymentBlocker = barrierDb.begin(async (tx) => {
          await tx`select set_config('application_name', 'projection-barrier-expiry-payment', true)`;
          await tx`select id from billing_purchase_payments where operation_id=${paymentId} for update`;
          paymentLocked();
          await releasePaymentLock;
        });
        await paymentLockAcquired;
        const expiryProjection = projectionStore.projectCaptureLookup(
          provisioningCapability,
          expiryClaim,
        );
        const waitOnPayment = async () => {
          const deadline = Date.now() + 5_000;
          while (Date.now() < deadline) {
            const [block] = await observerDb<{ pid: number }[]>`
              select waiting.pid from pg_stat_activity waiting
              cross join lateral unnest(pg_blocking_pids(waiting.pid)) as blocker_pid(pid)
              join pg_stat_activity blocker on blocker.pid=blocker_pid.pid
              where waiting.application_name=${appName}
                and blocker.application_name='projection-barrier-expiry-payment'
            `;
            if (block) return;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw new Error("Projection did not reach the payment-lock barrier.");
        };
        try {
          await waitOnPayment();
          await observerDb`
            update provisioning_operations set lease_until=clock_timestamp()-interval '1 second'
            where operation_id=${handoffOperationId}
          `;
          await observerDb`
            update provisioning_outbox set lease_until=clock_timestamp()-interval '1 second'
            where id=${expiryClaim.outboxId}
          `;
          const beforeExpiryReturn = await stateSnapshot();
          releasePayment();
          await paymentBlocker;
          expect(await expiryProjection).toEqual({ disposition: "lease_lost" });
          expect(await stateSnapshot()).toEqual(beforeExpiryReturn);
        } finally {
          releasePayment();
          await paymentBlocker;
        }
        const expiredOperationClaim = await claimLookupForTest(
          "projection-expired-operation-lease",
        );
        await observerDb`
          update provisioning_operations set lease_until=clock_timestamp()-interval '1 second'
          where operation_id=${handoffOperationId}
        `;
        const beforeExpiredOperation = await leaseStateSnapshot();
        expect(
          await projectionStore.projectCaptureLookup(
            provisioningCapability,
            expiredOperationClaim,
          ),
        ).toEqual({ disposition: "lease_lost" });
        expect(await leaseStateSnapshot()).toEqual(beforeExpiredOperation);
        await resetLookupForTest();
        const exactClaim = await claimLookupForTest("projection-forged-claim");
        const beforeForgedClaims = await proofSnapshot();
        for (const forged of [
          { ...exactClaim, outboxId: randomUUID() },
          { ...exactClaim, operationId: randomUUID() },
          { ...exactClaim, workspaceId: randomUUID() },
          { ...exactClaim, orderId: randomUUID() },
          { ...exactClaim, originalInitiatorId: randomUUID() },
          { ...exactClaim, eventId: randomUUID() },
        ])
          expect(
            await projectionStore.projectCaptureLookup(
              provisioningCapability,
              forged,
            ),
          ).toEqual({ disposition: "lease_lost" });
        expect(await proofSnapshot()).toEqual(beforeForgedClaims);
        const unauthorizedClaim = await claimLookupForTest(
          "projection-unauthorized-capability",
        );
        const beforeUnauthorizedProjection = await stateSnapshot();
        await expect(
          projectionStore.projectCaptureLookup({} as never, unauthorizedClaim),
        ).rejects.toThrow();
        expect(await stateSnapshot()).toEqual(beforeUnauthorizedProjection);
        await resetLookupForTest();
        const disabledCapabilityClaim = await claimLookupForTest(
          "projection-purpose-disabled-after-claim",
        );
        const beforeDisabledProjection = await stateSnapshot();
        const previousScopes = process.env.INTERNAL_JOB_SCOPES;
        process.env.INTERNAL_JOB_SCOPES = "";
        try {
          await expect(
            projectionStore.projectCaptureLookup(
              provisioningCapability,
              disabledCapabilityClaim,
            ),
          ).rejects.toThrow();
        } finally {
          if (previousScopes === undefined)
            delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = previousScopes;
        }
        expect(await stateSnapshot()).toEqual(beforeDisabledProjection);
        await resetLookupForTest();
        await assertClaimMismatchIsLost(
          "outbox-payload-operation",
          (claim) =>
            observerDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{operationId}',to_jsonb(${randomUUID()}::text))
              where id=${claim.outboxId}
            `,
          (claim) =>
            observerDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{operationId}',to_jsonb(${handoffOperationId}::text))
              where id=${claim.outboxId}
            `,
        );
        await assertClaimMismatchIsLost(
          "outbox-persisted-event-id",
          (claim) =>
            observerDb`
              update provisioning_outbox set event_id=${randomUUID()}
              where id=${claim.outboxId}
            `,
          (claim) =>
            observerDb`
              update provisioning_outbox set event_id=${claim.eventId}
              where id=${claim.outboxId}
            `,
        );
        await assertClaimMismatchIsLost(
          "handoff-request-hash",
          () =>
            observerDb`
              update provisioning_operations set request_hash='capture:foreign'
              where operation_id=${handoffOperationId}
            `,
          () =>
            observerDb`
              update provisioning_operations set request_hash=${`capture:${orderId}:${supplierEvidenceRef}`}
              where operation_id=${handoffOperationId}
            `,
        );
        await assertClaimMismatchIsLost(
          "handoff-kind",
          () =>
            observerDb`
              update provisioning_operations set kind='refund'
              where operation_id=${handoffOperationId}
            `,
          () =>
            observerDb`
              update provisioning_operations set kind='handoff'
              where operation_id=${handoffOperationId}
            `,
        );
        await assertClaimMismatchIsLost(
          "handoff-provider-namespace",
          () =>
            observerDb`
              update provisioning_operations set provider_namespace='supplier'
              where operation_id=${handoffOperationId}
            `,
          () =>
            observerDb`
              update provisioning_operations set provider_namespace='purchase-payment'
              where operation_id=${handoffOperationId}
            `,
        );
        await assertClaimMismatchIsLost(
          "capture-lookup-topic",
          () =>
            observerDb`
              update provisioning_outbox set topic='provisioning.payment.cancel_lookup'
              where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
            `,
          () =>
            observerDb`
              update provisioning_outbox set topic='provisioning.payment.capture_lookup'
              where order_id=${orderId} and topic='provisioning.payment.cancel_lookup'
            `,
        );
        await assertClaimMismatchIsLost(
          "order-original-initiator",
          () =>
            observerDb`
              update provisioning_orders set creator_actor_id=${randomUUID()}
              where id=${orderId}
            `,
          () =>
            observerDb`
              update provisioning_orders set creator_actor_id=${creatorId}
              where id=${orderId}
            `,
        );
        const competingClaims = await Promise.all([
          projectionStore.claimCaptureLookup({
            workerId: "projection-competing-worker-a",
            leaseMilliseconds: 30_000,
          }),
          projectionStore.claimCaptureLookup({
            workerId: "projection-competing-worker-b",
            leaseMilliseconds: 30_000,
          }),
        ]);
        expect(competingClaims.filter(Boolean)).toHaveLength(1);
        const winningClaim = competingClaims.find(Boolean);
        if (!winningClaim) throw new Error("No competing claim won.");
        expect(
          await projectionStore.projectCaptureLookup(
            provisioningCapability,
            winningClaim,
          ),
        ).toEqual({ disposition: "completed", outcome: "paid" });
        const staleClaim = await claimLookupForTest("projection-expiry-test");
        await observerDb`
          update provisioning_outbox set lease_until=clock_timestamp()-interval '1 second'
          where id=${staleClaim.outboxId}
        `;
        const beforeExpiredProjection = await leaseStateSnapshot();
        expect(
          await projectionStore.projectCaptureLookup(
            provisioningCapability,
            staleClaim,
          ),
        ).toEqual({ disposition: "lease_lost" });
        expect(await leaseStateSnapshot()).toEqual(beforeExpiredProjection);
        await resetLookupForTest();
        const [orderBeforeReplay] = await observerDb<
          {
            payment_state: string;
            recovery_state: string;
            fulfillment_state: string;
            creator_actor_id: string;
            version: number;
          }[]
        >`
          select payment_state,recovery_state,fulfillment_state,
            creator_actor_id,version from provisioning_orders where id=${orderId}
        `;
        const [auditBeforeReplay] = await observerDb<{ count: number }[]>`
          select count(*)::integer as count from identity_audit_events
          where action='provisioning.payment.capture_confirmed'
            and target_id=${orderId}
        `;
        expect(auditBeforeReplay?.count).toBe(2);
        await observerDb`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await observerDb`
          update provisioning_outbox set status='pending',delivered_at=null,
            lease_owner=null,lease_until=null,next_attempt_at=null
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        const beforeReplayRequests = requestLog.length;
        expect(
          await runProvisioningJobs(
            new Request("https://provisioning-projection.test/internal/jobs", {
              headers: { authorization: `Bearer ${token}` },
            }),
            { maxJobs: 1, leaseMilliseconds: 30_000 },
          ),
        ).toEqual({ claimed: 1, completed: 1, unknown: 0, failed: 0 });
        expect(requestLog).toHaveLength(beforeReplayRequests);
        expect(
          await observerDb<
            {
              payment_state: string;
              recovery_state: string;
              fulfillment_state: string;
              creator_actor_id: string;
              version: number;
            }[]
          >`
            select payment_state,recovery_state,fulfillment_state,
              creator_actor_id,version from provisioning_orders where id=${orderId}
          `,
        ).toEqual([orderBeforeReplay]);
        const [auditAfterReplay] = await observerDb<{ count: number }[]>`
          select count(*)::integer as count from identity_audit_events
          where action='provisioning.payment.capture_confirmed'
            and target_id=${orderId}
        `;
        expect(auditAfterReplay).toEqual(auditBeforeReplay);

        const assertCapturePreservesFinancialHold = async (
          label: string,
          paymentPatch: {
            state: string;
            refundedMinor: number;
            pendingRefundMinor: number;
          },
          orderPatch: {
            cancelRequestedAt?: boolean;
            quarantine?: boolean;
            fulfillment?: string;
            paymentState?: string;
            supplierEventStatus?: string;
          },
        ) => {
          await observerDb`
            update billing_purchase_payments set state=${paymentPatch.state},
              paid_minor=1200,refunded_minor=${paymentPatch.refundedMinor},
              pending_refund_minor=${paymentPatch.pendingRefundMinor}
            where operation_id=${paymentId}
          `;
          await observerDb`
            update provisioning_orders set payment_state=${orderPatch.paymentState ?? "pending"},
              fulfillment_state=${orderPatch.fulfillment ?? "fulfilled"},
              recovery_state='clear',cancel_requested_at=${orderPatch.cancelRequestedAt ? new Date().toISOString() : null},
              version=version+1 where id=${orderId}
          `;
          if (orderPatch.quarantine)
            await observerDb`
              update provisioning_units set state='quarantined'
              where origin_workspace_id=${workspaceId} and origin_order_id=${orderId}
            `;
          if (orderPatch.supplierEventStatus)
            await observerDb`
              update provisioning_events set processing_status=${orderPatch.supplierEventStatus}
              where id=${supplierEvidenceId}
            `;
          const beforeFinance = await stateSnapshot();
          expect(await projectFreshLookup(), label).toEqual({
            claimed: 1,
            completed: 1,
            unknown: 0,
            failed: 0,
          });
          const afterFinance = await stateSnapshot();
          expect(afterFinance.payment, `${label} payment snapshot`).toEqual(
            beforeFinance.payment,
          );
          expect(afterFinance.order[0]).toMatchObject({
            payment_state: orderPatch.paymentState ?? "pending",
            fulfillment_state: orderPatch.fulfillment ?? "fulfilled",
            recovery_state: "reconciliation_required",
          });
          if (orderPatch.cancelRequestedAt) {
            const [cancelledOrder] = await observerDb<
              { cancel_requested_at: Date | null }[]
            >`
              select cancel_requested_at from provisioning_orders
              where id=${orderId}
            `;
            expect(cancelledOrder?.cancel_requested_at).not.toBeNull();
          }
          expect(requestLog).toHaveLength(beforeReplayRequests);
          await observerDb`
            update provisioning_orders set payment_state='confirmed',
              fulfillment_state='fulfilled',recovery_state='clear',
              cancel_requested_at=null,version=version+1
            where id=${orderId}
          `;
          await observerDb`
            update billing_purchase_payments set state='paid',paid_minor=1200,
              refunded_minor=0,pending_refund_minor=0
            where operation_id=${paymentId}
          `;
          if (orderPatch.quarantine)
            await observerDb`
              update provisioning_units set state='delivered'
              where origin_workspace_id=${workspaceId} and origin_order_id=${orderId}
            `;
          if (orderPatch.supplierEventStatus)
            await observerDb`
              update provisioning_events set processing_status='processed'
              where id=${supplierEvidenceId}
            `;
        };
        await assertCapturePreservesFinancialHold(
          "pending refund reservation stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 300 },
          {},
        );
        await assertCapturePreservesFinancialHold(
          "partial refund stays held",
          {
            state: "partially_refunded",
            refundedMinor: 300,
            pendingRefundMinor: 0,
          },
          {},
        );
        await assertCapturePreservesFinancialHold(
          "full refund stays held",
          { state: "refunded", refundedMinor: 1200, pendingRefundMinor: 0 },
          {},
        );
        await assertCapturePreservesFinancialHold(
          "cancellation stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 0 },
          { cancelRequestedAt: true },
        );
        await assertCapturePreservesFinancialHold(
          "quarantined unit stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 0 },
          { quarantine: true },
        );
        await assertCapturePreservesFinancialHold(
          "later supplier quarantine stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 0 },
          { supplierEventStatus: "quarantined" },
        );
        await assertCapturePreservesFinancialHold(
          "incompatible fulfillment stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 0 },
          { fulfillment: "cancelled" },
        );
        await assertCapturePreservesFinancialHold(
          "refund pending order state stays held",
          { state: "paid", refundedMinor: 0, pendingRefundMinor: 0 },
          { paymentState: "refund_pending" },
        );
        await observerDb`
          update provisioning_orders set payment_state='pending',
            recovery_state='confirmation_pending',cancel_requested_at=null,
            fulfillment_state='fulfilled',version=version+1 where id=${orderId}
        `;
        expect(await projectFreshLookup()).toEqual({
          claimed: 1,
          completed: 1,
          unknown: 0,
          failed: 0,
        });
        const [clearedConfirmation] = await observerDb<
          { payment_state: string; recovery_state: string }[]
        >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}
        `;
        expect(clearedConfirmation).toEqual({
          payment_state: "confirmed",
          recovery_state: "clear",
        });
        await observerDb`
          update provisioning_orders set payment_state='pending',
            recovery_state='clear',cancel_requested_at=null,version=version+1
          where id=${orderId}
        `;
        const rollbackClaim = await claimLookupForTest(
          "projection-audit-rollback",
        );
        const beforeAuditFailure = await stateSnapshot();
        await observerDb.unsafe(`
          create function "${schema}".reject_capture_projection_audit()
          returns trigger language plpgsql as $$
          begin
            if new.action='provisioning.payment.capture_confirmed'
              and new.target_id='${orderId}' then
              raise exception 'synthetic capture projection audit failure';
            end if;
            return new;
          end $$;
        `);
        await observerDb.unsafe(`
          create trigger reject_capture_projection_audit
          before insert on "${schema}".identity_audit_events
          for each row execute function "${schema}".reject_capture_projection_audit();
        `);
        await expect(
          projectionStore.projectCaptureLookup(
            provisioningCapability,
            rollbackClaim,
          ),
        ).rejects.toThrow();
        expect(await stateSnapshot()).toEqual(beforeAuditFailure);
        const [rolledBackLease] = await observerDb<
          {
            dispatch_status: string;
            operation_lease_owner: string | null;
            outbox_status: string;
            outbox_lease_owner: string | null;
          }[]
        >`
          select operation.dispatch_status,
            operation.lease_owner as operation_lease_owner,
            outbox.status as outbox_status,outbox.lease_owner as outbox_lease_owner
          from provisioning_operations operation
          join provisioning_outbox outbox on outbox.order_id=operation.order_id
          where operation.operation_id=${handoffOperationId}
            and outbox.topic='provisioning.payment.capture_lookup'
        `;
        expect(rolledBackLease).toMatchObject({
          dispatch_status: "dispatching",
          operation_lease_owner: rollbackClaim.leaseOwner,
          outbox_status: "leased",
          outbox_lease_owner: rollbackClaim.leaseOwner,
        });
        await observerDb.unsafe(`
          drop trigger reject_capture_projection_audit
          on "${schema}".identity_audit_events;
        `);
        await observerDb.unsafe(`
          drop function "${schema}".reject_capture_projection_audit();
        `);
        await resetLookupForTest();
        const casClaim = await claimLookupForTest(
          "projection-order-cas-conflict",
        );
        const beforeCasConflict = await leaseStateSnapshot();
        await observerDb.unsafe(`
          create function "${schema}".skip_capture_projection_order_update()
          returns trigger language plpgsql as $$
          begin
            if new.id='${orderId}'::uuid and old.payment_state='pending'
              and new.payment_state='confirmed' then
              return null;
            end if;
            return new;
          end $$;
        `);
        await observerDb.unsafe(`
          create trigger skip_capture_projection_order_update
          before update on "${schema}".provisioning_orders
          for each row execute function "${schema}".skip_capture_projection_order_update();
        `);
        expect(
          await projectionStore.projectCaptureLookup(
            provisioningCapability,
            casClaim,
          ),
        ).toEqual({ disposition: "lease_lost" });
        expect(await leaseStateSnapshot()).toEqual(beforeCasConflict);
        await observerDb.unsafe(`
          drop trigger skip_capture_projection_order_update
          on "${schema}".provisioning_orders;
        `);
        await observerDb.unsafe(`
          drop function "${schema}".skip_capture_projection_order_update();
        `);
        await resetLookupForTest();
        await observerDb`
          update provisioning_orders set payment_state='confirmed',
            recovery_state='clear',version=version+1 where id=${orderId}
        `;

        const originalCapturePayload = captureOutbox?.payload as Record<
          string,
          unknown
        >;
        const saveCapturePayload = (payload: Record<string, unknown>) =>
          applicationDb`
            update billing_provider_outbox set payload=${JSON.stringify(payload)}::jsonb
            where effect_key=${effectKey}
          `;
        const [originalSupplierEvent] = await observerDb<
          { received_at: Date; payload_digest: string }[]
        >`
          select received_at,payload_digest from provisioning_events
          where id=${supplierEvidenceId}
        `;
        const originalOrderPayment = await stateSnapshot();
        const originalHash = effectProof?.supplier_evidence_hash;

        await assertProofMismatchRetries(
          "capture-payload-version",
          () =>
            saveCapturePayload({
              ...originalCapturePayload,
              expectedVersion: 999,
            }),
          () => saveCapturePayload(originalCapturePayload),
        );
        await assertProofMismatchRetries(
          "capture-payload-amount",
          () =>
            saveCapturePayload({
              ...originalCapturePayload,
              amountMinor: "1199",
            }),
          () => saveCapturePayload(originalCapturePayload),
        );
        await assertProofMismatchRetries(
          "capture-payload-revision",
          () =>
            saveCapturePayload({
              ...originalCapturePayload,
              supplierEvidenceRevision: 2,
            }),
          () => saveCapturePayload(originalCapturePayload),
        );
        await assertProofMismatchRetries(
          "capture-payload-hash",
          () =>
            saveCapturePayload({
              ...originalCapturePayload,
              supplierEvidenceHash: "a".repeat(64),
            }),
          () => saveCapturePayload(originalCapturePayload),
        );
        await assertProofMismatchRetries(
          "capture-payload-provider-workspace",
          () =>
            saveCapturePayload({
              ...originalCapturePayload,
              workspaceId: randomUUID(),
            }),
          () => saveCapturePayload(originalCapturePayload),
        );
        await assertProofMismatchRetries(
          "handoff-payload-supplier-id",
          () =>
            applicationDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{supplierEvidenceId}',to_jsonb(${randomUUID()}::text))
              where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
            `,
          () =>
            applicationDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{supplierEvidenceId}',to_jsonb(${supplierEvidenceId}::text))
              where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
            `,
        );
        await assertClaimMismatchIsLost(
          "handoff-payload-supplier-reference",
          () =>
            applicationDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{supplierEvidenceRef}',to_jsonb('foreign-reference'::text))
              where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
            `,
          () =>
            applicationDb`
              update provisioning_outbox set payload=jsonb_set(payload,
                '{supplierEvidenceRef}',to_jsonb(${supplierEvidenceRef}::text))
              where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
            `,
        );
        await assertProofMismatchRetries(
          "confirmed-effect-state",
          () =>
            applicationDb`
              update billing_purchase_effects set state='unknown'
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects set state='confirmed'
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "historical-hash",
          () =>
            applicationDb`
              update billing_purchase_effects
              set supplier_evidence_hash=${"a".repeat(64)}
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects
              set supplier_evidence_hash=${originalHash}
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "event-digest",
          () =>
            applicationDb`
              update provisioning_events set payload_digest=${"b".repeat(64)}
              where id=${supplierEvidenceId}
            `,
          () =>
            applicationDb`
              update provisioning_events set payload_digest=${originalSupplierEvent?.payload_digest}
              where id=${supplierEvidenceId}
            `,
        );
        await assertProofMismatchRetries(
          "historical-receipt-time",
          () =>
            applicationDb`
              update provisioning_events set received_at=received_at+interval '1 second'
              where id=${supplierEvidenceId}
            `,
          () =>
            applicationDb`
              update provisioning_events set received_at=${originalSupplierEvent?.received_at.toISOString()}
              where id=${supplierEvidenceId}
            `,
        );
        await assertProofMismatchRetries(
          "supplier-event-authentication",
          () =>
            applicationDb`
              update provisioning_events set authentication_metadata='{}'::jsonb
              where id=${supplierEvidenceId}
            `,
          () =>
            applicationDb`
              update provisioning_events set authentication_metadata=${JSON.stringify(
                {
                  transport: "https",
                  authentication: "supplier_api_bearer",
                },
              )}::jsonb where id=${supplierEvidenceId}
            `,
        );
        await assertProofMismatchRetries(
          "supplier-event-reference",
          () =>
            applicationDb`
              update provisioning_events set evidence_ref='foreign-reference'
              where id=${supplierEvidenceId}
            `,
          () =>
            applicationDb`
              update provisioning_events set evidence_ref=${supplierEvidenceRef}
              where id=${supplierEvidenceId}
            `,
        );
        await assertProofMismatchRetries(
          "supplier-event-external-id",
          () =>
            applicationDb`
              update provisioning_events set event_id='foreign-external-id'
              where id=${supplierEvidenceId}
            `,
          () =>
            applicationDb`
              update provisioning_events set event_id=${`${supplierOperationId}:1`}
              where id=${supplierEvidenceId}
            `,
        );
        await assertProofMismatchRetries(
          "provider-session-binding",
          () =>
            applicationDb`
              update billing_purchase_payments set provider_payment_id='cs_test_foreign'
              where operation_id=${paymentId}
            `,
          () =>
            applicationDb`
              update billing_purchase_payments set provider_payment_id=${stripeSessionId}
              where operation_id=${paymentId}
            `,
        );
        await assertProofMismatchRetries(
          "checkout-session-binding",
          () =>
            applicationDb`
              update billing_purchase_payments set checkout_session_id='cs_test_foreign'
              where operation_id=${paymentId}
            `,
          () =>
            applicationDb`
              update billing_purchase_payments set checkout_session_id=${stripeSessionId}
              where operation_id=${paymentId}
            `,
        );
        await assertProofMismatchRetries(
          "payment-initiator-binding",
          () =>
            applicationDb`
              update billing_purchase_payments set initiator_user_id=${newOwnerId}
              where operation_id=${paymentId}
            `,
          () =>
            applicationDb`
              update billing_purchase_payments set initiator_user_id=${creatorId}
              where operation_id=${paymentId}
            `,
        );
        await assertProofMismatchRetries(
          "billing-authorization-reference",
          () =>
            applicationDb`
              update provisioning_orders
              set billing_authorization_ref='cs_test_foreign'
              where id=${orderId}
            `,
          () =>
            applicationDb`
              update provisioning_orders
              set billing_authorization_ref=${stripeSessionId}
              where id=${orderId}
            `,
        );
        await assertProofMismatchRetries(
          "immutable-payment-amount",
          () =>
            applicationDb`
              update billing_purchase_payments set amount_minor=1199
              where operation_id=${paymentId}
            `,
          () =>
            applicationDb`
              update billing_purchase_payments set amount_minor=1200
              where operation_id=${paymentId}
            `,
        );
        await assertProofMismatchRetries(
          "immutable-payment-currency",
          () =>
            applicationDb`
              update billing_purchase_payments set currency='EUR'
              where operation_id=${paymentId}
            `,
          () =>
            applicationDb`
              update billing_purchase_payments set currency='USD'
              where operation_id=${paymentId}
            `,
        );
        await assertClaimMismatchIsLost(
          "quoted-price-binding",
          () =>
            applicationDb`
              update provisioning_orders set quote_price_minor=1199
              where id=${orderId}
            `,
          () =>
            applicationDb`
              update provisioning_orders set quote_price_minor=1200
              where id=${orderId}
            `,
        );
        await assertProofMismatchRetries(
          "capture-effect-amount",
          () =>
            applicationDb`
              update billing_purchase_effects set amount_minor=1199
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects set amount_minor=1200
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "capture-effect-version",
          () =>
            applicationDb`
              update billing_purchase_effects set expected_version=5
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects set expected_version=4
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "capture-effect-kind",
          () =>
            applicationDb`
              update billing_purchase_effects set kind='refund'
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects set kind='capture'
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "capture-effect-evidence-id",
          () =>
            applicationDb`
              update billing_purchase_effects
              set supplier_evidence_id=${randomUUID()}
              where operation_id=${paymentId} and request_id=${requestId}
            `,
          () =>
            applicationDb`
              update billing_purchase_effects
              set supplier_evidence_id=${supplierEvidenceId}
              where operation_id=${paymentId} and request_id=${requestId}
            `,
        );
        await assertProofMismatchRetries(
          "capture-outbox-state",
          () =>
            applicationDb`
              update billing_provider_outbox set state='retry'
              where effect_key=${effectKey}
            `,
          () =>
            applicationDb`
              update billing_provider_outbox set state='completed'
              where effect_key=${effectKey}
            `,
        );
        await assertProofMismatchRetries(
          "capture-outbox-kind",
          () =>
            applicationDb`
              update billing_provider_outbox set kind='purchase_refund'
              where effect_key=${effectKey}
            `,
          () =>
            applicationDb`
              update billing_provider_outbox set kind='purchase_capture'
              where effect_key=${effectKey}
            `,
        );
        await assertProofMismatchRetries(
          "capture-outbox-key",
          () =>
            applicationDb`
              update billing_provider_outbox
              set effect_key=${`${effectKey}:tampered`}
              where effect_key=${effectKey}
            `,
          () =>
            applicationDb`
              update billing_provider_outbox
              set effect_key=${effectKey}
              where effect_key=${`${effectKey}:tampered`}
            `,
        );
        await assertProofMismatchRetries(
          "quoted-platform-binding",
          () =>
            applicationDb`
              update provisioning_orders set quote_snapshot=jsonb_set(
                quote_snapshot,'{platform}',to_jsonb('instagram'::text))
              where id=${orderId}
            `,
          () =>
            applicationDb`
              update provisioning_orders set quote_snapshot=jsonb_set(
                quote_snapshot,'{platform}',to_jsonb('tiktok'::text))
              where id=${orderId}
            `,
        );
        const ambiguousCheckoutOperationId = randomUUID();
        await assertProofMismatchRetries(
          "ambiguous-checkout-mapping",
          () =>
            applicationDb`
              insert into provisioning_operations
                (workspace_id,order_id,kind,operation_id,generation,
                  provider_namespace,request_hash,dispatch_status)
              values(${workspaceId},${orderId},'checkout',
                ${ambiguousCheckoutOperationId},2,'purchase-payment',
                ${`checkout-ambiguous:${orderId}`},'confirmed')
            `,
          () =>
            applicationDb`
              delete from provisioning_operations
              where operation_id=${ambiguousCheckoutOperationId}
            `,
        );
        expect(await stateSnapshot()).toEqual(originalOrderPayment);

        await applicationDb`
          insert into provisioning_operations
            (workspace_id,order_id,kind,operation_id,generation,
              provider_namespace,request_hash,dispatch_status)
          values(${workspaceId},${orderId},'refund',${unresolvedOperationId},1,
            'purchase-payment',${`refund:${orderId}`},'unknown')
        `;
        await applicationDb`
          insert into provisioning_outbox
            (workspace_id,order_id,topic,idempotency_key,payload,status)
          values(${workspaceId},${orderId},'provisioning.payment.cancel_lookup',
            ${`capture-projection-refund:${unresolvedOperationId}`},
            ${JSON.stringify({ operationId: unresolvedOperationId })}::jsonb,
            'pending')
        `;
        await applicationDb`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await applicationDb`
          update provisioning_outbox set status='pending',delivered_at=null,
            lease_owner=null,lease_until=null,next_attempt_at=null
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        const [paymentBeforeHold] = await observerDb<
          {
            state: string;
            paid_minor: string;
            refunded_minor: string;
          }[]
        >`
          select state,paid_minor::text as paid_minor,
            refunded_minor::text as refunded_minor
          from billing_purchase_payments where operation_id=${paymentId}
        `;
        const holdResult = await runProvisioningJobs(
          new Request("https://provisioning-projection.test/internal/jobs", {
            headers: { authorization: `Bearer ${token}` },
          }),
          { maxJobs: 1, leaseMilliseconds: 30_000 },
        );
        expect(holdResult).toEqual({
          claimed: 1,
          completed: 1,
          unknown: 0,
          failed: 0,
        });
        expect(requestLog).toHaveLength(beforeReplayRequests);
        const [orderWithOtherWork] = await observerDb<
          {
            payment_state: string;
            recovery_state: string;
            fulfillment_state: string;
            cancel_requested_at: Date | null;
            creator_actor_id: string;
          }[]
        >`
          select payment_state,recovery_state,fulfillment_state,
            cancel_requested_at,creator_actor_id from provisioning_orders
          where id=${orderId}
        `;
        expect(orderWithOtherWork).toEqual({
          payment_state: "confirmed",
          recovery_state: "reconciliation_required",
          fulfillment_state: "fulfilled",
          cancel_requested_at: null,
          creator_actor_id: creatorId,
        });
        const [paymentAfterHold] = await observerDb<
          {
            state: string;
            paid_minor: string;
            refunded_minor: string;
          }[]
        >`
          select state,paid_minor::text as paid_minor,
            refunded_minor::text as refunded_minor
          from billing_purchase_payments where operation_id=${paymentId}
        `;
        expect(paymentAfterHold).toEqual(paymentBeforeHold);

        const invalidHistoricalHash = "f".repeat(64);
        await applicationDb`
          update billing_purchase_effects
          set supplier_evidence_hash=${invalidHistoricalHash}
          where operation_id=${paymentId} and request_id=${requestId}
        `;
        await applicationDb`
          update billing_provider_outbox
          set payload=jsonb_set(payload,'{supplierEvidenceHash}',
            to_jsonb(${invalidHistoricalHash}::text))
          where effect_key=${effectKey}
        `;
        await applicationDb`
          update provisioning_operations set dispatch_status='unknown',
            attempts=12,lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await applicationDb`
          update provisioning_outbox set status='pending',delivered_at=null,
            lease_owner=null,lease_until=null,next_attempt_at=null
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        const [orderBeforeDeadLetter] = await observerDb<
          {
            payment_state: string;
            recovery_state: string;
            fulfillment_state: string;
            cancel_requested_at: Date | null;
            creator_actor_id: string;
            version: number;
          }[]
        >`
          select payment_state,recovery_state,fulfillment_state,
            cancel_requested_at,creator_actor_id,version
          from provisioning_orders where id=${orderId}
        `;
        const beforeDeadLetterRequests = requestLog.length;
        expect(
          await runProvisioningJobs(
            new Request("https://provisioning-projection.test/internal/jobs", {
              headers: { authorization: `Bearer ${token}` },
            }),
            { maxJobs: 1, leaseMilliseconds: 30_000 },
          ),
        ).toEqual({ claimed: 1, completed: 0, unknown: 1, failed: 0 });
        expect(requestLog).toHaveLength(beforeDeadLetterRequests);
        const [orderAfterDeadLetter] = await observerDb<
          {
            payment_state: string;
            recovery_state: string;
            fulfillment_state: string;
            cancel_requested_at: Date | null;
            creator_actor_id: string;
            version: number;
          }[]
        >`
          select payment_state,recovery_state,fulfillment_state,
            cancel_requested_at,creator_actor_id,version
          from provisioning_orders where id=${orderId}
        `;
        expect(orderAfterDeadLetter).toEqual({
          ...orderBeforeDeadLetter,
          recovery_state: "reconciliation_required",
          version: Number(orderBeforeDeadLetter?.version) + 1,
        });
        const [deadLetter] = await observerDb<
          {
            status: string;
            lease_owner: string | null;
            lease_until: Date | null;
          }[]
        >`
          select status,lease_owner,lease_until from provisioning_outbox
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        expect(deadLetter).toEqual({
          status: "dead_letter",
          lease_owner: null,
          lease_until: null,
        });
        const [exhaustedOperation] = await observerDb<
          {
            dispatch_status: string;
            attempts: number;
            lease_owner: string | null;
            lease_until: Date | null;
          }[]
        >`
          select dispatch_status,attempts,lease_owner,lease_until
          from provisioning_operations where operation_id=${handoffOperationId}
        `;
        expect(exhaustedOperation).toMatchObject({
          dispatch_status: "unknown",
          attempts: 13,
          lease_owner: null,
          lease_until: null,
        });
        const [links] = await observerDb<{ count: number }[]>`
          select count(*)::integer as count from billing_workspace_links
          where workspace_id=${workspaceId}::text
        `;
        expect(links?.count).toBe(0);
      } finally {
        globalThis.fetch = previousFetch;
        await closeDbModule();
        vi.resetModules();
        for (const [key, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 120_000);
  },
);

void native;
