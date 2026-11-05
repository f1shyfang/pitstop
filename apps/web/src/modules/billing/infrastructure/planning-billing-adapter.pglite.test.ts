import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireServiceWorkspaceReconciliationInTransaction } from "@/lib/jobs/planning-reconciliation";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  requireServiceWorkspaceSettlementInTransaction,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { canonicalizeConfiguredBillingInput } from "../application/consumer-contracts";
import type {
  BillingAuthorizationPort,
  LockedCreditSettlementScope,
} from "../application/credit-ledger";
import type {
  PlanningReconciliationCommand,
  PlanningReconciliationVerifier,
  PlanningSettlementVerifier,
  VerifiedPlanningReconciliationEvidence,
} from "../application/planning-consumer-contract";
import { createPlanningBillingAdapter } from "./planning-billing-adapter";

const workspaceId = "60000000-0000-4000-8000-000000000001";
const actorId = "60000000-0000-4000-8000-000000000002";
const requestId = "60000000-0000-4000-8000-000000000003";
const attemptId = "60000000-0000-4000-8000-000000000004";
const operationId = "60000000-0000-4000-8000-000000000005";
const quoteId = "60000000-0000-4000-8000-000000000006";
const outboxId = "60000000-0000-4000-8000-000000000007";
const outboxToken = "60000000-0000-4000-8000-000000000008";
const accountId = "60000000-0000-4000-8000-000000000009";
const providerOperationId = "provider-operation-pglite";
const scope: LockedCreditSettlementScope = {
  accountId,
  workspaceId,
  actorId,
  action: "planning.relay",
  units: "9",
  state: "reserved",
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

describe("Planning Billing adapter on PGlite", () => {
  const client = new PGlite();
  const db = drizzle(client);
  const oldToken = process.env.INTERNAL_JOB_TOKEN;
  const oldScopes = process.env.INTERNAL_JOB_SCOPES;
  let capability: ReturnType<typeof serviceCapabilityForCli>;

  beforeAll(async () => {
    process.env.INTERNAL_JOB_TOKEN = "planning-pglite-fixture-token-1234567890";
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    capability = serviceCapabilityForCli("planning.jobs.run");
    await client.exec(`
      create table identity_workspaces(id uuid primary key);
      create table billing_accounts(id uuid primary key);
      create table billing_quotes(
        id uuid primary key, input_hash text not null, catalog_version text not null
      );
      create table billing_operations(
        id uuid primary key, account_id uuid not null, workspace_id uuid not null,
        actor_id uuid not null, action text not null, units numeric not null,
        state text not null, quote_id uuid not null references billing_quotes(id)
      );
      create table planning_receipts(
        outbox_id uuid not null, outbox_fence integer not null, lease_token uuid not null,
        outcome text not null, evidence_hash text not null,
        primary key(outbox_id,outbox_fence)
      );
      create table test_settlements(
        operation_id uuid not null, outcome text not null, evidence_hash text not null,
        unique(operation_id,outcome)
      );
      insert into identity_workspaces values ('${workspaceId}');
      insert into billing_accounts values ('${accountId}');
      insert into billing_quotes values ('${quoteId}','${"d".repeat(64)}','catalog-v3');
      insert into billing_operations values (
        '${operationId}','${accountId}','${workspaceId}','${actorId}',
        'planning.relay',9,'reserved','${quoteId}'
      );
      insert into planning_receipts values (
        '${outboxId}',2,'${outboxToken}','verified_terminal_no_delivery','${"f".repeat(64)}'
      );
    `);
  });

  afterAll(async () => {
    await client.close();
    if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = oldToken;
    if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = oldScopes;
  });

  function adapter(
    verifier?: PlanningSettlementVerifier,
    reconciliationVerifier?: PlanningReconciliationVerifier,
  ) {
    return createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: async () => {
        throw new Error("settlement must not require active membership");
      },
      issueQuote: async () => {
        throw new Error("settlement does not issue a new quote");
      },
      reserveCredits: async () => {
        throw new Error("settlement does not reserve new credits");
      },
      lockSettlementScope: async (tx, id, expected) => {
        await tx.execute(
          sql`select id from billing_accounts where id=${accountId} for update`,
        );
        const [row] = rows<{
          id: string;
          workspace_id: string;
          actor_id: string;
        }>(
          await tx.execute(sql`
            select id,workspace_id,actor_id from billing_operations
             where id=${id} and workspace_id=${expected.workspaceId}
               and actor_id=${expected.actorId} for update
          `),
        );
        if (!row) throw new Error("original operation missing");
        return scope;
      },
      settleCredits: async (tx, outcome, id, evidence) => {
        await tx.execute(sql`
          insert into test_settlements(operation_id,outcome,evidence_hash)
          values(${id},${outcome},${evidence.evidenceId})
        `);
      },
      verifyPlanningEvidence: async (tx, locator, _principal) => {
        if (verifier) return verifier(tx, locator, _principal);
        const [receipt] = rows<{
          outbox_id: string;
          outbox_fence: number;
          lease_token: string;
          outcome: string;
          evidence_hash: string;
        }>(
          await tx.execute(sql`
            select outbox_id,outbox_fence,lease_token,outcome,evidence_hash
              from planning_receipts
             where outbox_id=${locator.outboxId} and outbox_fence=${locator.outboxFence}
               and lease_token=${locator.outboxLeaseToken}
             for update
          `),
        );
        if (!receipt) throw new Error("current outbox receipt missing");
        return {
          authority: "planning_relay_receipt_v1",
          outcome: receipt.outcome as "verified_terminal_no_delivery",
          workspaceId,
          requestId,
          attemptId,
          attemptFence: locator.attemptFence,
          outboxId: receipt.outbox_id,
          outboxFence: receipt.outbox_fence,
          reservationId: operationId,
          operationId,
          quoteId,
          action: "planning.relay",
          catalogVersion: "catalog-v3",
          billingUnits: "9",
          originalActorId: actorId,
          requestInputHash: "b".repeat(64),
          billingInputHash: "d".repeat(64),
          brandSnapshotHash: null,
          brandKnowledgeRevision: null,
          causalReceiptIds: [outboxId],
          receiptHashes: ["e".repeat(64)],
          evidenceHash: receipt.evidence_hash,
        };
      },
      verifyPlanningReconciliationEvidence: reconciliationVerifier,
    });
  }

  function knownOperationEvidence(): VerifiedPlanningReconciliationEvidence {
    const payload = {
      authority: "planning_relay_reconciliation_v1" as const,
      workspaceId,
      requestId,
      attemptId,
      attemptFence: 1,
      operationId,
      providerOperationId,
      originalActorId: actorId,
      action: "planning.relay" as const,
      quoteId,
      catalogVersion: "catalog-v3",
      billingUnits: "9",
      billingInputHash: "d".repeat(64),
      requestInputHash: "b".repeat(64),
      brandSnapshotHash: null,
      brandKnowledgeRevision: null,
      clientOperationId: `${requestId}:1`,
      dispatchIntentReceiptId: outboxId,
      dispatchIntentReceiptHash: "e".repeat(64),
      providerObservationReceiptId: outboxToken,
      providerObservationReceiptHash: "a".repeat(64),
      providerStatus: "pending" as const,
      providerId: "provider-v1",
      providerVersion: "1",
      modelId: "model-v1",
      modelVersion: "1",
      authenticatedIdentityHash: "b".repeat(64),
    };
    return {
      ...payload,
      evidenceHash: createHash("sha256")
        .update(canonicalizeConfiguredBillingInput(payload))
        .digest("hex"),
    };
  }

  const command = (fence = 2) => ({
    operationId,
    locator: {
      workspaceId,
      requestId,
      attemptId,
      attemptFence: 1,
      outboxId,
      outboxFence: fence,
      outboxLeaseToken: outboxToken,
      reservationId: operationId,
    },
  });

  it("locks the original account/operation before receipt verification and settles verified no-delivery", async () => {
    const trace: string[] = [];
    const scoped = adapter(async (tx, locator) => {
      trace.push("planning_receipt_lock");
      const [receipt] = rows<{ outcome: string }>(
        await tx.execute(sql`
          select outcome from planning_receipts
           where outbox_id=${locator.outboxId} and outbox_fence=${locator.outboxFence}
           for update
        `),
      );
      expect(receipt?.outcome).toBe("verified_terminal_no_delivery");
      return {
        authority: "planning_relay_receipt_v1",
        outcome: "verified_terminal_no_delivery",
        workspaceId,
        requestId,
        attemptId,
        attemptFence: 1,
        outboxId,
        outboxFence: 2,
        reservationId: operationId,
        operationId,
        quoteId,
        action: "planning.relay",
        catalogVersion: "catalog-v3",
        billingUnits: "9",
        originalActorId: actorId,
        requestInputHash: "b".repeat(64),
        billingInputHash: "d".repeat(64),
        brandSnapshotHash: null,
        brandKnowledgeRevision: null,
        causalReceiptIds: [outboxId],
        receiptHashes: ["e".repeat(64)],
        evidenceHash: "f".repeat(64),
      };
    });
    const result = await db.transaction(async (tx) => {
      const settlementPrincipal =
        await requireServiceWorkspaceSettlementInTransaction(
          tx as never,
          capability as ServiceCapability,
          {
            workspaceId,
            initiatorUserId: actorId,
            operationId,
            requestId,
            attemptId,
            outboxId,
          },
        );
      return scoped.settleInTransaction(
        tx as never,
        settlementPrincipal,
        command(),
      );
    });
    expect(result).toEqual({
      state: "released",
      operationId,
      receiptId: "f".repeat(64),
    });
    const settlements = await db.execute(sql`select * from test_settlements`);
    expect(rows(settlements)).toHaveLength(1);
    trace.push("settlement_committed");
    expect(trace).toEqual(["planning_receipt_lock", "settlement_committed"]);
  });

  it("rolls back Billing settlement when the current outbox fence/token does not match", async () => {
    await expect(
      db.transaction(async (tx) => {
        const settlementPrincipal =
          await requireServiceWorkspaceSettlementInTransaction(
            tx as never,
            capability as ServiceCapability,
            {
              workspaceId,
              initiatorUserId: actorId,
              operationId,
              requestId,
              attemptId,
              outboxId,
            },
          );
        return adapter().settleInTransaction(
          tx as never,
          settlementPrincipal,
          command(3),
        );
      }),
    ).rejects.toThrow("current outbox receipt missing");
    const settlements = await db.execute(sql`select * from test_settlements`);
    expect(rows(settlements)).toHaveLength(1);
  });

  it("verifies an existing reserved operation on the same transaction without writing a financial effect", async () => {
    const command: PlanningReconciliationCommand = {
      workspaceId,
      requestId,
      attemptId,
      attemptFence: 1,
      operationId,
      providerOperationId,
    };
    const trace: string[] = [];
    const consumer = adapter(undefined, async (tx, received) => {
      expect(received).toEqual(command);
      trace.push("persisted_planning_verifier");
      await tx.execute(
        sql`select id from billing_operations where id=${operationId}`,
      );
      return knownOperationEvidence();
    });
    const result = await db.transaction(async (tx) => {
      const reconciliationContext =
        await requireServiceWorkspaceReconciliationInTransaction(
          tx as never,
          capability as ServiceCapability,
          {
            workspaceId,
            initiatorUserId: actorId,
            operationId,
            requestId,
            attemptId,
            providerOperationId,
          },
        );
      return consumer.verifyExistingInTransaction(
        tx as never,
        reconciliationContext,
        command,
      );
    });
    trace.push("readonly_binding_returned");
    expect(result).toEqual(knownOperationEvidence());
    expect(Object.isFrozen(result)).toBe(true);
    expect(trace).toEqual([
      "persisted_planning_verifier",
      "readonly_binding_returned",
    ]);
    const settlements = await db.execute(sql`select * from test_settlements`);
    expect(rows(settlements)).toHaveLength(1);
  });

  it("rejects a provider operation mismatch and leaves the original hold untouched", async () => {
    const command: PlanningReconciliationCommand = {
      workspaceId,
      requestId,
      attemptId,
      attemptFence: 1,
      operationId,
      providerOperationId,
    };
    const consumer = adapter(undefined, async () => ({
      ...knownOperationEvidence(),
      providerOperationId: "another-operation",
    }));
    await expect(
      db.transaction(async (tx) => {
        const reconciliationContext =
          await requireServiceWorkspaceReconciliationInTransaction(
            tx as never,
            capability as ServiceCapability,
            {
              workspaceId,
              initiatorUserId: actorId,
              operationId,
              requestId,
              attemptId,
              providerOperationId,
            },
          );
        return consumer.verifyExistingInTransaction(
          tx as never,
          reconciliationContext,
          command,
        );
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const settlements = await db.execute(sql`select * from test_settlements`);
    expect(rows(settlements)).toHaveLength(1);
  });
});
