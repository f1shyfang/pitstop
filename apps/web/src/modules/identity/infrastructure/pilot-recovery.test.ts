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
