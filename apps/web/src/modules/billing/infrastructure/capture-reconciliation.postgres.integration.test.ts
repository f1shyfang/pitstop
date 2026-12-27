import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  captureAllocation,
  openResearchFixture,
  type ResearchFixture,
} from "@/test/capture-native.test-fixture";

const canonical = captureAllocation();
const TEST_DATABASE = "slowlane_test_capture_terminal_20261026";
const connectionString =
  canonical ?? process.env.BILLING_CAPTURE_TERMINAL_TEST_DATABASE_URL;
const appOrigin = "https://billing-capture.test";

describe.skipIf(!connectionString)(
  "Billing admitted capture reconciliation on isolated PostgreSQL",
  () => {
    let schemaCreated = false;
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    let holder: ReturnType<typeof postgres>;
    let fixture: ResearchFixture | undefined;
    let schema = `capture_reconcile_${randomUUID().replaceAll("-", "")}`;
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
      if (canonical) {
        fixture = await openResearchFixture(canonical);
        schema = fixture.namespace;
      } else {
        const url = new URL(connectionString);
        if (
          !["postgres:", "postgresql:"].includes(url.protocol) ||
          url.hostname !== "127.0.0.1" ||
          url.port !== "55432" ||
          url.pathname !== `/${TEST_DATABASE}` ||
          decodeURIComponent(url.username) !== "slowlane_test" ||
          url.search !== "" ||
          url.hash !== ""
        )
          throw new Error(
            `Capture reconciliation requires loopback port 55432 and database ${TEST_DATABASE}.`,
          );
        const expectedDatabaseOid =
          process.env.BILLING_CAPTURE_TERMINAL_EXPECTED_DATABASE_OID;
        if (!expectedDatabaseOid || !/^[1-9][0-9]*$/.test(expectedDatabaseOid))
          throw new Error(
            "Capture reconciliation requires BILLING_CAPTURE_TERMINAL_EXPECTED_DATABASE_OID.",
          );
        const expectedDatabaseOidNumber = Number(expectedDatabaseOid);
        if (!Number.isSafeInteger(expectedDatabaseOidNumber))
          throw new Error(
            "Capture reconciliation requires a safe positive database OID.",
          );
        admin = postgres(connectionString, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: { application_name: appName },
          onnotice: () => {},
        });
        const [server] = await admin.unsafe(
          `select current_database() as database_name,
          d.oid::text as database_oid,
          current_user as current_user,
          pg_get_userbyid(d.datdba) as database_owner,
          current_setting('server_version_num')::int as version_num
        from pg_database d where d.datname=current_database()`,
        );
        if (
          server?.database_name !== TEST_DATABASE ||
          Number(server.database_oid) !== expectedDatabaseOidNumber ||
          server.current_user !== "slowlane_test" ||
          server.database_owner !== "slowlane_test" ||
          Number(server.version_num) !== 180_006
        )
          throw new Error(
            "Capture reconciliation requires the pinned isolated database OID, owner, role, and PostgreSQL 18.6.",
          );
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

    it("recovers only full captured truth after owner removal with lease-fenced atomic completion", async () => {
      if (!connectionString)
        throw new Error("Native capture connection is unavailable.");
      const previousFetch = globalThis.fetch;
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const replacementOwnerId = randomUUID();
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
      let transportMode:
        | "normal"
        | "disable"
        | "steal"
        | "expire"
        | "cas"
        | "effect_amount"
        | "commit_expire"
        | "pause_lookup" = "normal";
      let pauseLookupEntered: (() => void) | null = null;
      let pauseLookupGate: Promise<void> | null = null;
      let effectKey = "";
      const requestLog: Array<{ method: string; path: string }> = [];

      const overrides = {
        DATABASE_URL: appUrl(),
        DATABASE_URL_UNPOOLED: appUrl(),
        TEST_DATABASE_URL_UNPOOLED: appUrl(),
        APP_ORIGIN: appOrigin,
        STRIPE_SECRET_KEY: "sk_test_captureReconcileFixture0123456789",
        STRIPE_WEBHOOK_SECRET: "whsec_captureReconcileFixture0123456789",
        STRIPE_RETURN_BASE_URL: appOrigin,
        STRIPE_PRICE_IDS: "{}",
        INTERNAL_JOB_TOKEN: token,
        INTERNAL_JOB_SCOPES: "billing.jobs.run,provisioning.jobs.run",
      };
      const previousEnv = Object.fromEntries(
        Object.keys(overrides).map((key) => [key, process.env[key]]),
      );
      Object.assign(process.env, overrides);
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
          if (
            transportMode === "expire" &&
            url.pathname.includes("payment_intents")
          )
            await observer.unsafe(
              "update billing_provider_outbox set lease_until=clock_timestamp()-interval '1 second' where effect_key=$1",
              [effectKey],
            );
          if (
            transportMode === "cas" &&
            url.pathname.includes("payment_intents")
          )
            await observer.unsafe(
              "update billing_purchase_payments set evidence_version=evidence_version+1 where operation_id=$1",
              [operationId],
            );
          if (
            transportMode === "effect_amount" &&
            url.pathname.includes("payment_intents")
          )
            await observer.unsafe(
              "update billing_purchase_effects set amount_minor=1199 where operation_id=$1 and request_id=$2",
              [operationId, requestId],
            );
          if (
            transportMode === "commit_expire" &&
            url.pathname.includes("payment_intents")
          )
            await observer.unsafe(
              "update billing_provider_outbox set lease_until=clock_timestamp()+interval '3 seconds' where effect_key=$1",
              [effectKey],
            );
          if (
            transportMode === "pause_lookup" &&
            url.pathname.includes("payment_intents")
          ) {
            pauseLookupEntered?.();
            await pauseLookupGate;
          }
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
        const { leaveWorkspaceWithDb, transferOwnershipWithDb } = await import(
          "@/modules/identity/application/workspaces"
        );
        const { userId } = await import("@/modules/identity/domain/ids");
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
        let directCaptureError: unknown;
        try {
          await direct.captureVerifiedPurchase(await issuedContext(), {
            operationId,
            expectedVersion: 4,
            requestId,
            supplierEvidenceId: evidenceId,
          });
        } catch (error) {
          directCaptureError = error;
        }
        expect(directCaptureError).toBeInstanceOf(Error);
        expect(
          capturePosts,
          `Direct capture failed before Stripe capture: ${String(directCaptureError)}`,
        ).toBe(1);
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

        await observer.unsafe(
          "update billing_purchase_payments set authorization_expires_at=clock_timestamp()-interval '1 minute' where operation_id=$1",
          [operationId],
        );
        await observer.unsafe(
          "update provisioning_orders set version=2,recovery_state='confirmation_pending',billing_authorization_expires_at=clock_timestamp()-interval '1 minute' where id=$1",
          [orderId],
        );
        await appDb.getDb().transaction(async (tx) => {
          await tx.insert(users).values({
            id: replacementOwnerId,
            email: "capture-reconcile-new-owner@example.invalid",
          });
          await tx.insert(identityMemberships).values({
            workspaceId,
            userId: replacementOwnerId,
          });
        });
        const originalActor = {
          userId: userId(actorId),
          clerkUserId: "user_capture_reconcile_original",
          sessionId: "session_capture_reconcile_original",
        } as never;
        const transfer = await transferOwnershipWithDb(
          appDb.getDb() as never,
          originalActor,
          workspaceId,
          replacementOwnerId,
          1,
        );
        expect(transfer.ownerUserId).toBe(replacementOwnerId);
        const left = await leaveWorkspaceWithDb(
          appDb.getDb() as never,
          originalActor,
          workspaceId,
        );
        expect(left.left).toBe(true);

        const unlockRetry = async () =>
          observer.unsafe(
            "update billing_provider_outbox set state='retry',lease_token=null,lease_until=null,available_at=now() where effect_key=$1",
            [effectKey],
          );
        const originalRows = async () => ({
          payment: await observer.unsafe(
            "select workspace_id,initiator_user_id,order_id,amount_minor::text as amount_minor,currency,provider,provider_payment_id,checkout_session_id,state,paid_minor::text as paid_minor,refunded_minor::text as refunded_minor,pending_refund_minor::text as pending_refund_minor,evidence_version from billing_purchase_payments where operation_id=$1",
            [operationId],
          ),
          effect: await observer.unsafe(
            "select amount_minor::text as amount_minor,initiator_user_id,expected_version,state,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash from billing_purchase_effects where operation_id=$1 and request_id=$2",
            [operationId, requestId],
          ),
          outbox: await observer.unsafe(
            "select state,lease_token,payload::text as payload from billing_provider_outbox where effect_key=$1",
            [effectKey],
          ),
        });
        let before = await originalRows();

        const assertBindingHeldWithoutStripe = async (
          mutate: () => Promise<unknown>,
          restore: () => Promise<unknown>,
        ) => {
          await unlockRetry();
          await mutate();
          const requestOffset = requestLog.length;
          expect(await runner.runOnce()).toEqual({
            claimed: 1,
            completed: 0,
            retried: 1,
          });
          expect(requestLog).toHaveLength(requestOffset);
          expect(capturePosts).toBe(1);
          await restore();
          expect(await originalRows()).toEqual(before);
          const [held] = await observer.unsafe(
            "select state,lease_token,lease_until from billing_provider_outbox where effect_key=$1",
            [effectKey],
          );
          expect(held).toMatchObject({
            state: "retry",
            lease_token: null,
            lease_until: null,
          });
        };
        const [originalOutbox] = await observer.unsafe(
          "select payload::text as payload from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        await assertBindingHeldWithoutStripe(
          () =>
            observer.unsafe(
              `update billing_provider_outbox set payload=payload || $1::jsonb where effect_key=$2`,
              [
                JSON.stringify({
                  amountMinor: "1199",
                  workspaceId: randomUUID(),
                  orderId: randomUUID(),
                  initiatorUserId: replacementOwnerId,
                  provider: "other",
                  providerPaymentId: "cs_test_other",
                  currency: "EUR",
                }),
                effectKey,
              ],
            ),
          () =>
            observer.unsafe(
              "update billing_provider_outbox set payload=$1::jsonb where effect_key=$2",
              [JSON.parse(String(originalOutbox?.payload)), effectKey],
            ),
        );
        await assertBindingHeldWithoutStripe(
          () =>
            observer.unsafe(
              "update billing_purchase_payments set provider_payment_id='cs_test_foreign' where operation_id=$1",
              [operationId],
            ),
          () =>
            observer.unsafe(
              "update billing_purchase_payments set provider_payment_id=$1 where operation_id=$2",
              [`cs_test_${operationId.slice(0, 8)}`, operationId],
            ),
        );
        await assertBindingHeldWithoutStripe(
          () =>
            observer.unsafe(
              "update billing_purchase_payments set initiator_user_id=$1 where operation_id=$2",
              [replacementOwnerId, operationId],
            ),
          () =>
            observer.unsafe(
              "update billing_purchase_payments set initiator_user_id=$1 where operation_id=$2",
              [actorId, operationId],
            ),
        );
        await assertBindingHeldWithoutStripe(
          () =>
            observer.unsafe(
              "update billing_purchase_payments set amount_minor=1199 where operation_id=$1",
              [operationId],
            ),
          () =>
            observer.unsafe(
              "update billing_purchase_payments set amount_minor=1200 where operation_id=$1",
              [operationId],
            ),
        );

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
        const stolenRows = await originalRows();
        expect(stolenRows.payment).toEqual(before.payment);
        expect(stolenRows.effect).toEqual(before.effect);
        const [stolenOutbox] = await observer.unsafe(
          "select state,lease_token,lease_until > clock_timestamp() as lease_live,payload::text as payload from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(stolenOutbox).toMatchObject({
          state: "processing",
          lease_token: "80000000-0000-4000-8000-000000000008",
          lease_live: true,
          payload: originalOutbox?.payload,
        });
        await unlockRetry();

        transportMode = "expire";
        const expiredOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 0,
        });
        expect(
          requestLog
            .slice(expiredOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        const expiredRows = await originalRows();
        expect(expiredRows.payment).toEqual(before.payment);
        expect(expiredRows.effect).toEqual(before.effect);
        const [expiredLookupOutbox] = await observer.unsafe(
          "select state,lease_token,lease_until <= clock_timestamp() as lease_expired,payload::text as payload from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(expiredLookupOutbox).toMatchObject({
          state: "processing",
          lease_expired: true,
          payload: originalOutbox?.payload,
        });
        expect(expiredLookupOutbox?.lease_token).toBeTruthy();
        await unlockRetry();

        transportMode = "cas";
        const casOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        expect(
          requestLog.slice(casOffset).map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        const casRows = await originalRows();
        expect(casRows.payment[0]).toMatchObject({
          state: "authorized",
          paid_minor: "0",
          evidence_version: 5,
        });
        expect(casRows.effect).toEqual(before.effect);
        before = casRows;
        await unlockRetry();

        transportMode = "effect_amount";
        const effectAmountOffset = requestLog.length;
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        expect(
          requestLog
            .slice(effectAmountOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        const amountTampered = await originalRows();
        expect(amountTampered.payment).toEqual(before.payment);
        expect(amountTampered.effect[0]).toMatchObject({
          amount_minor: "1199",
          state: "unknown",
          supplier_evidence_id: evidenceId,
          supplier_evidence_revision: 1,
          supplier_evidence_hash: originalProofHash,
        });
        expect(amountTampered.outbox[0]?.state).toBe("retry");
        await observer.unsafe(
          "update billing_purchase_effects set amount_minor=1200 where operation_id=$1 and request_id=$2",
          [operationId, requestId],
        );
        expect(await originalRows()).toEqual(before);
        await unlockRetry();

        const advisoryKey = 913_570_021;
        await holder.unsafe("select pg_advisory_lock($1)", [advisoryKey]);
        await observer.unsafe(`
          create function wait_capture_commit_fence() returns trigger language plpgsql as $$
          begin perform pg_advisory_xact_lock(${advisoryKey}); return new; end $$`);
        await observer.unsafe(`
          create trigger wait_capture_commit_fence before update of state on billing_purchase_payments
          for each row execute function wait_capture_commit_fence()`);
        transportMode = "commit_expire";
        const expiringCommitOffset = requestLog.length;
        const expiringCommit = runner.runOnce();
        try {
          let commitWaiting = false;
          const commitWaitDeadline = Date.now() + 4_000;
          while (Date.now() < commitWaitDeadline) {
            const activity = await observer.unsafe(
              "select count(*)::int as count from pg_stat_activity where application_name=$1 and wait_event_type='Lock'",
              [appName],
            );
            if (activity[0]?.count > 0) {
              commitWaiting = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(commitWaiting).toBe(true);
          const leaseExpiredDeadline = Date.now() + 5_000;
          let leaseExpired = false;
          while (Date.now() < leaseExpiredDeadline) {
            const [lease] = await observer.unsafe(
              "select lease_until <= clock_timestamp() as expired from billing_provider_outbox where effect_key=$1",
              [effectKey],
            );
            if (lease?.expired === true) {
              leaseExpired = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(leaseExpired).toBe(true);
        } finally {
          await holder.unsafe("select pg_advisory_unlock($1)", [advisoryKey]);
        }
        expect(await expiringCommit).toEqual({
          claimed: 1,
          completed: 0,
          retried: 0,
        });
        await observer.unsafe(
          "drop trigger wait_capture_commit_fence on billing_purchase_payments",
        );
        await observer.unsafe("drop function wait_capture_commit_fence()");
        expect(
          requestLog
            .slice(expiringCommitOffset)
            .map(({ method, path }) => [method, path]),
        ).toEqual([
          ["GET", `/v1/checkout/sessions/cs_test_${operationId.slice(0, 8)}`],
          ["GET", "/v1/payment_intents/pi_terminalcapture"],
        ]);
        const expiredCommitRows = await originalRows();
        expect(expiredCommitRows.payment).toEqual(before.payment);
        expect(expiredCommitRows.effect).toEqual(before.effect);
        const [expiredOutbox] = await observer.unsafe(
          "select state,lease_token,lease_until <= clock_timestamp() as lease_expired,payload::text as payload from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(expiredOutbox).toMatchObject({
          state: "processing",
          lease_expired: true,
          payload: originalOutbox?.payload,
        });
        expect(expiredOutbox?.lease_token).toBeTruthy();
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
        await observer.unsafe(
          "update billing_provider_outbox set attempts=999 where effect_key=$1",
          [effectKey],
        );
        let signalLookup!: () => void;
        let releaseLookup!: () => void;
        const lookupStarted = new Promise<void>((resolve) => {
          signalLookup = resolve;
        });
        const lookupGate = new Promise<void>((resolve) => {
          releaseLookup = resolve;
        });
        pauseLookupEntered = signalLookup;
        pauseLookupGate = lookupGate;
        transportMode = "pause_lookup";
        const successOffset = requestLog.length;
        const firstWorker = runner.runOnce();
        await lookupStarted;
        const competingRunner = createDefaultBillingEffects(
          appDb.getDb() as never,
        );
        if (!competingRunner) {
          releaseLookup();
          throw new Error("Competing default runner was unavailable.");
        }
        let competingResult: Awaited<ReturnType<typeof runner.runOnce>>;
        try {
          competingResult = await competingRunner.runOnce();
        } finally {
          releaseLookup();
        }
        expect(competingResult).toEqual({
          claimed: 0,
          completed: 0,
          retried: 0,
        });
        expect(await firstWorker).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        pauseLookupEntered = null;
        pauseLookupGate = null;
        transportMode = "normal";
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
          pending_refund_minor: "0",
          evidence_version: 6,
        });
        expect(completedRows.effect[0]).toMatchObject({
          state: "confirmed",
          supplier_evidence_id: evidenceId,
          supplier_evidence_revision: 1,
          supplier_evidence_hash: unknownEffect?.supplier_evidence_hash,
        });
        const [completedOutbox] = await observer.unsafe(
          "select state,lease_token,lease_until,attempts from billing_provider_outbox where effect_key=$1",
          [effectKey],
        );
        expect(completedOutbox).toMatchObject({
          state: "completed",
          lease_token: null,
          lease_until: null,
          attempts: 1000,
        });
        expect(transportCalls).toBeGreaterThanOrEqual(8);

        await observer.unsafe(
          "update billing_purchase_payments set pending_refund_minor=700 where operation_id=$1",
          [operationId],
        );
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
          pending_refund_minor: "700",
          evidence_version: 7,
        });

        remoteRefunded = 600;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        const pendingConflict = await originalRows();
        expect(pendingConflict.payment[0]).toMatchObject({
          state: "partially_refunded",
          paid_minor: "1200",
          refunded_minor: "500",
          pending_refund_minor: "700",
          evidence_version: 7,
        });
        expect(pendingConflict.effect).toEqual(partialRefund.effect);

        await observer.unsafe(
          "update billing_purchase_payments set pending_refund_minor=600 where operation_id=$1",
          [operationId],
        );
        remoteRefunded = 600;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const increasedRefund = await originalRows();
        expect(increasedRefund.payment[0]).toMatchObject({
          state: "partially_refunded",
          paid_minor: "1200",
          refunded_minor: "600",
          pending_refund_minor: "600",
          evidence_version: 8,
        });

        remoteRefunded = 1200;
        await unlockRetry();
        expect(await runner.runOnce()).toEqual({
          claimed: 1,
          completed: 0,
          retried: 1,
        });
        const fullRefundConflict = await originalRows();
        expect(fullRefundConflict.payment[0]).toMatchObject({
          state: "partially_refunded",
          paid_minor: "1200",
          refunded_minor: "600",
          pending_refund_minor: "600",
          evidence_version: 8,
        });
        expect(fullRefundConflict.effect).toEqual(increasedRefund.effect);
        await observer.unsafe(
          "update billing_purchase_payments set pending_refund_minor=0 where operation_id=$1",
          [operationId],
        );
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
          pending_refund_minor: "0",
          evidence_version: 9,
        });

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
