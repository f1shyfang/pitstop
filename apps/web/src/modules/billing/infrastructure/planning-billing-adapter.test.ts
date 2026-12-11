import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  requireServiceWorkspaceReconciliationInTransaction,
  type ServiceWorkspaceReconciliationContext,
} from "@/lib/jobs/planning-reconciliation";
import type {
  PlanningSettlementServiceLocator,
  ServiceCapability,
  ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import {
  requireServiceWorkspaceSettlementInTransaction,
  type ServiceWorkspaceSettlementContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import { canonicalizeConfiguredBillingInput } from "../application/consumer-contracts";
import type {
  BillingAuthorizationPort,
  LockedCreditSettlementScope,
} from "../application/credit-ledger";
import type {
  PlanningReconciliationCommand,
  PlanningReconciliationVerifier,
  PlanningReservationRequest,
  VerifiedPlanningReconciliationEvidence,
  VerifiedPlanningSettlementEvidence,
} from "../application/planning-consumer-contract";
import { BillingError, type WorkspaceContext } from "../domain/contracts";
import { createPlanningBillingAdapter } from "./planning-billing-adapter";

const workspaceId = "50000000-0000-4000-8000-000000000001";
const actorId = "50000000-0000-4000-8000-000000000002";
const requestId = "50000000-0000-4000-8000-000000000003";
const attemptId = "50000000-0000-4000-8000-000000000004";
const operationId = "50000000-0000-4000-8000-000000000005";
const quoteId = "50000000-0000-4000-8000-000000000006";
const outboxId = "50000000-0000-4000-8000-000000000007";
const outboxToken = "50000000-0000-4000-8000-000000000008";
const providerOperationId = "provider-operation-001";
const quoteInputHash =
  "6fbee89961a0a3346551c4fadc7eb92b9ac61dc9ada93f49533a1a6e84d10563";
const context: WorkspaceContext = {
  workspaceId,
  actorId: actorId as UserId,
  role: "owner",
  membershipVersion: "1",
  ownershipVersion: "1",
};
let principal: ServiceWorkspaceContext;
const oldJobToken = process.env.INTERNAL_JOB_TOKEN;
const oldJobScopes = process.env.INTERNAL_JOB_SCOPES;
const request: PlanningReservationRequest = {
  workspaceId,
  requestId,
  attemptId,
  attemptNumber: 1,
  attemptFence: 1,
  requestLeaseToken: outboxToken,
  requestLeaseExpiresAt: "2030-01-01T00:00:00.000Z",
  initiatorUserId: actorId,
  quoteInputs: { request_hash: "a".repeat(64) },
  requestInputHash: "b".repeat(64),
  brandSnapshotHash: "c".repeat(64),
  brandKnowledgeRevision: 4,
  idempotencyKey: `${requestId}:1`,
};
const scope: LockedCreditSettlementScope = {
  accountId: "50000000-0000-4000-8000-000000000009",
  workspaceId,
  actorId,
  action: "planning.relay",
  units: "7",
  state: "reserved",
};
const evidence: VerifiedPlanningSettlementEvidence = {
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
  catalogVersion: "catalog-v2",
  billingUnits: "7",
  originalActorId: actorId,
  requestInputHash: "b".repeat(64),
  billingInputHash: "d".repeat(64),
  brandSnapshotHash: "c".repeat(64),
  brandKnowledgeRevision: 4,
  causalReceiptIds: [outboxId],
  receiptHashes: ["e".repeat(64)],
  evidenceHash: "f".repeat(64),
};

const reconciliationCommand: PlanningReconciliationCommand = {
  workspaceId,
  requestId,
  attemptId,
  attemptFence: 1,
  operationId,
  providerOperationId,
};

function reconciliationEvidence(): VerifiedPlanningReconciliationEvidence {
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
    catalogVersion: "catalog-v2",
    billingUnits: "7",
    billingInputHash: quoteInputHash,
    requestInputHash: "b".repeat(64),
    brandSnapshotHash: "c".repeat(64),
    brandKnowledgeRevision: 4,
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

async function issueSettlementContext(
  tx: object,
  operation = operationId,
): Promise<ServiceWorkspaceSettlementContext> {
  return requireServiceWorkspaceSettlementInTransaction(
    tx as never,
    principal.service,
    {
      workspaceId,
      initiatorUserId: actorId,
      operationId: operation,
      requestId,
      attemptId,
      outboxId,
    } satisfies PlanningSettlementServiceLocator,
  );
}

async function issueReconciliationContext(
  tx: object,
  providerOperation = providerOperationId,
): Promise<ServiceWorkspaceReconciliationContext> {
  return requireServiceWorkspaceReconciliationInTransaction(
    tx as never,
    principal.service,
    {
      workspaceId,
      initiatorUserId: actorId,
      operationId,
      requestId,
      attemptId,
      providerOperationId: providerOperation,
    },
  );
}

describe("Planning Billing adapter", () => {
  beforeEach(() => {
    process.env.INTERNAL_JOB_TOKEN =
      "planning-fixture-token-01234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    principal = {
      workspaceId: workspaceId as WorkspaceId,
      initiatorUserId: actorId as UserId,
      role: "owner",
      service: serviceCapabilityForCli(
        "planning.jobs.run",
      ) as ServiceCapability,
    };
  });
  afterEach(() => {
    if (oldJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = oldJobToken;
    if (oldJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = oldJobScopes;
  });

  it("issues the approved fixed quote and reserves through the original ledger on the caller transaction", async () => {
    const calls: string[] = [];
    const dbTx = {
      execute: async () => ({ rows: [] }),
    };
    const quote = {
      quoteId,
      action: "planning.relay" as const,
      canonicalInputs: `{"request_hash":"${"a".repeat(64)}"}`,
      canonicalPayload: `{"request_hash":"${"a".repeat(64)}"}`,
      inputHash: "d".repeat(64),
      units: "7",
      catalogVersion: "catalog-v2",
      expiresAt: "2030-01-01T00:05:00.000Z",
    };
    const adapter = createPlanningBillingAdapter({
      authorization: {
        lockAuthorizedBillingScope: async () => ({
          accountId: scope.accountId,
          linkId: "50000000-0000-4000-8000-000000000010",
          linkVersion: "1",
        }),
        authorizeOperation: async () => {},
        assertEntitled: async () => {},
        authorizeSettlement: async () => {
          throw new Error(
            "verified scope should bypass generic settlement auth",
          );
        },
      } satisfies BillingAuthorizationPort,
      resolveServiceContext: async (_tx, service) => {
        calls.push("membership");
        expect(service).toBe(principal);
        return context;
      },
      issueQuote: async (_tx, actualContext, inputs) => {
        calls.push("quote");
        expect(actualContext).toEqual(context);
        expect(inputs).toEqual(request.quoteInputs);
        return quote;
      },
      reserveCredits: async (_tx, actualContext, command) => {
        calls.push("reserve");
        expect(actualContext).toEqual(context);
        expect(command).toMatchObject({
          action: "planning.relay",
          quoteId,
          canonicalPayload: quote.canonicalPayload,
          idempotencyKey: request.idempotencyKey,
          cost: BigInt("7"),
        });
        return { operationId, state: "reserved", units: "7", replay: false };
      },
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
      verifyPlanningEvidence: vi.fn(),
    });

    const result = await adapter.reserveInTransaction(
      dbTx as never,
      principal,
      request,
    );
    expect(calls).toEqual(["membership", "quote", "reserve"]);
    expect(result).toEqual({
      operationId,
      workspaceId,
      requestId,
      attemptId,
      action: "planning.relay",
      catalogVersion: "catalog-v2",
      quoteId,
      inputHash: quote.inputHash,
      units: "7",
      state: "reserved",
    });
  });

  it("replays the already-bound Billing operation before issuing a fresh quote", async () => {
    let executeCount = 0;
    const dbTx = {
      execute: async () => {
        executeCount++;
        if (executeCount === 1) return { rows: [] };
        return {
          rows: [
            {
              operationId,
              workspaceId,
              actorId,
              state: "reserved",
              units: "7",
              quoteId,
              inputHash: quoteInputHash,
              catalogVersion: "catalog-v2",
            },
          ],
        };
      },
    };
    const issueQuote = vi.fn();
    const reserveCredits = vi.fn();
    const adapter = createPlanningBillingAdapter({
      authorization: {
        lockAuthorizedBillingScope: async () => ({
          accountId: scope.accountId,
          linkId: "50000000-0000-4000-8000-000000000010",
          linkVersion: "1",
        }),
        authorizeOperation: async () => {},
        assertEntitled: async () => {},
        authorizeSettlement: async () => {
          throw new Error(
            "verified scope should bypass generic settlement auth",
          );
        },
      },
      resolveServiceContext: async () => context,
      issueQuote,
      reserveCredits,
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
      verifyPlanningEvidence: vi.fn(),
    });
    const result = await adapter.reserveInTransaction(
      dbTx as never,
      principal,
      request,
    );
    expect(result).toMatchObject({ operationId, quoteId, units: "7" });
    expect(issueQuote).not.toHaveBeenCalled();
    expect(reserveCredits).not.toHaveBeenCalled();
  });

  it("settles a verified original effect after revocation without rechecking membership", async () => {
    const dbTx = {
      execute: async () => ({
        rows: [
          {
            operationId,
            accountId: scope.accountId,
            workspaceId,
            actorId,
            action: "planning.relay",
            units: "7",
            state: "reserved",
            quoteId,
            quoteInputHash: evidence.billingInputHash,
            catalogVersion: evidence.catalogVersion,
          },
        ],
      }),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const settleCredits = vi.fn(async () => undefined);
    const resolveServiceContext = vi.fn(async () => {
      throw new Error(
        "revoked member must not reauthorize terminal settlement",
      );
    });
    const verifier = vi.fn(async () => evidence);
    const settlementPrincipal = await issueSettlementContext(dbTx);
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext,
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: async (_tx, id, expected) => {
        expect(id).toBe(operationId);
        expect(expected).toEqual({ workspaceId, actorId });
        return scope;
      },
      settleCredits,
      verifyPlanningEvidence: verifier,
    });

    const result = await adapter.settleInTransaction(
      dbTx as never,
      settlementPrincipal,
      {
        operationId,
        locator: {
          workspaceId,
          requestId,
          attemptId,
          attemptFence: 1,
          outboxId,
          outboxFence: 2,
          outboxLeaseToken: outboxToken,
          reservationId: operationId,
        },
      },
    );
    expect(resolveServiceContext).not.toHaveBeenCalled();
    expect(verifier).toHaveBeenCalledOnce();
    expect(settleCredits).toHaveBeenCalledWith(
      expect.anything(),
      "released",
      operationId,
      { evidenceId: evidence.evidenceHash, authority: evidence.authority },
      scope,
    );
    expect(result).toEqual({
      state: "released",
      operationId,
      receiptId: evidence.evidenceHash,
    });
  });

  it("rejects mismatched operation evidence before credit settlement", async () => {
    const dbTx = {
      execute: async () => ({
        rows: [
          {
            operationId,
            accountId: scope.accountId,
            workspaceId,
            actorId,
            action: "planning.relay",
            units: "7",
            state: "reserved",
            quoteId,
            quoteInputHash: evidence.billingInputHash,
            catalogVersion: evidence.catalogVersion,
          },
        ],
      }),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const settleCredits = vi.fn();
    const settlementPrincipal = await issueSettlementContext(dbTx);
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: async () => scope,
      settleCredits,
      verifyPlanningEvidence: async () => ({
        ...evidence,
        operationId: quoteId,
      }),
    });
    await expect(
      adapter.settleInTransaction(dbTx as never, settlementPrincipal, {
        operationId,
        locator: {
          workspaceId,
          requestId,
          attemptId,
          attemptFence: 1,
          outboxId,
          outboxFence: 2,
          outboxLeaseToken: outboxToken,
          reservationId: operationId,
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(settleCredits).not.toHaveBeenCalled();
  });

  it("rejects an Identity settlement context issued for another effect before Billing locks", async () => {
    const tx = {
      execute: vi.fn(async () => ({ rows: [] })),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const settlementPrincipal = await issueSettlementContext(
      tx,
      "50000000-0000-4000-8000-000000000099",
    );
    const lockSettlementScope = vi.fn();
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope,
      settleCredits: vi.fn(),
      verifyPlanningEvidence: vi.fn(),
    });
    await expect(
      adapter.settleInTransaction(tx as never, settlementPrincipal, {
        operationId,
        locator: {
          workspaceId,
          requestId,
          attemptId,
          attemptFence: 1,
          outboxId,
          outboxFence: 2,
          outboxLeaseToken: outboxToken,
          reservationId: operationId,
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(lockSettlementScope).not.toHaveBeenCalled();
  });

  it("fails closed when no Planning receipt verifier is configured", async () => {
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
    });
    const tx = {
      execute: vi.fn(),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const settlementPrincipal = await issueSettlementContext(tx);
    await expect(
      adapter.settleInTransaction(tx as never, settlementPrincipal, {
        operationId,
        locator: {
          workspaceId,
          requestId,
          attemptId,
          attemptFence: 1,
          outboxId,
          outboxFence: 2,
          outboxLeaseToken: outboxToken,
          reservationId: operationId,
        },
      }),
    ).rejects.toBeInstanceOf(BillingError);
  });

  it("does not create a credit hold when no Planning receipt verifier is configured", async () => {
    const issueQuote = vi.fn();
    const reserveCredits = vi.fn();
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote,
      reserveCredits,
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
    });
    await expect(
      adapter.reserveInTransaction(
        { execute: vi.fn() } as never,
        principal,
        request,
      ),
    ).rejects.toBeInstanceOf(BillingError);
    expect(issueQuote).not.toHaveBeenCalled();
    expect(reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects the existing-effect settlement context for new reservation admission", async () => {
    const tx = {
      execute: vi.fn(),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const settlementPrincipal = await issueSettlementContext(tx);
    const resolveServiceContext = vi.fn(async () => context);
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext,
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
      verifyPlanningEvidence: vi.fn(),
    });
    await expect(
      adapter.reserveInTransaction(
        tx as never,
        settlementPrincipal as unknown as ServiceWorkspaceContext,
        request,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(resolveServiceContext).not.toHaveBeenCalled();
  });

  it("verifies only a persisted existing provider operation after the Billing hold lock", async () => {
    const trace: string[] = [];
    const tx = {
      execute: vi.fn(async () => ({
        rows: [
          {
            operationId,
            accountId: scope.accountId,
            workspaceId,
            actorId,
            action: "planning.relay",
            units: "7",
            state: "reserved",
            quoteId,
            quoteInputHash,
            catalogVersion: "catalog-v2",
          },
        ],
      })),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const reconciliationPrincipal = await issueReconciliationContext(tx);
    const verifyPlanningReconciliationEvidence: PlanningReconciliationVerifier =
      async (actualTx, command, context) => {
        expect(actualTx).toBe(tx);
        expect(command).toEqual(reconciliationCommand);
        expect(context).toBe(reconciliationPrincipal);
        trace.push("planning_persisted_proof");
        return reconciliationEvidence();
      };
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: async () => {
        trace.push("billing_account_and_operation_lock");
        return scope;
      },
      settleCredits: vi.fn(),
      verifyPlanningReconciliationEvidence,
    });

    const result = await adapter.verifyExistingInTransaction(
      tx as never,
      reconciliationPrincipal,
      reconciliationCommand,
    );

    expect(trace).toEqual([
      "billing_account_and_operation_lock",
      "planning_persisted_proof",
    ]);
    expect(result).toEqual(reconciliationEvidence());
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("rejects reconciliation contexts from another AppTx before touching Billing", async () => {
    const txA = {
      execute: vi.fn(),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const txB = { execute: vi.fn() };
    const reconciliationPrincipal = await issueReconciliationContext(txA);
    const lockSettlementScope = vi.fn();
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope,
      settleCredits: vi.fn(),
      verifyPlanningReconciliationEvidence: vi.fn(),
    });

    await expect(
      adapter.verifyExistingInTransaction(
        txB as never,
        reconciliationPrincipal,
        reconciliationCommand,
      ),
    ).rejects.toThrow();
    expect(lockSettlementScope).not.toHaveBeenCalled();
  });

  it("rejects changed or caller-invented provider identity before returning a GET binding", async () => {
    const tx = {
      execute: async () => ({
        rows: [
          {
            operationId,
            accountId: scope.accountId,
            workspaceId,
            actorId,
            action: "planning.relay",
            units: "7",
            state: "reserved",
            quoteId,
            quoteInputHash,
            catalogVersion: "catalog-v2",
          },
        ],
      }),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const reconciliationPrincipal = await issueReconciliationContext(tx);
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: async () => scope,
      settleCredits: vi.fn(),
      verifyPlanningReconciliationEvidence: async () => ({
        ...reconciliationEvidence(),
        providerOperationId: "caller-selected-operation",
      }),
    });

    await expect(
      adapter.verifyExistingInTransaction(
        tx as never,
        reconciliationPrincipal,
        reconciliationCommand,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("fails closed when the persisted known-operation verifier is absent", async () => {
    const tx = {
      execute: vi.fn(),
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ id: workspaceId }] }),
        }),
      }),
    };
    const reconciliationPrincipal = await issueReconciliationContext(tx);
    const adapter = createPlanningBillingAdapter({
      authorization: {} as BillingAuthorizationPort,
      resolveServiceContext: vi.fn(),
      issueQuote: vi.fn(),
      reserveCredits: vi.fn(),
      lockSettlementScope: vi.fn(),
      settleCredits: vi.fn(),
    });

    await expect(
      adapter.verifyExistingInTransaction(
        tx as never,
        reconciliationPrincipal,
        reconciliationCommand,
      ),
    ).rejects.toBeInstanceOf(BillingError);
  });
});
