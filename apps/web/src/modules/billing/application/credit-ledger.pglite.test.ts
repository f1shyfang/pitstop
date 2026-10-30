import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  workspaceId as brandWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";
import { createPostgresPurchasePaymentRepository } from "../infrastructure/postgres-purchase-repository";
import { issuePurchaseServiceContext } from "../infrastructure/purchase-service-context";
import type { BillingDatabase } from "./credit-ledger";
import { createCreditLedger } from "./credit-ledger";
import { createResourceOccupancy } from "./occupancy";
import { createBillingOutboxRunner } from "./outbox-runner";
import { createPurchasePaymentActions } from "./purchase-payments";
import { createSubscriptionGrantService } from "./subscriptions";

const accountId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "10000000-0000-4000-8000-000000000002";
const linkId = "10000000-0000-4000-8000-000000000004";
const actorId = "user_test_1";
const lotId = "10000000-0000-4000-8000-000000000003";
const sufficientQuoteId = "10000000-0000-4000-8000-000000000010";
const insufficientQuoteId = "10000000-0000-4000-8000-000000000011";
const quoteExpiresAt = new Date("2099-04-05T06:07:08.123Z");
const context = {
  actorId,
  workspaceId,
  role: "owner" as const,
  membershipVersion: "1",
  ownershipVersion: "1",
};
const canonical = '{"action":"creative.static","asset":"a"}';
const canonicalHash = createHash("sha256").update(canonical).digest("hex");
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows: T[] }).rows ?? []);
}

describe("billing PostgreSQL SQL contracts in PGlite", () => {
  const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
  const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  const ledger = createCreditLedger(db, {
    lockAuthorizedBillingScope: async () => ({
      accountId,
      linkId,
      linkVersion: "1",
    }),
    authorizeOperation: async () => {},
    assertEntitled: async () => {},
    authorizeSettlement: async (_tx, input) => {
      if (input.authority !== "test_verified_provider" || !input.evidenceId)
        throw new Error("unverified test evidence");
      return { accountId, workspaceId };
    },
  });

  beforeAll(async () => {
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await client.exec(await readFile("drizzle/0011_provisioning.sql", "utf8"));
    await rawDb.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
    );
    await rawDb.execute(
      sql`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('catalog-test','{}','hash','reviewer',now(),now())`,
    );
    await rawDb.execute(
      sql`insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state) values(${linkId},${accountId},${workspaceId},'1','active')`,
    );
    await rawDb.execute(
      sql`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked) values(${lotId},${accountId},'subscription','invoice-1','2026-10',10,10,0,0,0,0)`,
    );
    await rawDb.execute(sql`
      insert into provisioning_offers(
        id,supplier_id,external_offer_id,platform,version,attributes,price_minor,currency,
        available_count,verified_at,valid_until,source_evidence_ref,availability_mode
      ) values(
        '20000000-0000-4000-8000-000000000010','test-supplier','test-offer','tiktok',1,'{}',100,'USD',
        1,now(),now()+interval '1 day','persisted-test-offer','indicative'
      )
    `);
    await rawDb.execute(
      sql`insert into billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at) values(${sufficientQuoteId},${accountId},${workspaceId},${linkId},${actorId},'creative.static',${canonicalHash},'catalog-test',8,${quoteExpiresAt})`,
    );
    await rawDb.execute(
      sql`insert into billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at) values(${insufficientQuoteId},${accountId},${workspaceId},${linkId},${actorId},'creative.static',${canonicalHash},'catalog-test',3,${quoteExpiresAt})`,
    );
  });
  afterAll(async () => {
    await client.close();
    if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
    if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
  });

  it("reserves atomically, scopes allocations to workspace/account, and captures once", async () => {
    const quote = resultRows<{ id: string; expires_at: Date | string }>(
      await rawDb.execute(
        sql`select id,expires_at from billing_quotes where id=${sufficientQuoteId}`,
      ),
    );
    const quoteId = quote[0].id;
    expect(new Date(quote[0].expires_at).getTime()).toBeGreaterThan(Date.now());
    const first = await ledger.reserve(context, {
      action: "creative.static",
      idempotencyKey: "key-reserve-000001",
      canonicalPayload: canonical,
      quoteId,
      cost: BigInt("8"),
    });
    expect(first.state).toBe("reserved");
    expect(
      (
        await ledger.reserve(context, {
          action: "creative.static",
          idempotencyKey: "key-reserve-000001",
          canonicalPayload: canonical,
          quoteId,
          cost: BigInt("8"),
        })
      ).replay,
    ).toBe(true);
    await expect(
      ledger.reserve(context, {
        action: "creative.static",
        idempotencyKey: "key-reserve-000002",
        canonicalPayload: canonical,
        quoteId: insufficientQuoteId,
        cost: BigInt("3"),
      }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
    const lot = resultRows<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      await rawDb.execute(
        sql`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`,
      ),
    );
    expect(lot[0]).toEqual({ available: "2", reserved: "8", captured: "0" });
    expect(
      (
        await ledger.capture(first.operationId, {
          evidenceId: "delivery-1",
          authority: "test_verified_provider",
        })
      ).state,
    ).toBe("captured");
    expect(
      (
        await ledger.capture(first.operationId, {
          evidenceId: "delivery-1",
          authority: "test_verified_provider",
        })
      ).replay,
    ).toBe(true);
    const after = resultRows<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      await rawDb.execute(
        sql`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`,
      ),
    );
    expect(after[0]).toEqual({ available: "2", reserved: "0", captured: "8" });
    const recoveryScope = {
      accountId,
      workspaceId,
      actorId,
      action: "creative.static",
      units: "8",
    };
    const reversed = await rawDb.transaction((tx) =>
      ledger.reverseCapturedInTransaction(
        tx,
        first.operationId,
        { evidenceId: "outbound-cleanup-1", authority: "persisted_test" },
        recoveryScope,
      ),
    );
    expect(reversed).toMatchObject({ state: "reversed", replay: false });
    expect(
      await rawDb.transaction((tx) =>
        ledger.reverseCapturedInTransaction(
          tx,
          first.operationId,
          { evidenceId: "outbound-cleanup-1", authority: "persisted_test" },
          recoveryScope,
        ),
      ),
    ).toMatchObject({ state: "reversed", replay: true });
    await expect(
      rawDb.transaction((tx) =>
        ledger.reverseCapturedInTransaction(
          tx,
          first.operationId,
          { evidenceId: "outbound-cleanup-2", authority: "persisted_test" },
          { ...recoveryScope, units: "7" },
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const restored = resultRows<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      await rawDb.execute(
        sql`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`,
      ),
    );
    expect(restored[0]).toEqual({
      available: "10",
      reserved: "0",
      captured: "0",
    });
  });

  it("rejects cross-account allocation rows through composite foreign keys", async () => {
    await rawDb.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values('10000000-0000-4000-8000-000000000004','other')`,
    );
    const operation = resultRows<{ id: string; workspace_id: string }>(
      await rawDb.execute(
        sql`select id,workspace_id from billing_operations limit 1`,
      ),
    );
    await expect(
      rawDb.execute(
        sql`insert into billing_allocations(operation_id,lot_id,account_id,workspace_id,units,state) values(${operation[0].id},${lotId},'10000000-0000-4000-8000-000000000004',${operation[0].workspace_id},1,'reserved')`,
      ),
    ).rejects.toThrow();
  });

  it("runs purchase repository and refund capacity updates against real SQL rows", async () => {
    const operationId = "20000000-0000-4000-8000-000000000001";
    const purchaseWorkspaceId = "20000000-0000-4000-8000-000000000002";
    const purchaseOrderId = "20000000-0000-4000-8000-000000000003";
    let refundedMinor = "0";
    let paidMinor = "0";
    let authorizedMinor = "100";
    const repository = createPostgresPurchasePaymentRepository(db);
    const actions = createPurchasePaymentActions({
      repository,
      authorize: async () => {},
      purchaseOrderAuthority: {
        verifyPersistedOrder: async (tx, input) => {
          const persisted = resultRows<{
            id: string;
            workspace_id: string;
            creator_actor_id: string;
            quote_price_minor: number;
            currency: string;
          }>(
            await tx.execute(sql`
            select id,workspace_id,creator_actor_id,quote_price_minor,currency
            from provisioning_orders where id=${input.orderId} and workspace_id=${input.workspaceId}
          `),
          )[0];
          if (
            !persisted ||
            persisted.creator_actor_id !== input.initiatorUserId ||
            String(persisted.quote_price_minor) !== input.amountMinor ||
            persisted.currency !== input.currency
          )
            throw new Error("Persisted order does not match purchase binding");
          return {
            verified: true,
            operationId: input.operationId,
            workspaceId: persisted.workspace_id,
            orderId: persisted.id,
            amountMinor: String(persisted.quote_price_minor),
            currency: persisted.currency,
          };
        },
      },
      now: () => new Date("2026-10-24T00:00:00.000Z"),
      provider: {
        createCheckout: async () => ({
          url: "https://checkout.stripe.com/c/pay/test",
          paymentId: "cs_test_purchase",
        }),
        retrieve: async () => ({
          provider: "stripe",
          providerPaymentId: "cs_test_purchase",
          currency: "USD",
          amountMinor: "100",
          paidMinor,
          authorizedMinor,
          authorizationExpiresAt:
            authorizedMinor === "0" ? null : "2026-10-25T00:00:00.000Z",
          authorizationValid: authorizedMinor === "100",
          refundedMinor,
          canceled: false,
          settled: paidMinor === "100",
          refundReceipts:
            refundedMinor === "0"
              ? []
              : [{ id: "re_testrefund", amountMinor: refundedMinor }],
        }),
        cancel: async () => {},
        refund: async () => {
          refundedMinor = "40";
          return "re_testrefund";
        },
        capture: async () => {
          paidMinor = "100";
          authorizedMinor = "0";
        },
      },
      supplierEvidence: {
        verifyDeliveredOrder: async (_tx, input) => ({
          verified: true as const,
          ...input,
          revision: 1,
          deliveredAt: "2026-10-23T00:00:00.000Z",
        }),
      },
    });
    process.env.INTERNAL_JOB_TOKEN =
      "billing-purchase-fixture-token-012345678901234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
    const serviceContext = issuePurchaseServiceContext({
      operationId,
      identity: {
        workspaceId: brandWorkspaceId(purchaseWorkspaceId),
        initiatorUserId: userId("20000000-0000-4000-8000-000000000004"),
        role: "owner",
        service: serviceCapabilityForCli("billing.jobs.run"),
      },
    });
    const binding = {
      operationId,
      workspaceId: purchaseWorkspaceId,
      orderId: purchaseOrderId,
      amountMinor: "100",
      currency: "USD",
    };
    await rawDb.execute(sql`
      insert into provisioning_orders(
        id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot
      ) values(
        ${purchaseOrderId},${purchaseWorkspaceId},'20000000-0000-4000-8000-000000000004',
        '20000000-0000-4000-8000-000000000010',1,100,'USD','{}'::jsonb
      )
    `);
    expect(
      (await actions.createPurchaseCheckout(serviceContext, binding))
        .checkoutUrl,
    ).toBe("https://checkout.stripe.com/c/pay/test");
    const beforeForbiddenLookup = resultRows<{
      evidence_version: number;
      state: string;
    }>(
      await rawDb.execute(
        sql`select evidence_version,state from billing_purchase_payments where operation_id=${operationId}`,
      ),
    )[0];
    await expect(
      actions.lookupPurchasePayment(
        { ...serviceContext, authorization: Object.freeze({}) },
        operationId,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      resultRows<{ evidence_version: number; state: string }>(
        await rawDb.execute(
          sql`select evidence_version,state from billing_purchase_payments where operation_id=${operationId}`,
        ),
      )[0],
    ).toEqual(beforeForbiddenLookup);
    const authorized = await actions.lookupPurchasePayment(
      serviceContext,
      operationId,
    );
    expect(authorized.state).toBe("authorized");
    const paid = await actions.captureVerifiedPurchase(serviceContext, {
      operationId,
      expectedVersion: authorized.version,
      requestId: "capture-delivery-1",
      supplierEvidenceId: purchaseOrderId,
    });
    expect(paid.state).toBe("paid");
    expect(
      resultRows<{ state: string }>(
        await rawDb.execute(
          sql`select state from billing_provider_outbox where effect_key=${`purchase:${operationId}:capture:capture-delivery-1`}`,
        ),
      )[0]?.state,
    ).toBe("completed");
    const partial = await actions.refundPurchasePayment(serviceContext, {
      operationId,
      expectedVersion: paid.version,
      requestId: "refund-40-request",
      refundMinor: "40",
    });
    expect(partial.state).toBe("partially_refunded");
    expect(
      resultRows<{ state: string; provider_effect_id: string | null }>(
        await rawDb.execute(
          sql`select state,provider_effect_id from billing_purchase_effects where operation_id=${operationId} and request_id='refund-40-request'`,
        ),
      )[0],
    ).toEqual({ state: "confirmed", provider_effect_id: "re_testrefund" });
    const pendingDebug = resultRows<{
      pending_refund_minor: string;
      effect_amount: string;
    }>(
      await rawDb.execute(
        sql`select p.pending_refund_minor::text,pending.amount_minor::text as effect_amount from billing_purchase_payments p join billing_purchase_effects pending on pending.operation_id=p.operation_id where p.operation_id=${operationId} and pending.request_id='refund-40-request'`,
      ),
    )[0];
    expect(pendingDebug.pending_refund_minor).toBe("0");
    await expect(
      actions.refundPurchasePayment(serviceContext, {
        operationId,
        expectedVersion: partial.version,
        requestId: "refund-61-request",
        refundMinor: "61",
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    const purchaseRow = resultRows<{
      amount_minor: string;
      paid_minor: string;
      refunded_minor: string;
      pending_refund_minor: string;
      checkout_url: string;
    }>(
      await rawDb.execute(
        sql`select amount_minor::text,paid_minor::text,refunded_minor::text,pending_refund_minor::text,checkout_url from billing_purchase_payments where operation_id=${operationId}`,
      ),
    )[0];
    expect(purchaseRow).toEqual({
      amount_minor: "100",
      paid_minor: "100",
      refunded_minor: "40",
      pending_refund_minor: "0",
      checkout_url: "https://checkout.stripe.com/c/pay/test",
    });
  });

  it("deduplicates monthly subscription grants by subscription and service period", async () => {
    const subscriptionId = "30000000-0000-4000-8000-000000000001";
    await rawDb.execute(
      sql`insert into billing_subscriptions(id,account_id,provider,status,catalog_version,paid_period_start,paid_period_end) values(${subscriptionId},${accountId},'stripe','active','catalog-test','2025-01-31T00:00:00Z','2026-01-31T00:00:00Z')`,
    );
    const grants = createSubscriptionGrantService(db, {
      authorizeVerifiedInvoice: async () => {},
    });
    const interval = {
      accountId,
      subscriptionId,
      providerInvoiceId: "invoice-1",
      periodStart: new Date("2025-01-31T00:00:00.000Z"),
      periodEnd: new Date("2026-01-31T00:00:00.000Z"),
      grantStart: new Date("2025-02-28T00:00:00.000Z"),
      units: BigInt(50),
      expiresAt: null,
      sourceHash: "provider-authority-hash",
    };
    expect((await grants.issueMonthlyGrant(interval)).replay).toBe(false);
    expect(
      (
        await grants.issueMonthlyGrant({
          ...interval,
          providerInvoiceId: "duplicate-invoice",
        })
      ).replay,
    ).toBe(true);
    const lotCount = resultRows<{ count: number }>(
      await rawDb.execute(
        sql`select count(*)::int count from billing_credit_lots where account_id=${accountId} and origin_key=${`${subscriptionId}:monthly`} and grant_period=${interval.grantStart.toISOString()}`,
      ),
    );
    expect(lotCount[0].count).toBe(1);
  });

  it("reclaims expired processing leases and rejects a stale worker token", async () => {
    await rawDb.execute(
      sql`insert into billing_provider_outbox(kind,effect_key,payload,state,lease_token,lease_until) values('test','expired-lease-test','{}','processing','40000000-0000-4000-8000-000000000001',now()-interval '1 minute')`,
    );
    const runner = createBillingOutboxRunner(db, async () => {});
    const firstBatch = await runner.claim(25, 20);
    const first = firstBatch.find(
      (effect) => effect.effectKey === "expired-lease-test",
    );
    if (!first) throw new Error("Expired outbox lease was not reclaimed");
    await rawDb.execute(
      sql`update billing_provider_outbox set lease_until=now()-interval '1 minute' where effect_key='expired-lease-test'`,
    );
    const secondBatch = await runner.claim(25, 20);
    const second = secondBatch.find(
      (effect) => effect.effectKey === "expired-lease-test",
    );
    if (!second)
      throw new Error("Expired outbox lease was not reclaimed for retry");
    expect(second?.attempts).toBe(2);
    expect(second?.leaseToken).not.toBe(first?.leaseToken);
    expect(await runner.finish(first, "completed")).toBe(false);
    expect(await runner.finish(second, "completed")).toBe(true);
  });

  it("keeps resource occupancy across renewals and reconciles duplicate/late events once", async () => {
    let cap = BigInt(5);
    const crossWorkspaceId = "10000000-0000-4000-8000-000000000099";
    await rawDb.execute(
      sql`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values(${accountId},${crossWorkspaceId},'1','active')`,
    );
    const resourceAuth = {
      lockAuthorizedBillingScope: async (tx: {
        execute: (query: ReturnType<typeof sql>) => Promise<unknown>;
      }) => {
        const link = resultRows<{ id: string }>(
          await tx.execute(
            sql`select id from billing_workspace_links where workspace_id=${workspaceId} and state='active' limit 1`,
          ),
        )[0];
        return { accountId, linkId: link.id, linkVersion: "1" };
      },
      authorizeOperation: async () => {},
      assertEntitled: async () => {},
      authorizeSettlement: async () => ({ accountId, workspaceId }),
      resolveMeterCap: async () => cap,
      authorizeResourceEvidence: async (
        tx: unknown,
        evidence: { workspaceId: string },
      ) => {
        const transactional = tx as {
          execute: (query: ReturnType<typeof sql>) => Promise<unknown>;
        };
        const link = resultRows<{ id: string }>(
          await transactional.execute(
            sql`select id from billing_workspace_links where workspace_id=${evidence.workspaceId} and state='active' limit 1`,
          ),
        )[0];
        return {
          accountId,
          linkId: link.id,
          workspaceId: evidence.workspaceId,
          context,
        };
      },
    };
    const occupancy = createResourceOccupancy(db, resourceAuth);
    const reserved = await occupancy.reserve(context, {
      domain: "creative",
      resourceId: "asset-1",
      meter: "storage_bytes",
      units: BigInt(3),
    });
    expect(reserved.state).toBe("pending");
    expect(
      (
        await occupancy.reconcile({
          domain: "creative",
          resourceId: "asset-1",
          meter: "storage_bytes",
          workspaceId,
          evidenceId: "created-1",
          authority: "test-verified",
          action: "created",
          measuredUnits: BigInt(2),
        })
      ).state,
    ).toBe("live");
    const beforeRenewal = resultRows<{ used: string; reserved: string }>(
      await rawDb.execute(
        sql`select used::text,reserved::text from billing_occupancy where workspace_id=${workspaceId} and meter='storage_bytes'`,
      ),
    )[0];
    await rawDb.execute(
      sql`update billing_subscriptions set paid_period_start=now(),paid_period_end=now()+interval '1 month' where account_id=${accountId}`,
    );
    const afterRenewal = resultRows<{ used: string; reserved: string }>(
      await rawDb.execute(
        sql`select used::text,reserved::text from billing_occupancy where workspace_id=${workspaceId} and meter='storage_bytes'`,
      ),
    )[0];
    expect(afterRenewal).toEqual(beforeRenewal);
    await expect(
      occupancy.reserve(context, {
        domain: "creative",
        resourceId: "asset-2",
        meter: "storage_bytes",
        units: BigInt(4),
      }),
    ).rejects.toMatchObject({ code: "ENTITLEMENT_DENIED" });
    cap = BigInt(20);
    await occupancy.reserve(context, {
      domain: "creative",
      resourceId: "asset-growth",
      meter: "storage_bytes",
      units: BigInt(3),
    });
    await occupancy.reconcile({
      domain: "creative",
      resourceId: "asset-growth",
      meter: "storage_bytes",
      workspaceId,
      evidenceId: "growth-created",
      authority: "test-verified",
      action: "created",
      measuredUnits: BigInt(5),
    });
    const growth = resultRows<{ used: string; reserved: string }>(
      await rawDb.execute(
        sql`select used::text,reserved::text from billing_occupancy where workspace_id=${workspaceId} and meter='storage_bytes'`,
      ),
    )[0];
    expect(growth).toEqual({ used: "7", reserved: "0" });
    await expect(
      occupancy.reconcile({
        domain: "creative",
        resourceId: "asset-growth",
        meter: "storage_bytes",
        workspaceId: crossWorkspaceId,
        evidenceId: "cross-workspace-delete",
        authority: "test-verified",
        action: "deleted",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await occupancy.reconcile({
          domain: "creative",
          resourceId: "asset-1",
          meter: "storage_bytes",
          workspaceId,
          evidenceId: "deleted-1",
          authority: "test-verified",
          action: "deleted",
        })
      ).state,
    ).toBe("deleted");
    expect(
      (
        await occupancy.reconcile({
          domain: "creative",
          resourceId: "asset-1",
          meter: "storage_bytes",
          workspaceId,
          evidenceId: "deleted-2",
          authority: "test-verified",
          action: "deleted",
        })
      ).replay,
    ).toBe(true);
    expect(
      (
        await occupancy.reconcile({
          domain: "creative",
          resourceId: "asset-1",
          meter: "storage_bytes",
          workspaceId,
          evidenceId: "late-create-1",
          authority: "test-verified",
          action: "created",
          measuredUnits: BigInt(2),
        })
      ).state,
    ).toBe("quarantined");
  });
});
