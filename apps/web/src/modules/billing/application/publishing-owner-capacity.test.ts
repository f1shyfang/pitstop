import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type { BillingTransaction } from "./credit-ledger";
import {
  createPublishingCapacity,
  type PublishingCapacityAuthorization,
} from "./publishing-capacity";

const context: WorkspaceContext = {
  actorId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  role: "owner",
  membershipVersion: "membership-v1",
  ownershipVersion: "owner-v1",
};
const evidence = {
  operationId: "30000000-0000-4000-8000-000000000001",
  oauthOperationId: "40000000-0000-4000-8000-000000000001",
  workspaceId: context.workspaceId,
  initiatorUserId: context.actorId,
  connectionId: "50000000-0000-4000-8000-000000000001",
  reservationId: "60000000-0000-4000-8000-000000000001",
  provider: "tiktok",
  providerResultId: "provider-result-1",
  connectionVersion: 4,
};

function capacity(
  verifyAndAuditOwnerSocialConnection?: NonNullable<
    PublishingCapacityAuthorization["verifyAndAuditOwnerSocialConnection"]
  >,
) {
  return createPublishingCapacity({
    lockAuthorizedBillingScope: async () => ({
      accountId: "70000000-0000-4000-8000-000000000001",
      linkId: "80000000-0000-4000-8000-000000000001",
      linkVersion: "owner-v1",
    }),
    authorizeOperation: async () => {},
    verifyAndAuditTerminalSocialConnection: async () => {
      throw new Error("worker verifier is not used for interactive OAuth");
    },
    verifyAndAuditOwnerSocialConnection,
  });
}

describe("Publishing owner OAuth capacity binding", () => {
  it("requires current owner authority before producer proof", async () => {
    const verify = vi.fn(async () => {
      throw new Error("must not run");
    });
    await expect(
      capacity(verify as never).confirmOwnerSocialConnectionInTransaction(
        { execute: vi.fn() } as unknown as BillingTransaction,
        { ...context, role: "member" },
        evidence,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(verify).not.toHaveBeenCalled();
  });

  it("requires a producer OAuth verifier rather than a worker capability", async () => {
    await expect(
      capacity().confirmOwnerSocialConnectionInTransaction(
        { execute: vi.fn() } as unknown as BillingTransaction,
        context,
        evidence,
      ),
    ).rejects.toBeInstanceOf(BillingError);
  });

  it("applies a pure owner OAuth transition without requiring an outbox receipt", async () => {
    const tx = { execute: vi.fn() };
    const verify = vi.fn(async (providedTx: BillingTransaction) => {
      expect(providedTx).toBe(tx);
      return {
        ...evidence,
        accountId: "70000000-0000-4000-8000-000000000001",
        action: "attached" as const,
        auditId: "audit-1",
      };
    });
    tx.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          account_id: "70000000-0000-4000-8000-000000000001",
          used: "0",
          reserved: "1",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: evidence.reservationId,
          workspace_id: evidence.workspaceId,
          account_id: "70000000-0000-4000-8000-000000000001",
          state: "pending",
          units: "1",
          version: 1,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    await capacity(verify as never).confirmOwnerSocialConnectionInTransaction(
      tx as unknown as BillingTransaction,
      context,
      evidence,
    );
    expect(verify).toHaveBeenCalledTimes(1);
    expect(tx.execute).toHaveBeenCalledTimes(5);
  });

  it("rejects an owner OAuth proof that does not match the persisted provider result", async () => {
    const tx = { execute: vi.fn() };
    const verify = vi.fn(async () => ({
      ...evidence,
      providerResultId: "different-provider-result",
      accountId: "70000000-0000-4000-8000-000000000001",
      action: "attached" as const,
      auditId: "audit-1",
      outboxId: null,
    }));

    await expect(
      capacity(verify as never).confirmOwnerSocialConnectionInTransaction(
        tx as unknown as BillingTransaction,
        context,
        evidence,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(tx.execute).not.toHaveBeenCalled();
  });
});
