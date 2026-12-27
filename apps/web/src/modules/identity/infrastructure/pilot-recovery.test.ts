import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOwner: vi.fn(),
  transaction: vi.fn(),
  billingRecovery: vi.fn(),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: mocks.requireOwner,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ transaction: mocks.transaction }),
}));
vi.mock("@/lib/pilot-storage-composition", () => ({
  getPilotStorageComposition: () => ({
    pilot: {
      recoverPilotCompetitorCapacityInTransaction: mocks.billingRecovery,
    },
  }),
}));

import { IdentityError } from "@/lib/api/errors";
import {
  parsePilotCompetitorRecoveryRequest,
  pilotCompetitorRecoveryError,
  recoverPilotCompetitorCapacity,
} from "./pilot-recovery";

const actor = { userId: "10000000-0000-4000-8000-000000000001" } as never;
const workspaceId = "20000000-0000-4000-8000-000000000001";
const operationId = "30000000-0000-4000-8000-000000000001";
const tx = { transaction: "same-app-tx" };
const owner = { workspaceId, actor, role: "owner" };

describe("Identity pilot competitor recovery command", () => {
  beforeEach(() => {
    mocks.requireOwner.mockReset().mockResolvedValue(owner);
    mocks.transaction.mockReset().mockImplementation((run) => run(tx));
    mocks.billingRecovery.mockReset().mockResolvedValue({
      delivery: "accepted",
      receipt: {
        evidenceId: "evidence-a",
        workspaceId,
        grantId: "grant-a",
        observedAt: "2026-11-05T00:00:00.000Z",
        activeCompetitors: "2",
        archivedCompetitors: "1",
      },
    });
  });

  it("strictly accepts only an operation UUID", () => {
    expect(parsePilotCompetitorRecoveryRequest({ operationId })).toEqual({
      operationId,
    });
    for (const invalid of [
      null,
      [],
      {},
      { operationId, extra: true },
      { operationId: "bad" },
    ])
      expect(() => parsePilotCompetitorRecoveryRequest(invalid)).toThrow(
        IdentityError,
      );
  });

  it("maps only an already-recovered grant to the bounded 409 conflict", async () => {
    const { PilotPersistenceError } = await import(
      "@/modules/billing/infrastructure/pilot-repository"
    );
    const alreadyRecovered = new PilotPersistenceError(
      "PILOT_RECOVERY_ALREADY_EXISTS",
      "internal",
    );
    const response = pilotCompetitorRecoveryError(
      alreadyRecovered,
      "70000000-0000-4000-8000-000000000001",
    );
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "ALREADY_RECOVERED",
        requestId: "70000000-0000-4000-8000-000000000001",
      },
    });

    const invalidIntent = pilotCompetitorRecoveryError(
      new IdentityError("CONFLICT", "Operation key was already used."),
      "70000000-0000-4000-8000-000000000002",
    );
    expect(invalidIntent.status).toBe(409);
    await expect(invalidIntent.json()).resolves.toMatchObject({
      error: {
        code: "CONFLICT",
        requestId: "70000000-0000-4000-8000-000000000002",
      },
    });
  });

  it("reauthorizes after a workspace lock timeout and honors lost ownership", async () => {
    const timeout = Object.assign(new Error("unavailable"), { code: "55P03" });
    const denied = new IdentityError("FORBIDDEN", "Owner access required.");
    mocks.requireOwner
      .mockRejectedValueOnce(new Error("query", { cause: timeout }))
      .mockRejectedValueOnce(denied);
    await expect(
      recoverPilotCompetitorCapacity(actor, workspaceId, operationId),
    ).rejects.toBe(denied);
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.requireOwner).toHaveBeenCalledTimes(2);
    expect(mocks.billingRecovery).not.toHaveBeenCalled();
  });

  it("bounds owner lock retries and distinguishes contention from an existing grant", async () => {
    mocks.requireOwner.mockRejectedValue(
      Object.assign(new Error("database details"), { code: "55P03" }),
    );
    const response = await recoverPilotCompetitorCapacity(
      actor,
      workspaceId,
      operationId,
    ).then(() => {
      throw new Error("expected lock conflict");
    }, pilotCompetitorRecoveryError);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: "CONFLICT",
        message: "Workspace is busy. Retry the same recovery request.",
      },
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.billingRecovery).not.toHaveBeenCalled();
  });

  it.each(["authorization", "Billing", "commit"])(
    "does not replay after an unrelated %s failure",
    async (stage) => {
      const error = Object.assign(new Error("unavailable"), {
        code: stage === "authorization" ? "57014" : "55P03",
      });
      if (stage === "authorization")
        mocks.requireOwner.mockRejectedValueOnce(error);
      if (stage === "Billing")
        mocks.billingRecovery.mockRejectedValueOnce(error);
      if (stage === "commit")
        mocks.transaction.mockImplementationOnce(async (run) => {
          await run(tx);
          throw error;
        });
      await expect(
        recoverPilotCompetitorCapacity(actor, workspaceId, operationId),
      ).rejects.toBe(error);
      expect(mocks.transaction).toHaveBeenCalledTimes(1);
      expect(mocks.billingRecovery).toHaveBeenCalledTimes(
        stage === "authorization" ? 0 : 1,
      );
    },
  );

  it("fences the current owner then invokes one Billing recovery call in that transaction", async () => {
    await expect(
      recoverPilotCompetitorCapacity(actor, workspaceId, operationId),
    ).resolves.toMatchObject({ delivery: "accepted" });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.requireOwner).toHaveBeenCalledWith(
      tx,
      actor,
      workspaceId,
      "owner",
    );
    expect(mocks.billingRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.billingRecovery).toHaveBeenCalledWith(tx, owner, {
      operationId,
      disclosureVersion: "current-competitor-capacity-v1",
    });
  });
});
