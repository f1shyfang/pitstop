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
        [observer, db].map(async (client) => {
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
      if (!connectionString || !db || !observer)
        throw new Error("Guarded PostgreSQL fixture is unavailable.");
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
        await observer`
          update provisioning_outbox set next_attempt_at=null
          where order_id=${orderId}
            and topic='provisioning.payment.capture_lookup'
        `;
        const effectKey = `purchase:${paymentId}:capture:${requestId}`;
        const [unknownEffect] = await observer<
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
        const [retryOutbox] = await observer<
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
        const [captureLookup] = await observer<
          { status: string; topic: string }[]
        >`
          select status,topic from provisioning_outbox
          where order_id=${orderId} and topic='provisioning.payment.capture_lookup'
        `;
        expect(captureLookup).toMatchObject({ status: "pending" });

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
        const [billingProof] = await observer<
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
        const [effectProof] = await observer<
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
          supplier_evidence_revision: expect.any(Number),
        });
        expect(effectProof?.supplier_evidence_hash).toMatch(/^[0-9a-f]{64}$/);
        const [captureOutbox] = await observer<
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

        const identityDb = drizzle(db);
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
        const [memberships] = await observer<{ count: number }[]>`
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
        const [orderState] = await observer<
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
        const [handoff] = await observer<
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
        const [projectionOutbox] = await observer<{ status: string }[]>`
          select status from provisioning_outbox
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        expect(projectionOutbox?.status).toBe("delivered");
        const [owner] = await observer<{ owner_user_id: string }[]>`
          select owner_user_id from identity_workspaces where id=${workspaceId}
        `;
        expect(owner?.owner_user_id).toBe(newOwnerId);
        const [orderBeforeReplay] = await observer<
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
        const [auditBeforeReplay] = await observer<{ count: number }[]>`
          select count(*)::integer as count from identity_audit_events
          where action='provisioning.payment.capture_confirmed'
            and target_id=${orderId}
        `;
        expect(auditBeforeReplay?.count).toBe(1);
        await observer`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await observer`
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
          await observer<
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
        const [auditAfterReplay] = await observer<{ count: number }[]>`
          select count(*)::integer as count from identity_audit_events
          where action='provisioning.payment.capture_confirmed'
            and target_id=${orderId}
        `;
        expect(auditAfterReplay).toEqual(auditBeforeReplay);

        await db`
          insert into provisioning_operations
            (workspace_id,order_id,kind,operation_id,generation,
              provider_namespace,request_hash,dispatch_status)
          values(${workspaceId},${orderId},'refund',${unresolvedOperationId},1,
            'purchase-payment',${`refund:${orderId}`},'unknown')
        `;
        await db`
          insert into provisioning_outbox
            (workspace_id,order_id,topic,idempotency_key,payload,status)
          values(${workspaceId},${orderId},'provisioning.payment.cancel_lookup',
            ${`capture-projection-refund:${unresolvedOperationId}`},
            ${JSON.stringify({ operationId: unresolvedOperationId })}::jsonb,
            'pending')
        `;
        await db`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await db`
          update provisioning_outbox set status='pending',delivered_at=null,
            lease_owner=null,lease_until=null,next_attempt_at=null
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        const [paymentBeforeHold] = await observer<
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
        const [orderWithOtherWork] = await observer<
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
        const [paymentAfterHold] = await observer<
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
        await db`
          update billing_purchase_effects
          set supplier_evidence_hash=${invalidHistoricalHash}
          where operation_id=${paymentId} and request_id=${requestId}
        `;
        await db`
          update billing_provider_outbox
          set payload=jsonb_set(payload,'{supplierEvidenceHash}',
            to_jsonb(${invalidHistoricalHash}::text))
          where effect_key=${effectKey}
        `;
        await db`
          update provisioning_operations set dispatch_status='unknown',
            attempts=12,lease_owner=null,lease_until=null
          where operation_id=${handoffOperationId}
        `;
        await db`
          update provisioning_outbox set status='pending',delivered_at=null,
            lease_owner=null,lease_until=null,next_attempt_at=null
          where topic='provisioning.payment.capture_lookup'
            and order_id=${orderId}
        `;
        const [orderBeforeDeadLetter] = await observer<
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
        const [orderAfterDeadLetter] = await observer<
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
        const [deadLetter] = await observer<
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
        const [exhaustedOperation] = await observer<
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
        const [links] = await observer<{ count: number }[]>`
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
