import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_DATABASE = "slowlane_test_capture_20261026";
const connectionString = process.env.TEST_DATABASE_URL_UNPOOLED;
const appOrigin = "https://billing-capture.test";

describe.skipIf(!connectionString)(
  "Billing admitted capture reconciliation on isolated PostgreSQL",
  () => {
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    const schema = `capture_reconcile_${randomUUID().replaceAll("-", "")}`;
    const appName = `capture-reconcile-${schema.slice(-16)}`;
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
          "Capture reconciliation requires TEST_DATABASE_URL_UNPOOLED.",
        );
      const url = new URL(connectionString);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !["127.0.0.1", "localhost"].includes(url.hostname) ||
        url.port !== "55432" ||
        url.pathname !== `/${TEST_DATABASE}` ||
        /neon\.tech$/i.test(url.hostname) ||
        /production|prod/i.test(url.pathname)
      )
        throw new Error(
          `Capture reconciliation requires loopback port 55432 and database ${TEST_DATABASE}.`,
        );
      admin = postgres(connectionString, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: { application_name: appName },
        onnotice: () => {},
      });
      const [server] = await admin.unsafe(
        "select current_setting('server_version_num')::int as version_num",
      );
      if (Number(server?.version_num) < 180_000)
        throw new Error(
          "Capture reconciliation requires PostgreSQL 18 or later.",
        );
      await admin.unsafe(`create schema "${schema}"`);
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
      await closeDbModule();
      await Promise.all(
        [observer, db].map(async (client) => {
          if (client) await client.end({ timeout: 5 });
        }),
      );
      if (admin) {
        await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        await admin.end({ timeout: 5 });
      }
    }, 30_000);

    it("recovers only full captured truth after owner removal with lease-fenced atomic completion", async () => {
      if (!connectionString)
        throw new Error("Native capture connection is unavailable.");
      const previousEnv = { ...process.env };
      const previousFetch = globalThis.fetch;
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const orderId = randomUUID();
      const operationId = randomUUID();
      const supplierOperationId = randomUUID();
      const evidenceId = randomUUID();
      const requestId = randomUUID();
      const token = "capture-reconcile-fixture-token-012345678901234567";
      const expires = new Date(Date.now() + 10 * 60_000);
      let remotePaid = false;
      let remoteRefunded = 0;
      let loseNextCaptureRead = false;
      let capturePosts = 0;
      let transportCalls = 0;
      let transportMode: "normal" | "disable" | "steal" = "normal";
      let effectKey = "";
      const requestLog: Array<{ method: string; path: string }> = [];

      Object.assign(process.env, {
        DATABASE_URL: appUrl(),
        DATABASE_URL_UNPOOLED: connectionString,
        TEST_DATABASE_URL_UNPOOLED: connectionString,
        APP_ORIGIN: appOrigin,
        STRIPE_SECRET_KEY: "sk_test_capture-reconcile-fixture-0123456789",
        STRIPE_WEBHOOK_SECRET: "whsec_capture-reconcile-fixture-0123456789",
        STRIPE_RETURN_BASE_URL: appOrigin,
        STRIPE_PRICE_IDS: "{}",
        INTERNAL_JOB_TOKEN: token,
        INTERNAL_JOB_SCOPES: "billing.jobs.run,provisioning.jobs.run",
      });
      const mockFetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          const method = init?.method ?? "GET";
          requestLog.push({ method, path: url.pathname });
          if (url.origin !== "https://api.stripe.com")
            throw new Error(`Unexpected external request: ${url.origin}`);
          if (
            ![
              [
                "GET",
                `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`,
              ],
              ["GET", "/v1/payment_intents/pi_terminalcapture"],
              ["POST", "/v1/payment_intents/pi_terminalcapture/capture"],
            ].some(
              ([expectedMethod, expectedPath]) =>
                expectedMethod === method && expectedPath === url.pathname,
            )
          )
            throw new Error(
              `Unexpected Stripe request: ${method} ${url.pathname}`,
            );

          if (method === "POST") {
            capturePosts += 1;
            remotePaid = true;
            loseNextCaptureRead = true;
            throw new TypeError("synthetic Stripe capture response loss");
          }

          // Independent NOWAIT probes run inside the external HTTP transport boundary.
          await observer.unsafe(
            "select operation_id from billing_purchase_payments where operation_id=$1 for update nowait",
            [operationId],
          );
          await observer.unsafe(
            "select id from provisioning_events where id=$1 for update nowait",
            [evidenceId],
          );
          transportCalls += 1;
          if (
            transportMode === "disable" &&
            url.pathname.includes("payment_intents")
          )
            process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
          if (
            transportMode === "steal" &&
            url.pathname.includes("payment_intents")
          )
            await observer.unsafe(
              "update billing_provider_outbox set lease_token=$1,lease_until=now()+interval '1 minute' where effect_key=$2",
              ["80000000-0000-4000-8000-000000000008", effectKey],
            );
          if (url.pathname.includes("checkout/sessions/"))
            return Response.json({
              id: url.pathname.split("/").at(-1),
              status: "complete",
              payment_status: remotePaid ? "paid" : "unpaid",
              amount_total: 1200,
              currency: "usd",
              payment_intent: "pi_terminalcapture",
            });
          if (loseNextCaptureRead) {
            loseNextCaptureRead = false;
            throw new TypeError(
              "synthetic PaymentIntent retrieval response loss",
            );
          }
          return Response.json({
            id: "pi_terminalcapture",
            status: remotePaid ? "succeeded" : "requires_capture",
            amount: 1200,
            amount_capturable: remotePaid ? 0 : 1200,
            amount_received: remotePaid ? 1200 : 0,
            currency: "usd",
            latest_charge: {
              id: "ch_terminalcapture",
              amount: 1200,
              amount_refunded: remoteRefunded,
              currency: "usd",
              captured: remotePaid,
              paid: remotePaid,
              refunds: {
                data:
                  remoteRefunded > 0
                    ? [{ id: "re_terminalcapture", amount: remoteRefunded }]
                    : [],
              },
              payment_method_details: {
                card: { capture_before: Math.floor(expires.getTime() / 1000) },
              },
            },
          });
        },
      );
      globalThis.fetch = mockFetch as typeof fetch;
      await closeDbModule();
      vi.resetModules();
      try {
        const appDb = await import("@/lib/db");
        const { sql } = await import("drizzle-orm");
        const { identityMemberships, identityWorkspaces } = await import(
          "@/lib/db/schema"
        );
        const { users } = await import("@/modules/users/infrastructure/schema");
        const {
          provisioningEvents,
          provisioningOffers,
          provisioningOperations,
          provisioningOrders,
          provisioningUnits,
        } = await import("@/modules/provisioning/infrastructure/schema");
        const { serviceCapabilityForCli, withServiceWorkspaceMutation } =
          await import("@/lib/jobs/service");
        const { issuePurchaseServiceContext } = await import(
          "./purchase-service-context"
        );
        const {
          createDefaultBillingEffects,
          createDefaultPurchasePaymentActions,
        } = await import("./effect-runtime");

        await appDb.getDb().transaction(async (tx) => {
          await tx.insert(users).values({
            id: actorId,
            email: "capture-reconcile@example.invalid",
          });
          await tx.insert(identityWorkspaces).values({
            id: workspaceId,
            name: "Capture reconciliation",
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
            billingAuthorizationRef: `cs_test_${operationId.slice(0, 8)}`,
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
              kind: "handoff",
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
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,
               authorized_minor,authorization_expires_at,provider_payment_id,checkout_session_id,
               evidence_version,checkout_intent_key)
            values(${operationId},${workspaceId},${actorId},${orderId},1200,'USD','authorized',
              1200,${expires.toISOString()},${`cs_test_${operationId.slice(0, 8)}`},
              ${`cs_test_${operationId.slice(0, 8)}`},4,${`purchase:${operationId}`})
          `);
        });

        const direct = createDefaultPurchasePaymentActions(
          appDb.getDb() as never,
        );
        const issuedContext = () =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            { workspaceId, initiatorUserId: actorId },
            "owner",
            async (_tx, identity) =>
              issuePurchaseServiceContext({ operationId, identity }),
          );
        await expect(
          direct.captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId,
            supplierEvidenceId: evidenceId,
          }),
        ).rejects.toThrow();
        expect(capturePosts).toBe(1);
        const [unknownEffect] = await observer.unsafe(
          "select state,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
          [operationId, requestId],
        );
        expect(unknownEffect).toMatchObject({
          state: "unknown",
          supplier_evidence_id: evidenceId,
          supplier_evidence_revision: 1,
        });
        expect(unknownEffect?.supplier_evidence_hash).toMatch(/^[0-9a-f]{64}$/);
        effectKey = `purchase:${operationId}:capture:${requestId}`;
        const [outbox] = await observer.unsafe(
          "select id,state from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(outbox?.state).toBe("retry");
        const runner = createDefaultBillingEffects(appDb.getDb() as never);
        if (!runner) throw new Error("Default Billing runner was unavailable.");
        const originalProofHash = unknownEffect?.supplier_evidence_hash;
        if (typeof originalProofHash !== "string")
          throw new Error("Original capture proof hash was not persisted.");
        await observer.unsafe(
          "update billing_purchase_effects set supplier_evidence_hash=null where operation_id=$1 and request_id=$2",
          [operationId, requestId],
        );
        const noProofRequestCount = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        expect(requestLog).toHaveLength(noProofRequestCount);
        expect(capturePosts).toBe(1);
        await observer.unsafe(
          "update billing_purchase_effects set supplier_evidence_hash=$1 where operation_id=$2 and request_id=$3",
          [originalProofHash, operationId, requestId],
        );
        await observer.unsafe(
          "update billing_provider_outbox set state='retry',lease_token=null,lease_until=null,available_at=now() where effect_key=$1",
          [effectKey],
        );

        // Lookup eligibility is anchored to the original proof, not current owner/order state.
        await observer.unsafe(
          "delete from identity_memberships where workspace_id=$1 and user_id=$2",
          [workspaceId, actorId],
        );
        await observer.unsafe(
          "update provisioning_orders set version=2,recovery='confirmation_pending',billing_authorization_expires_at=now()-interval '1 minute' where id=$1",
          [orderId],
        );

        const unlockRetry = async () =>
          observer.unsafe(
            "update billing_provider_outbox set state='retry',lease_token=null,lease_until=null,available_at=now() where effect_key=$1",
            [effectKey],
          );
        const originalRows = async () => ({
          payment: await observer.unsafe(
            "select state,paid_minor::text as paid_minor,refunded_minor::text as refunded_minor,evidence_version from billing_purchase_payments where operation_id=$1",
            [operationId],
          ),
          effect: await observer.unsafe(
            "select state,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [operationId, requestId],
          ),
        });
        const before = await originalRows();

        transportMode = "disable";
        await unlockRetry();
        const disableOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        expect(
          requestLog
            .slice(disableOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        expect(await originalRows()).toEqual(before);
        expect(capturePosts).toBe(1);
        process.env.INTERNAL_JOB_SCOPES =
          "billing.jobs.run,provisioning.jobs.run";

        transportMode = "steal";
        await unlockRetry();
        const stealOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 0,
        });
        expect(
          requestLog
            .slice(stealOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        expect(await originalRows()).toEqual(before);
        await unlockRetry();

        await observer.unsafe(`
          create function fail_capture_reconciliation() returns trigger language plpgsql as $$
          begin raise exception 'test-owned terminal commit failure'; end $$`);
        await observer.unsafe(`
          create trigger fail_capture_reconciliation before update of state on billing_purchase_payments
          for each row execute function fail_capture_reconciliation()`);
        transportMode = "normal";
        const rollbackOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        expect(
          requestLog
            .slice(rollbackOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        expect(await originalRows()).toEqual(before);
        expect(capturePosts).toBe(1);
        await observer.unsafe(
          "drop trigger fail_capture_reconciliation on billing_purchase_payments",
        );
        await observer.unsafe("drop function fail_capture_reconciliation()");

        await unlockRetry();
        const successOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        expect(
          requestLog
            .slice(successOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        expect(
          requestLog
            .slice(successOffset)
            .some(({ method }) => method === "POST"),
        ).toBe(false);
        expect(capturePosts).toBe(1);
        const completedRows = await originalRows();
        expect(completedRows.payment[0]).toMatchObject({
          state: "paid",
          paid_minor: "1200",
          refunded_minor: "0",
          evidence_version: 5,
        });
        expect(completedRows.effect[0]).toMatchObject({
          state: "confirmed",
          supplier_evidence_id: evidenceId,
          supplier_evidence_revision: 1,
          supplier_evidence_hash: unknownEffect?.supplier_evidence_hash,
        });
        const [completedOutbox] = await observer.unsafe(
          "select state,lease_token,lease_until from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(completedOutbox).toMatchObject({
          state: "completed",
          lease_token: null,
          lease_until: null,
        });
        expect(transportCalls).toBeGreaterThanOrEqual(8);

        remoteRefunded = 500;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const partialRefund = await originalRows();
        expect(partialRefund.payment[0]).toMatchObject({
          state: "partially_refunded",
          paid_minor: "1200",
          refunded_minor: "500",
          evidence_version: 6,
        });

        remoteRefunded = 1200;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const fullyRefunded = await originalRows();
        expect(fullyRefunded.payment[0]).toMatchObject({
          state: "refunded",
          paid_minor: "1200",
          refunded_minor: "1200",
          evidence_version: 7,
        });

        // A stale provider view can complete duplicate work without reducing or rewriting newer evidence.
        remoteRefunded = 0;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        expect(await originalRows()).toEqual(fullyRefunded);
        expect(capturePosts).toBe(1);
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
