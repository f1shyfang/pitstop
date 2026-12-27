import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  captureAllocation,
  openResearchFixture,
  type ResearchFixture,
} from "@/test/capture-native.test-fixture";

const canonical = captureAllocation();
const TEST_DATABASE = "slowlane_test_capture_20261026";
const connectionString =
  canonical ?? process.env.BILLING_CAPTURE_TEST_DATABASE_URL;
const appOrigin = "https://billing-capture.test";

describe.skipIf(!connectionString)(
  "Billing purchase capture using default factories on isolated PostgreSQL",
  () => {
    let schemaCreated = false;
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    let holder: ReturnType<typeof postgres>;
    let fixture: ResearchFixture | undefined;
    let schema = `billing_capture_${randomUUID().replaceAll("-", "")}`;
    const appName = `billing-capture-${schema.slice(-16)}`;
    const appUrl = () => {
      if (!connectionString)
        throw new Error("Missing guarded test connection.");
      const url = new URL(connectionString);
      url.searchParams.set("options", `-c search_path=${schema}`);
      url.searchParams.set("application_name", appName);
      return url.toString();
    };

    beforeAll(async () => {
      if (!connectionString)
        throw new Error(
          "Native capture tests require TEST_DATABASE_URL_UNPOOLED.",
        );
      if (canonical) {
        fixture = await openResearchFixture(canonical);
        schema = fixture.namespace;
      } else {
        const url = new URL(connectionString);
        if (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
          throw new Error("Capture tests require a PostgreSQL URL.");
        if (
          !["127.0.0.1", "localhost"].includes(url.hostname) ||
          url.port !== "55432" ||
          url.pathname !== `/${TEST_DATABASE}` ||
          /neon\.tech$/i.test(url.hostname) ||
          /production|prod/i.test(url.pathname)
        )
          throw new Error(
            `Capture tests require loopback port 55432 and database ${TEST_DATABASE}.`,
          );
        admin = postgres(connectionString, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: { application_name: appName },
          onnotice: () => {},
        });
        await admin.unsafe(`create schema "${schema}"`);
        schemaCreated = true;
      }
      const testOptions = {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: schema,
          application_name: appName,
          statement_timeout: 15_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      } as const;
      db = postgres(connectionString, testOptions);
      observer = postgres(connectionString, {
        ...testOptions,
        max: 1,
        connection: {
          ...testOptions.connection,
          application_name: `${appName}-observer`,
        },
      });
      holder = postgres(connectionString, {
        ...testOptions,
        max: 1,
        connection: {
          ...testOptions.connection,
          application_name: `${appName}-holder`,
        },
      });
      const [session] =
        await db`SELECT current_schema() AS namespace,current_setting('application_name') AS app`;
      expect(session).toEqual({ namespace: schema, app: appName });
      if (fixture) return;
      for (let version = 0; version <= 12; version++) {
        const name =
          version === 0
            ? "0000_create_users.sql"
            : `${String(version).padStart(4, "0")}_${
                [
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
                ][version]
              }.sql`;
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
    }, 120_000);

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
      await closeDbModule();
      await Promise.all(
        [holder, observer, db].map(async (client) => {
          if (client) await client.end({ timeout: 5 });
        }),
      );
      await fixture?.close();
      if (admin) {
        if (schemaCreated)
          await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        await admin.end({ timeout: 5 });
      }
    }, 30_000);

    it("verifies persisted delivery in the supplied AppTx and recovers captures safely", async () => {
      const activeConnection = connectionString;
      if (!activeConnection)
        throw new Error("Native capture connection is unavailable.");
      const previousEnv = {
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
        TEST_DATABASE_URL_UNPOOLED: process.env.TEST_DATABASE_URL_UNPOOLED,
        APP_ORIGIN: process.env.APP_ORIGIN,
        STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
        STRIPE_RETURN_BASE_URL: process.env.STRIPE_RETURN_BASE_URL,
        STRIPE_PRICE_IDS: process.env.STRIPE_PRICE_IDS,
        INTERNAL_JOB_TOKEN: process.env.INTERNAL_JOB_TOKEN,
        INTERNAL_JOB_SCOPES: process.env.INTERNAL_JOB_SCOPES,
      };
      const previousFetch = globalThis.fetch;
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const orderId = randomUUID();
      const operationId = randomUUID();
      const supplierOperationId = randomUUID();
      const evidenceId = randomUUID();
      const requestId = randomUUID();
      const recoveryOrderId = randomUUID();
      const recoveryOperationId = randomUUID();
      const recoverySupplierOperationId = randomUUID();
      const recoveryEvidenceId = randomUUID();
      const recoveryRequestId = randomUUID();
      const paidUnknownOrderId = randomUUID();
      const paidUnknownOperationId = randomUUID();
      const paidUnknownSupplierOperationId = randomUUID();
      const paidUnknownEvidenceId = randomUUID();
      const paidUnknownRequestId = randomUUID();
      const token = "capture-integration-token-012345678901234567890123";
      const expires = new Date(Date.now() + 10 * 60_000);
      const paymentIntentStates = new Map<
        string,
        "requires_capture" | "succeeded"
      >([
        ["pi_capture", "requires_capture"],
        ["pi_recovery", "requires_capture"],
        ["pi_paidunknown", "requires_capture"],
      ]);
      const sessionIntentIds = new Map([
        ["cs_test_capture", "pi_capture"],
        ["cs_test_recovery", "pi_recovery"],
        ["cs_test_paidunknown", "pi_paidunknown"],
      ]);
      const transportBindings = new Map([
        ["pi_capture", { operationId, evidenceId }],
        [
          "pi_recovery",
          {
            operationId: recoveryOperationId,
            evidenceId: recoveryEvidenceId,
          },
        ],
        [
          "pi_paidunknown",
          {
            operationId: paidUnknownOperationId,
            evidenceId: paidUnknownEvidenceId,
          },
        ],
      ]);
      const transportBoundaryCounts = new Map<string, number>();
      let probeTransportBoundary:
        | ((operationId: string, supplierEvidenceId: string) => Promise<void>)
        | null = null;
      const captureCounts = new Map<string, number>();
      const loseNextCaptureRead = new Set<string>();
      const requestLog: Array<{
        method: string;
        path: string;
        idempotencyKey: string | null;
      }> = [];
      const mockFetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          const method = init?.method ?? "GET";
          const headers = new Headers(init?.headers);
          requestLog.push({
            method,
            path: url.pathname,
            idempotencyKey: headers.get("idempotency-key"),
          });
          if (url.origin !== "https://api.stripe.com")
            throw new Error(`Unexpected external request: ${url.origin}`);
          const requestSession = url.pathname.match(
            /^\/v1\/checkout\/sessions\/(cs_test_(?:capture|recovery|paidunknown))$/,
          )?.[1];
          const transportIntent =
            (requestSession && sessionIntentIds.get(requestSession)) ??
            url.pathname.match(
              /^\/v1\/payment_intents\/(pi_(?:capture|recovery|paidunknown))(?:\/capture)?$/,
            )?.[1];
          if (transportIntent) {
            const binding = transportBindings.get(transportIntent);
            if (!binding || !probeTransportBoundary)
              throw new Error(
                "Capture transport boundary probe is unavailable.",
              );
            await probeTransportBoundary(
              binding.operationId,
              binding.evidenceId,
            );
            transportBoundaryCounts.set(
              transportIntent,
              (transportBoundaryCounts.get(transportIntent) ?? 0) + 1,
            );
          }
          const session = url.pathname.match(
            /^\/v1\/checkout\/sessions\/(cs_test_(?:capture|recovery|paidunknown))$/,
          )?.[1];
          if (method === "GET" && session) {
            const intentId = sessionIntentIds.get(session);
            if (!intentId)
              throw new Error(`Unexpected Stripe session: ${session}`);
            return Response.json({
              id: session,
              status: "complete",
              payment_status:
                paymentIntentStates.get(intentId) === "succeeded"
                  ? "paid"
                  : "unpaid",
              amount_total: 1200,
              currency: "usd",
              payment_intent: intentId,
            });
          }
          const retrieveIntent = url.pathname.match(
            /^\/v1\/payment_intents\/(pi_(?:capture|recovery|paidunknown))$/,
          )?.[1];
          if (method === "GET" && retrieveIntent) {
            if (loseNextCaptureRead.has(retrieveIntent)) {
              loseNextCaptureRead.delete(retrieveIntent);
              throw new TypeError("synthetic retrieve response loss");
            }
            const state = paymentIntentStates.get(retrieveIntent);
            return Response.json({
              id: retrieveIntent,
              status: state,
              amount: 1200,
              amount_capturable: state === "succeeded" ? 0 : 1200,
              amount_received: state === "succeeded" ? 1200 : 0,
              currency: "usd",
              latest_charge: {
                id: `ch_${retrieveIntent.slice(3)}`,
                amount: 1200,
                amount_refunded: 0,
                currency: "usd",
                captured: state === "succeeded",
                paid: state === "succeeded",
                payment_method_details: {
                  card: {
                    capture_before: Math.floor(expires.getTime() / 1000),
                  },
                },
              },
            });
          }
          const captureIntent = url.pathname.match(
            /^\/v1\/payment_intents\/(pi_(?:capture|recovery|paidunknown))\/capture$/,
          )?.[1];
          if (method === "POST" && captureIntent) {
            const count = (captureCounts.get(captureIntent) ?? 0) + 1;
            captureCounts.set(captureIntent, count);
            if (captureIntent === "pi_recovery" && count === 1) {
              loseNextCaptureRead.add(captureIntent);
              throw new TypeError("synthetic capture response loss");
            }
            if (captureIntent === "pi_paidunknown" && count === 1) {
              paymentIntentStates.set(captureIntent, "succeeded");
              loseNextCaptureRead.add(captureIntent);
              throw new TypeError("synthetic paid capture response loss");
            }
            paymentIntentStates.set(captureIntent, "succeeded");
            return Response.json({
              id: captureIntent,
              status: "succeeded",
            });
          }
          throw new Error(`Unexpected Stripe URL: ${url.pathname}`);
        },
      );

      Object.assign(process.env, {
        DATABASE_URL: appUrl(),
        DATABASE_URL_UNPOOLED: appUrl(),
        TEST_DATABASE_URL_UNPOOLED: appUrl(),
        APP_ORIGIN: appOrigin,
        STRIPE_SECRET_KEY: "sk_test_captureintegration123456789",
        STRIPE_WEBHOOK_SECRET: "whsec_captureintegration123456789",
        STRIPE_RETURN_BASE_URL: appOrigin,
        STRIPE_PRICE_IDS: "{}",
        INTERNAL_JOB_TOKEN: token,
        INTERNAL_JOB_SCOPES: "billing.jobs.run,provisioning.jobs.run",
      });
      globalThis.fetch = mockFetch as typeof fetch;
      await closeDbModule();
      vi.resetModules();
      try {
        const appDb = await import("@/lib/db");
        const { issuePurchaseServiceContext } = await import(
          "./purchase-service-context"
        );
        const { serviceCapabilityForCli, withServiceWorkspaceMutation } =
          await import("@/lib/jobs/service");
        const {
          createDefaultBillingEffects,
          createDefaultPurchasePaymentActions,
        } = await import("./effect-runtime");
        const { verifyProvisioningDeliveryOnAppTx } = await import(
          "@/modules/provisioning/adapters/billing-purchase-payment"
        );
        const {
          provisioningEvents,
          provisioningOffers,
          provisioningOperations,
          provisioningOrders,
          provisioningUnits,
        } = await import("@/modules/provisioning/infrastructure/schema");
        const { identityMemberships, identityWorkspaces } = await import(
          "@/lib/db/schema"
        );
        const { users } = await import("@/modules/users/infrastructure/schema");
        const { sql } = await import("drizzle-orm");

        await appDb.getDb().transaction(async (tx) => {
          await tx
            .insert(users)
            .values({ id: actorId, email: "capture@example.invalid" });
          await tx.insert(identityWorkspaces).values({
            id: workspaceId,
            name: "Capture integration",
            ownerUserId: actorId,
          });
          await tx
            .insert(identityMemberships)
            .values({ workspaceId, userId: actorId });
          const [offer] = await tx
            .insert(provisioningOffers)
            .values({
              supplierId: "capture-supplier",
              externalOfferId: `capture-${orderId}`,
              platform: "tiktok",
              version: 1,
              attributes: {},
              priceMinor: 1200,
              currency: "USD",
              availableCount: 0,
              verifiedAt: new Date(Date.now() - 60_000),
              validUntil: expires,
              sourceEvidenceRef: `catalog-${orderId}`,
              availabilityMode: "indicative",
            })
            .returning();
          await tx.insert(provisioningOrders).values({
            id: orderId,
            workspaceId,
            creatorActorId: actorId,
            offerId: offer.id,
            offerVersion: 1,
            quotePriceMinor: 1200,
            currency: "USD",
            quoteSnapshot: {
              supplierId: "capture-supplier",
              platform: "tiktok",
              priceMinor: 1200,
              currency: "USD",
            },
            billingAuthorizationRef: "cs_test_capture",
            billingAuthorizationExpiresAt: expires,
            fulfillment: "fulfilled",
            payment: "pending",
            recovery: "clear",
            version: 1,
          });
          await tx.insert(provisioningOperations).values([
            {
              workspaceId,
              orderId,
              kind: "submit",
              operationId: supplierOperationId,
              providerNamespace: "supplier",
              requestHash: `supplier-${orderId}`,
              dispatchStatus: "confirmed",
              evidenceRef: `delivery-${orderId}`,
            },
            {
              workspaceId,
              orderId,
              kind: "checkout",
              operationId,
              providerNamespace: "purchase-payment",
              requestHash: `billing-${orderId}`,
              dispatchStatus: "confirmed",
            },
          ]);
          await tx.insert(provisioningUnits).values({
            supplierId: "capture-supplier",
            externalUnitId: `unit-${orderId}`,
            offerId: offer.id,
            platform: "tiktok",
            state: "delivered",
            sourceEvidenceRef: `delivery-${orderId}`,
            originWorkspaceId: workspaceId,
            originOrderId: orderId,
          });
          await tx.insert(provisioningEvents).values({
            id: evidenceId,
            providerNamespace: "supplier",
            eventId: `delivery-${orderId}`,
            payloadDigest: `digest-${orderId}`,
            sanitizedPayload: {
              operationId: supplierOperationId,
              status: "delivered",
              externalReference: `supplier-order-${orderId}`,
              evidenceRef: `delivery-${orderId}`,
              sourceVersion: "1",
              unitId: `unit-${orderId}`,
              platform: "tiktok",
            },
            evidenceRef: `delivery-${orderId}`,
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
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,authorized_minor,authorization_expires_at,provider_payment_id,evidence_version,checkout_intent_key)
            values(${operationId},${workspaceId},${actorId},${orderId},1200,'USD','authorized',1200,${expires.toISOString()},'cs_test_capture',4,${`purchase:${operationId}`})
          `);
        });

        const issuedContext = (targetOperationId = operationId) =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            { workspaceId, initiatorUserId: actorId },
            "owner",
            async (_tx, identity) =>
              issuePurchaseServiceContext({
                operationId: targetOperationId,
                identity,
              }),
          );
        const direct = createDefaultPurchasePaymentActions(
          appDb.getDb() as never,
        );
        const proofInput = {
          operationId,
          workspaceId,
          orderId,
          initiatorUserId: actorId,
          supplierEvidenceId: evidenceId,
        };
        const verify = (overrides: Partial<typeof proofInput> = {}) =>
          appDb.getDb().transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx as never, {
              ...proofInput,
              ...overrides,
            }),
          );
        await expect(verify()).resolves.toMatchObject({
          verified: true,
          operationId,
          workspaceId,
          orderId,
          supplierEvidenceId: evidenceId,
          revision: 1,
        });
        for (const badScope of [
          { orderId: randomUUID() },
          { workspaceId: randomUUID() },
          { initiatorUserId: randomUUID() },
          { supplierEvidenceId: randomUUID() },
        ])
          await expect(verify(badScope)).rejects.toThrow();

        await observer.unsafe(
          "update provisioning_events set authentication_metadata=$1::jsonb where id=$2",
          [
            JSON.stringify({ transport: "https", authentication: "none" }),
            evidenceId,
          ],
        );
        await expect(verify()).rejects.toThrow();
        await observer.unsafe(
          "update provisioning_events set authentication_metadata=$1::jsonb where id=$2",
          [
            JSON.stringify({
              transport: "https",
              authentication: "supplier_api_bearer",
            }),
            evidenceId,
          ],
        );
        await observer.unsafe(
          "insert into provisioning_events(provider_namespace,event_id,payload_digest,sanitized_payload,evidence_ref,authentication_metadata,operation_id,source_version,processing_status) values('supplier',$1,'later-proof',$2::jsonb,'later-evidence',$3::jsonb,$4,'2','processed')",
          [
            `later-${supplierOperationId}`,
            JSON.stringify({
              status: "delivered",
              unitId: `unit-${orderId}`,
              platform: "tiktok",
            }),
            JSON.stringify({
              transport: "https",
              authentication: "supplier_api_bearer",
            }),
            supplierOperationId,
          ],
        );
        await expect(verify()).rejects.toThrow();
        await observer.unsafe(
          "delete from provisioning_events where event_id=$1",
          [`later-${supplierOperationId}`],
        );
        await observer.unsafe(
          "update provisioning_units set supplier_id='foreign-supplier' where origin_order_id=$1",
          [orderId],
        );
        await expect(verify()).rejects.toThrow();
        await observer.unsafe(
          "update provisioning_units set supplier_id='capture-supplier' where origin_order_id=$1",
          [orderId],
        );
        await observer.unsafe(
          "update provisioning_orders set quote_snapshot=$1::jsonb where id=$2",
          [
            JSON.stringify({
              supplierId: "capture-supplier",
              platform: "instagram",
              priceMinor: 1200,
              currency: "USD",
            }),
            orderId,
          ],
        );
        await expect(verify()).rejects.toThrow();
        await observer.unsafe(
          "update provisioning_orders set quote_snapshot=$1::jsonb where id=$2",
          [
            JSON.stringify({
              supplierId: "capture-supplier",
              platform: "tiktok",
              priceMinor: 1200,
              currency: "USD",
            }),
            orderId,
          ],
        );
        await observer.unsafe(
          "update billing_purchase_payments set authorization_expires_at=now()-interval '1 minute' where operation_id=$1",
          [operationId],
        );
        await expect(verify()).rejects.toThrow();
        await observer.unsafe(
          "update billing_purchase_payments set authorization_expires_at=$1 where operation_id=$2",
          [expires.toISOString(), operationId],
        );

        await expect(verify()).resolves.toMatchObject({ verified: true });
        let signalProofLock!: () => void;
        let releaseProofLock!: () => void;
        const proofLockReady = new Promise<void>((resolve) => {
          signalProofLock = resolve;
        });
        const proofLockGate = new Promise<void>((resolve) => {
          releaseProofLock = resolve;
        });
        const barrier = holder.begin(async (transaction) => {
          // Supplier event writers lock their order first (lockJob). The
          // verifier deliberately reads the event under that same fence.
          const [locked] = await transaction.unsafe(
            "select id from provisioning_orders where id=$1 for update",
            [orderId],
          );
          expect(locked?.id).toBe(orderId);
          await transaction.unsafe(
            "select id from provisioning_events where id=$1 for update",
            [evidenceId],
          );
          await transaction.unsafe(
            "update provisioning_events set authentication_metadata=$1::jsonb where id=$2",
            [
              JSON.stringify({ transport: "https", authentication: "none" }),
              evidenceId,
            ],
          );
          signalProofLock();
          await proofLockGate;
        });
        await proofLockReady;
        const lockRequestId = randomUUID();
        const callsBeforeProofLock = mockFetch.mock.calls.length;
        const blockedCapture = direct
          .captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId: lockRequestId,
            supplierEvidenceId: evidenceId,
          })
          .then(
            () => null,
            (error: unknown) => error,
          );
        let waitingOnProofLock = false;
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          const activity = await observer.unsafe(
            "select count(*)::int as count from pg_stat_activity where application_name=$1 and wait_event_type='Lock' and query ilike '%provisioning_orders%' and exists (select 1 from pg_stat_activity blocker where blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)) and blocker.application_name=$2)",
            [appName, `${appName}-holder`],
          );
          if (activity[0]?.count > 0) {
            waitingOnProofLock = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        try {
          expect(waitingOnProofLock).toBe(true);
          expect(mockFetch.mock.calls.length).toBe(callsBeforeProofLock);
        } finally {
          releaseProofLock();
          await barrier;
        }
        expect(await blockedCapture).toBeInstanceOf(Error);
        expect(mockFetch.mock.calls.length).toBe(callsBeforeProofLock);
        await observer.unsafe(
          "update provisioning_events set authentication_metadata=$1::jsonb where id=$2",
          [
            JSON.stringify({
              transport: "https",
              authentication: "supplier_api_bearer",
            }),
            evidenceId,
          ],
        );

        let signalPaymentLock!: () => void;
        let releasePaymentLock!: () => void;
        const paymentLockReady = new Promise<void>((resolve) => {
          signalPaymentLock = resolve;
        });
        const paymentLockGate = new Promise<void>((resolve) => {
          releasePaymentLock = resolve;
        });
        const paymentBarrier = holder.begin(async (transaction) => {
          await transaction.unsafe(
            "select operation_id from billing_purchase_payments where operation_id=$1 for update",
            [operationId],
          );
          await transaction.unsafe(
            "update billing_purchase_payments set authorized_minor=1100 where operation_id=$1",
            [operationId],
          );
          signalPaymentLock();
          await paymentLockGate;
        });
        await paymentLockReady;
        const callsBeforePaymentLock = mockFetch.mock.calls.length;
        const blockedPaymentCapture = direct
          .captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId: randomUUID(),
            supplierEvidenceId: evidenceId,
          })
          .then(
            () => null,
            (error: unknown) => error,
          );
        let waitingOnPaymentLock = false;
        const paymentDeadline = Date.now() + 3_000;
        while (Date.now() < paymentDeadline) {
          const activity = await observer.unsafe(
            "select count(*)::int as count from pg_stat_activity where application_name=$1 and wait_event_type='Lock'",
            [appName],
          );
          if (activity[0]?.count > 0) {
            waitingOnPaymentLock = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        try {
          expect(waitingOnPaymentLock).toBe(true);
          expect(mockFetch.mock.calls.length).toBe(callsBeforePaymentLock);
        } finally {
          releasePaymentLock();
          await paymentBarrier;
        }
        expect(await blockedPaymentCapture).toBeInstanceOf(Error);
        expect(mockFetch.mock.calls.length).toBe(callsBeforePaymentLock);
        await observer.unsafe(
          "update billing_purchase_payments set authorized_minor=1200 where operation_id=$1",
          [operationId],
        );

        const paymentCountBefore = await observer.unsafe(
          "select count(*)::int as count from billing_purchase_effects",
        );
        await expect(
          direct.captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId: randomUUID(),
            supplierEvidenceId: randomUUID(),
          }),
        ).rejects.toThrow();
        expect(
          await observer.unsafe(
            "select count(*)::int as count from billing_purchase_effects",
          ),
        ).toEqual(paymentCountBefore);

        const blockedRequestId = randomUUID();
        await observer.unsafe(`
          create function capture_test_reject_effect() returns trigger language plpgsql as $$
          begin
            if new.request_id = '${blockedRequestId}' then
              raise exception 'synthetic test-owned capture SQL failure';
            end if;
            return new;
          end $$
        `);
        await observer.unsafe(`
          create trigger capture_test_reject_effect_trigger before insert on billing_purchase_effects
          for each row execute function capture_test_reject_effect()
        `);
        const callsBeforeSqlFailure = mockFetch.mock.calls.length;
        await expect(
          direct.captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId: blockedRequestId,
            supplierEvidenceId: evidenceId,
          }),
        ).rejects.toThrow();
        expect(
          await observer.unsafe(
            "select count(*)::int as count from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [operationId, blockedRequestId],
          ),
        ).toEqual([{ count: 0 }]);
        expect(
          await observer.unsafe(
            "select count(*)::int as count from billing_provider_outbox where effect_key=$1",
            [`purchase:${operationId}:capture:${blockedRequestId}`],
          ),
        ).toEqual([{ count: 0 }]);
        expect(mockFetch.mock.calls.length).toBe(callsBeforeSqlFailure);
        await observer.unsafe(
          "drop trigger capture_test_reject_effect_trigger on billing_purchase_effects",
        );
        await observer.unsafe("drop function capture_test_reject_effect()");

        const unissued = {
          principal: "provisioning",
          operationId,
          workspaceId,
          initiatorUserId: actorId,
        };
        await expect(
          direct.captureVerifiedPurchase(unissued as never, {
            operationId,
            expectedVersion: 4,
            requestId: randomUUID(),
            supplierEvidenceId: evidenceId,
          }),
        ).rejects.toThrow();
        await expect(
          direct.captureVerifiedPurchase(await issuedContext(), {
            operationId: randomUUID(),
            expectedVersion: 4,
            requestId: randomUUID(),
            supplierEvidenceId: evidenceId,
          }),
        ).rejects.toThrow();
        const savedScopes = process.env.INTERNAL_JOB_SCOPES;
        process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
        await expect(
          Promise.resolve().then(() => issuedContext()),
        ).rejects.toThrow();
        process.env.INTERNAL_JOB_SCOPES = savedScopes;
        const savedStripeKey = process.env.STRIPE_SECRET_KEY;
        delete process.env.STRIPE_SECRET_KEY;
        const closed = createDefaultPurchasePaymentActions(
          appDb.getDb() as never,
        );
        await expect(
          closed.captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId: randomUUID(),
            supplierEvidenceId: evidenceId,
          }),
        ).rejects.toThrow();
        process.env.STRIPE_SECRET_KEY = savedStripeKey;

        probeTransportBoundary = async (targetOperationId, targetEvidenceId) =>
          observer.begin(async (transaction) => {
            await transaction.unsafe(
              "select operation_id from billing_purchase_payments where operation_id=$1 for update nowait",
              [targetOperationId],
            );
            await transaction.unsafe(
              "select id from provisioning_events where id=$1 for update nowait",
              [targetEvidenceId],
            );
          });

        const initialRequestOffset = requestLog.length;
        const directPaid = await direct.captureVerifiedPurchase(
          await issuedContext(),
          {
            operationId,
            expectedVersion: 4,
            requestId,
            supplierEvidenceId: evidenceId,
          },
        );
        expect(directPaid.state).toBe("paid");
        expect(captureCounts.get("pi_capture")).toBe(1);
        expect(transportBoundaryCounts.get("pi_capture")).toBe(5);
        expect(
          requestLog
            .slice(initialRequestOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", "/v1/checkout/sessions/cs_test_capture"],
          ["GET", "/v1/payment_intents/pi_capture"],
          ["POST", "/v1/payment_intents/pi_capture/capture"],
          ["GET", "/v1/checkout/sessions/cs_test_capture"],
          ["GET", "/v1/payment_intents/pi_capture"],
        ]);
        const expectedCaptureKey = `purchase-capture:${operationId}:${requestId}`;
        expect(
          requestLog
            .slice(initialRequestOffset)
            .find(({ method }) => method === "POST")?.idempotencyKey,
        ).toBe(expectedCaptureKey);
        const directEffect = await observer.unsafe(
          "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [operationId, requestId],
        );
        expect(directEffect[0]).toMatchObject({
          state: "confirmed",
          supplier_evidence_id: evidenceId,
          supplier_evidence_revision: 1,
        });
        expect(directEffect[0]?.supplier_evidence_hash).toMatch(
          /^[0-9a-f]{64}$/,
        );
        const directOutbox = await observer.unsafe(
          "select state, payload from billing_provider_outbox where effect_key=$1",
          [`purchase:${operationId}:capture:${requestId}`],
        );
        expect(directOutbox[0]?.state).toBe("completed");

        await appDb.getDb().transaction(async (tx) => {
          const [offer] = await tx
            .insert(provisioningOffers)
            .values({
              supplierId: "capture-supplier",
              externalOfferId: `capture-${recoveryOrderId}`,
              platform: "tiktok",
              version: 1,
              attributes: {},
              priceMinor: 1200,
              currency: "USD",
              availableCount: 0,
              verifiedAt: new Date(Date.now() - 60_000),
              validUntil: expires,
              sourceEvidenceRef: `catalog-${recoveryOrderId}`,
              availabilityMode: "indicative",
            })
            .returning();
          await tx.insert(provisioningOrders).values({
            id: recoveryOrderId,
            workspaceId,
            creatorActorId: actorId,
            offerId: offer.id,
            offerVersion: 1,
            quotePriceMinor: 1200,
            currency: "USD",
            quoteSnapshot: {
              supplierId: "capture-supplier",
              platform: "tiktok",
              priceMinor: 1200,
              currency: "USD",
            },
            billingAuthorizationRef: "cs_test_recovery",
            billingAuthorizationExpiresAt: expires,
            fulfillment: "fulfilled",
            payment: "pending",
            recovery: "clear",
            version: 1,
          });
          await tx.insert(provisioningOperations).values([
            {
              workspaceId,
              orderId: recoveryOrderId,
              kind: "submit",
              operationId: recoverySupplierOperationId,
              providerNamespace: "supplier",
              requestHash: `supplier-${recoveryOrderId}`,
              dispatchStatus: "confirmed",
              evidenceRef: `delivery-${recoveryOrderId}`,
            },
            {
              workspaceId,
              orderId: recoveryOrderId,
              kind: "checkout",
              operationId: recoveryOperationId,
              providerNamespace: "purchase-payment",
              requestHash: `billing-${recoveryOrderId}`,
              dispatchStatus: "confirmed",
            },
          ]);
          await tx.insert(provisioningUnits).values({
            supplierId: "capture-supplier",
            externalUnitId: `unit-${recoveryOrderId}`,
            offerId: offer.id,
            platform: "tiktok",
            state: "delivered",
            sourceEvidenceRef: `delivery-${recoveryOrderId}`,
            originWorkspaceId: workspaceId,
            originOrderId: recoveryOrderId,
          });
          await tx.insert(provisioningEvents).values({
            id: recoveryEvidenceId,
            providerNamespace: "supplier",
            eventId: `delivery-${recoveryOrderId}`,
            payloadDigest: `digest-${recoveryOrderId}`,
            sanitizedPayload: {
              operationId: recoverySupplierOperationId,
              status: "delivered",
              externalReference: `supplier-order-${recoveryOrderId}`,
              evidenceRef: `delivery-${recoveryOrderId}`,
              sourceVersion: "1",
              unitId: `unit-${recoveryOrderId}`,
              platform: "tiktok",
            },
            evidenceRef: `delivery-${recoveryOrderId}`,
            authenticationMetadata: {
              transport: "https",
              authentication: "supplier_api_bearer",
            },
            operationId: recoverySupplierOperationId,
            sourceVersion: "1",
            processingStatus: "processed",
          });
          await tx.execute(sql`
            insert into billing_purchase_payments
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,authorized_minor,authorization_expires_at,provider_payment_id,evidence_version,checkout_intent_key)
            values(${recoveryOperationId},${workspaceId},${actorId},${recoveryOrderId},1200,'USD','authorized',1200,${expires.toISOString()},'cs_test_recovery',4,${`purchase:${recoveryOperationId}`})
          `);
        });

        await expect(
          direct.captureVerifiedPurchase(
            await issuedContext(recoveryOperationId),
            {
              operationId: recoveryOperationId,
              expectedVersion: 4,
              requestId: recoveryRequestId,
              supplierEvidenceId: recoveryEvidenceId,
            },
          ),
        ).rejects.toThrow();
        expect(captureCounts.get("pi_recovery")).toBe(1);
        expect(paymentIntentStates.get("pi_recovery")).toBe("requires_capture");
        const recoveryEffectKey = `purchase:${recoveryOperationId}:capture:${recoveryRequestId}`;
        const unknownEffect = await observer.unsafe(
          "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [recoveryOperationId, recoveryRequestId],
        );
        expect(unknownEffect[0]).toMatchObject({
          state: "unknown",
          supplier_evidence_id: recoveryEvidenceId,
          supplier_evidence_revision: 1,
        });
        expect(unknownEffect[0]?.supplier_evidence_hash).toMatch(
          /^[0-9a-f]{64}$/,
        );
        const retryOutbox = await observer.unsafe(
          "select state, payload from billing_provider_outbox where effect_key=$1",
          [recoveryEffectKey],
        );
        expect(retryOutbox[0]?.state).toBe("retry");
        expect(retryOutbox[0]?.payload).toMatchObject({
          operationId: recoveryOperationId,
          requestId: recoveryRequestId,
          expectedVersion: 4,
          supplierEvidenceId: recoveryEvidenceId,
        });

        await observer.unsafe(
          "update provisioning_orders set version=2 where id=$1",
          [recoveryOrderId],
        );
        const changedProof = await appDb.getDb().transaction((tx) =>
          verifyProvisioningDeliveryOnAppTx(tx as never, {
            operationId: recoveryOperationId,
            workspaceId,
            orderId: recoveryOrderId,
            initiatorUserId: actorId,
            supplierEvidenceId: recoveryEvidenceId,
          }),
        );
        expect(changedProof.revision).toBe(2);
        const [proofReceipt] = await observer.unsafe(
          "select received_at from provisioning_events where id=$1",
          [recoveryEvidenceId],
        );
        const changedProofHash = createHash("sha256")
          .update(
            JSON.stringify([
              recoveryOperationId,
              workspaceId,
              recoveryOrderId,
              recoveryEvidenceId,
              changedProof.revision,
              new Date(proofReceipt.received_at).toISOString(),
            ]),
          )
          .digest("hex");
        expect(changedProofHash).not.toBe(
          unknownEffect[0]?.supplier_evidence_hash,
        );
        const changedProofState = {
          payment: await observer.unsafe(
            "select state, paid_minor::text as paid_minor, evidence_version from billing_purchase_payments where operation_id=$1",
            [recoveryOperationId],
          ),
          effect: await observer.unsafe(
            "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [recoveryOperationId, recoveryRequestId],
          ),
          outbox: await observer.unsafe(
            "select state, payload, attempts from billing_provider_outbox where effect_key=$1",
            [recoveryEffectKey],
          ),
        };
        const beforeChangedProofReplayHttpCount = mockFetch.mock.calls.length;
        await expect(
          direct.captureVerifiedPurchase(
            await issuedContext(recoveryOperationId),
            {
              operationId: recoveryOperationId,
              expectedVersion: 4,
              requestId: recoveryRequestId,
              supplierEvidenceId: recoveryEvidenceId,
            },
          ),
        ).rejects.toThrow(
          "Supplier proof changed for the original capture request",
        );
        expect(mockFetch.mock.calls.length).toBe(
          beforeChangedProofReplayHttpCount,
        );
        expect({
          payment: await observer.unsafe(
            "select state, paid_minor::text as paid_minor, evidence_version from billing_purchase_payments where operation_id=$1",
            [recoveryOperationId],
          ),
          effect: await observer.unsafe(
            "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [recoveryOperationId, recoveryRequestId],
          ),
          outbox: await observer.unsafe(
            "select state, payload, attempts from billing_provider_outbox where effect_key=$1",
            [recoveryEffectKey],
          ),
        }).toEqual(changedProofState);
        await observer.unsafe(
          "update provisioning_orders set version=1 where id=$1",
          [recoveryOrderId],
        );

        const restartedRunner = createDefaultBillingEffects(
          appDb.getDb() as never,
        );
        if (!restartedRunner)
          throw new Error(
            "Configured restarted default effects were unavailable.",
          );
        const paymentBeforeUnpaidLookup = await observer.unsafe(
          "select state,paid_minor::text as paid_minor,authorized_minor::text as authorized_minor,evidence_version,authorization_expires_at from billing_purchase_payments where operation_id=$1",
          [recoveryOperationId],
        );
        const retryRequestOffset = requestLog.length;
        expect(await restartedRunner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        const retryRequests = requestLog.slice(retryRequestOffset);
        expect(retryRequests.map(({ method, path }) => [method, path])).toEqual(
          [
            ["GET", "/v1/checkout/sessions/cs_test_recovery"],
            ["GET", "/v1/payment_intents/pi_recovery"],
          ],
        );
        expect(retryRequests.some(({ method }) => method === "POST")).toBe(
          false,
        );
        expect(captureCounts.get("pi_recovery")).toBe(1);
        expect(paymentIntentStates.get("pi_recovery")).toBe("requires_capture");
        expect(transportBoundaryCounts.get("pi_recovery")).toBe(7);
        const heldPayment = await observer.unsafe(
          "select state,paid_minor::text as paid_minor,authorized_minor::text as authorized_minor,evidence_version,authorization_expires_at from billing_purchase_payments where operation_id=$1",
          [recoveryOperationId],
        );
        expect(heldPayment[0]).toMatchObject({
          state: "authorized",
          paid_minor: "0",
          authorized_minor: "1200",
          evidence_version: 4,
        });
        expect(heldPayment).toEqual(paymentBeforeUnpaidLookup);
        const heldEffect = await observer.unsafe(
          "select state, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [recoveryOperationId, recoveryRequestId],
        );
        expect(heldEffect[0]).toMatchObject({
          state: "unknown",
          supplier_evidence_revision: 1,
          supplier_evidence_hash: unknownEffect[0]?.supplier_evidence_hash,
        });
        const heldOutbox = await observer.unsafe(
          "select state,lease_token,lease_until,available_at,attempts from billing_provider_outbox where effect_key=$1",
          [recoveryEffectKey],
        );
        expect(heldOutbox[0]).toMatchObject({
          state: "retry",
          lease_token: null,
          lease_until: null,
          attempts: 1,
        });
        expect(new Date(heldOutbox[0]?.available_at).getTime()).toBeGreaterThan(
          Date.now(),
        );
        const replayBefore = {
          payment: await observer.unsafe(
            "select state, paid_minor::text as paid_minor, evidence_version from billing_purchase_payments where operation_id=$1",
            [operationId],
          ),
          effect: await observer.unsafe(
            "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [operationId, requestId],
          ),
          outbox: await observer.unsafe(
            "select state, payload, attempts from billing_provider_outbox where effect_key=$1",
            [`purchase:${operationId}:capture:${requestId}`],
          ),
        };
        const replayHttpCount = mockFetch.mock.calls.length;
        const completedReplay = await direct.captureVerifiedPurchase(
          await issuedContext(operationId),
          {
            operationId,
            expectedVersion: 4,
            requestId,
            supplierEvidenceId: evidenceId,
          },
        );
        expect(completedReplay.state).toBe("paid");
        expect(mockFetch.mock.calls.length).toBe(replayHttpCount);
        expect({
          payment: await observer.unsafe(
            "select state, paid_minor::text as paid_minor, evidence_version from billing_purchase_payments where operation_id=$1",
            [operationId],
          ),
          effect: await observer.unsafe(
            "select state, supplier_evidence_id, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [operationId, requestId],
          ),
          outbox: await observer.unsafe(
            "select state, payload, attempts from billing_provider_outbox where effect_key=$1",
            [`purchase:${operationId}:capture:${requestId}`],
          ),
        }).toEqual(replayBefore);

        await appDb.getDb().transaction(async (tx) => {
          const [offer] = await tx
            .insert(provisioningOffers)
            .values({
              supplierId: "capture-supplier",
              externalOfferId: `capture-${paidUnknownOrderId}`,
              platform: "tiktok",
              version: 1,
              attributes: {},
              priceMinor: 1200,
              currency: "USD",
              availableCount: 0,
              verifiedAt: new Date(Date.now() - 60_000),
              validUntil: expires,
              sourceEvidenceRef: `catalog-${paidUnknownOrderId}`,
              availabilityMode: "indicative",
            })
            .returning();
          await tx.insert(provisioningOrders).values({
            id: paidUnknownOrderId,
            workspaceId,
            creatorActorId: actorId,
            offerId: offer.id,
            offerVersion: 1,
            quotePriceMinor: 1200,
            currency: "USD",
            quoteSnapshot: {
              supplierId: "capture-supplier",
              platform: "tiktok",
              priceMinor: 1200,
              currency: "USD",
            },
            billingAuthorizationRef: "cs_test_paidunknown",
            billingAuthorizationExpiresAt: expires,
            fulfillment: "fulfilled",
            payment: "pending",
            recovery: "clear",
            version: 1,
          });
          await tx.insert(provisioningOperations).values([
            {
              workspaceId,
              orderId: paidUnknownOrderId,
              kind: "submit",
              operationId: paidUnknownSupplierOperationId,
              providerNamespace: "supplier",
              requestHash: `supplier-${paidUnknownOrderId}`,
              dispatchStatus: "confirmed",
              evidenceRef: `delivery-${paidUnknownOrderId}`,
            },
            {
              workspaceId,
              orderId: paidUnknownOrderId,
              kind: "checkout",
              operationId: paidUnknownOperationId,
              providerNamespace: "purchase-payment",
              requestHash: `billing-${paidUnknownOrderId}`,
              dispatchStatus: "confirmed",
            },
          ]);
          await tx.insert(provisioningUnits).values({
            supplierId: "capture-supplier",
            externalUnitId: `unit-${paidUnknownOrderId}`,
            offerId: offer.id,
            platform: "tiktok",
            state: "delivered",
            sourceEvidenceRef: `delivery-${paidUnknownOrderId}`,
            originWorkspaceId: workspaceId,
            originOrderId: paidUnknownOrderId,
          });
          await tx.insert(provisioningEvents).values({
            id: paidUnknownEvidenceId,
            providerNamespace: "supplier",
            eventId: `delivery-${paidUnknownOrderId}`,
            payloadDigest: `digest-${paidUnknownOrderId}`,
            sanitizedPayload: {
              operationId: paidUnknownSupplierOperationId,
              status: "delivered",
              externalReference: `supplier-order-${paidUnknownOrderId}`,
              evidenceRef: `delivery-${paidUnknownOrderId}`,
              sourceVersion: "1",
              unitId: `unit-${paidUnknownOrderId}`,
              platform: "tiktok",
            },
            evidenceRef: `delivery-${paidUnknownOrderId}`,
            authenticationMetadata: {
              transport: "https",
              authentication: "supplier_api_bearer",
            },
            operationId: paidUnknownSupplierOperationId,
            sourceVersion: "1",
            processingStatus: "processed",
          });
          await tx.execute(sql`
            insert into billing_purchase_payments
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,authorized_minor,authorization_expires_at,provider_payment_id,evidence_version,checkout_intent_key)
            values(${paidUnknownOperationId},${workspaceId},${actorId},${paidUnknownOrderId},1200,'USD','authorized',1200,${expires.toISOString()},'cs_test_paidunknown',4,${`purchase:${paidUnknownOperationId}`})
          `);
        });

        const paidUnknownEffectKey = `purchase:${paidUnknownOperationId}:capture:${paidUnknownRequestId}`;
        await expect(
          direct.captureVerifiedPurchase(
            await issuedContext(paidUnknownOperationId),
            {
              operationId: paidUnknownOperationId,
              expectedVersion: 4,
              requestId: paidUnknownRequestId,
              supplierEvidenceId: paidUnknownEvidenceId,
            },
          ),
        ).rejects.toThrow();
        expect(captureCounts.get("pi_paidunknown")).toBe(1);
        expect(paymentIntentStates.get("pi_paidunknown")).toBe("succeeded");
        const paidUnknownEffect = await observer.unsafe(
          "select state, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [paidUnknownOperationId, paidUnknownRequestId],
        );
        expect(paidUnknownEffect[0]).toMatchObject({
          state: "unknown",
          supplier_evidence_revision: 1,
        });
        expect(paidUnknownEffect[0]?.supplier_evidence_hash).toMatch(
          /^[0-9a-f]{64}$/,
        );
        const paidUnknownOffset = requestLog.length;
        const paidUnknownRunner = createDefaultBillingEffects(
          appDb.getDb() as never,
        );
        if (!paidUnknownRunner)
          throw new Error("Paid-unknown default runner was unavailable.");
        expect(await paidUnknownRunner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const paidUnknownRecoveryRequests = requestLog.slice(paidUnknownOffset);
        expect(
          paidUnknownRecoveryRequests.map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", "/v1/checkout/sessions/cs_test_paidunknown"],
          ["GET", "/v1/payment_intents/pi_paidunknown"],
        ]);
        expect(
          paidUnknownRecoveryRequests.some(({ method }) => method === "POST"),
        ).toBe(false);
        expect(captureCounts.get("pi_paidunknown")).toBe(1);
        expect(transportBoundaryCounts.get("pi_paidunknown")).toBe(7);
        const paidUnknownPayment = await observer.unsafe(
          "select state, paid_minor::text as paid_minor from billing_purchase_payments where operation_id=$1",
          [paidUnknownOperationId],
        );
        expect(paidUnknownPayment[0]).toMatchObject({
          state: "paid",
          paid_minor: "1200",
        });
        const paidUnknownConfirmedEffect = await observer.unsafe(
          "select state, supplier_evidence_revision, supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [paidUnknownOperationId, paidUnknownRequestId],
        );
        expect(paidUnknownConfirmedEffect[0]).toMatchObject({
          state: "confirmed",
          supplier_evidence_revision: 1,
          supplier_evidence_hash: paidUnknownEffect[0]?.supplier_evidence_hash,
        });
        const paidUnknownOutbox = await observer.unsafe(
          "select state from billing_provider_outbox where effect_key=$1",
          [paidUnknownEffectKey],
        );
        expect(paidUnknownOutbox[0]?.state).toBe("completed");
      } finally {
        globalThis.fetch = previousFetch;
        await closeDbModule();
        vi.resetModules();
        for (const [key, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 60_000);
  },
);
