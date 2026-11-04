import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { PilotVerifiedSettlementLine } from "../application/pilot-ports";
import type { PilotSettlementRevision } from "../domain/pilot-accounting";
import {
  applyVerifiedPilotSettlementLine,
  lockPilotSettlementWorkspaceInTransaction,
} from "./pilot-repository";
import * as pilotRuntimeModule from "./pilot-runtime";
import { createPilotRuntime } from "./pilot-runtime";

describe("persistent pilot runtime", () => {
  it("denies settlement when no persisted producer verifier is bound", () => {
    const runtime = createPilotRuntime();
    expect(() =>
      runtime.settlePilotActionInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "PILOT_VERIFIER_UNBOUND",
      }),
    );
    expect(() =>
      runtime.settlePilotOwnerConnectionInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "PILOT_VERIFIER_UNBOUND",
      }),
    );
  });

  it("does not expose a success fallback for capacity lifecycle proofs", () => {
    const runtime = createPilotRuntime();
    expect(() =>
      runtime.commitPilotOwnerCapacityInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "PILOT_VERIFIER_UNBOUND",
      }),
    );
    expect(() =>
      runtime.releasePilotOwnerCapacityInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "PILOT_VERIFIER_UNBOUND",
      }),
    );
    expect(() =>
      runtime.releasePilotServiceCapacityInTransaction(
        null as never,
        null as never,
        null as never,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "PILOT_VERIFIER_UNBOUND",
      }),
    );
  });

  it("does not bind the proposed FirstOwner factory on the default runtime", () => {
    const runtime = createPilotRuntime();
    expect(runtime).not.toHaveProperty("prepareOwnerCapacityInTransaction");
    expect(runtime).not.toHaveProperty(
      "inspectPreparedOwnerCapacityInTransaction",
    );
    expect(runtime).not.toHaveProperty(
      "verifyPreparedOwnerCapacityInTransaction",
    );
  });

  it("exposes the fixed same-AppTx FirstOwner scope for Intelligence", () => {
    expect(
      pilotRuntimeModule.withIntelligencePilotOwnerCapacityInTransaction,
    ).toBeTypeOf("function");
  });

  it("invalidates a captured FirstOwner handle when its transaction callback returns", async () => {
    const current = {
      workspaceId: "10000000-0000-4000-8000-000000000001",
      actor: {
        userId: "10000000-0000-4000-8000-000000000002",
        clerkUserId: "test-owner",
        sessionId: "test-session",
      },
      role: "owner",
    } as never;
    let captured:
      | import("../application/pilot-ports").PilotFirstOwnerCapacityPorts
      | undefined;
    await pilotRuntimeModule.withIntelligencePilotOwnerCapacityInTransaction(
      null as never,
      current,
      async (ports) => {
        captured = ports;
      },
    );
    await expect(
      captured!.prepareOwnerCapacityInTransaction(null as never, current, {
        domainOperation: "intelligence.competitor.create",
        requestKey: "captured-handle-key-000001",
        canonicalIntent: "{}",
      }),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "PILOT_VERIFIER_UNBOUND" }),
    );
  });

  it("applies nested verified revisions with replay, stale, and prior-growth semantics", () => {
    const first = settlementLine({
      producerVersion: 1,
      evidenceRevision: "revision-1",
      resultHash: "a".repeat(64),
      approvedGrowth: "0",
      committed: "3",
      stillHeld: "2",
    });
    const initial = applyVerifiedPilotSettlementLine(
      null,
      first,
      { limit: "10", used: "0", held: "5" },
      "capacity",
      "active",
    );
    expect(initial).toMatchObject({
      kind: "advanced",
      usage: { used: "3", held: "2" },
    });

    const previous = revision(first);
    const replay = applyVerifiedPilotSettlementLine(
      previous,
      first,
      { limit: "10", used: "3", held: "2" },
      "capacity",
      "active",
    );
    expect(replay).toMatchObject({
      kind: "replay",
      usage: { used: "3", held: "2" },
    });

    expect(() =>
      applyVerifiedPilotSettlementLine(
        revision({ ...first, producerVersion: 2 }),
        first,
        { limit: "10", used: "3", held: "2" },
        "capacity",
        "active",
      ),
    ).toThrow(/stale_revision/);

    const grew = settlementLine({
      producerVersion: 1,
      evidenceRevision: "revision-1",
      resultHash: "b".repeat(64),
      approvedGrowth: "2",
      committed: "1",
      stillHeld: "6",
    });
    const terminalOldGrowth = settlementLine({
      producerVersion: 2,
      evidenceRevision: "revision-2",
      resultHash: "c".repeat(64),
      approvedGrowth: "2",
      committed: "2",
      stillHeld: "5",
    });
    expect(
      applyVerifiedPilotSettlementLine(
        revision(grew),
        terminalOldGrowth,
        { limit: "10", used: "1", held: "6" },
        "capacity",
        "revoked",
      ),
    ).toMatchObject({ kind: "advanced", delta: { growth: "0" } });

    const newGrowth = settlementLine({
      ...terminalOldGrowth,
      producerVersion: 3,
      evidenceRevision: "revision-3",
      resultHash: "d".repeat(64),
      approvedGrowth: "3",
      committed: "2",
      stillHeld: "6",
    });
    expect(() =>
      applyVerifiedPilotSettlementLine(
        revision(terminalOldGrowth),
        newGrowth,
        { limit: "10", used: "2", held: "5" },
        "capacity",
        "revoked",
      ),
    ).toThrow(/revoked_growth_forbidden/);
  });

  it("authorizes the service and acquires the workspace lock before downstream locks", async () => {
    const originalToken = process.env.INTERNAL_JOB_TOKEN;
    const originalScopes = process.env.INTERNAL_JOB_SCOPES;
    const workspaceId = "20000000-0000-4000-8000-000000000001";
    const execute = vi.fn(async () => ({ rows: [{ id: workspaceId }] }));
    const tx = { execute } as unknown as AppTx;
    try {
      process.env.INTERNAL_JOB_TOKEN = "p".repeat(32);
      process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
      const capability = serviceCapabilityForCli("creative.jobs.run");
      await lockPilotSettlementWorkspaceInTransaction(
        tx,
        capability,
        "creative",
        workspaceId,
      );
      expect(execute).toHaveBeenCalledTimes(1);

      const deniedExecute = vi.fn();
      await expect(
        lockPilotSettlementWorkspaceInTransaction(
          { execute: deniedExecute } as unknown as AppTx,
          null as never,
          "creative",
          workspaceId,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(deniedExecute).not.toHaveBeenCalled();
    } finally {
      if (originalToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = originalToken;
      if (originalScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = originalScopes;
    }
  });
});

function settlementLine(
  override: Partial<PilotVerifiedSettlementLine> = {},
): PilotVerifiedSettlementLine {
  return {
    meter: "storage.bytes",
    originallyHeld: "5",
    approvedGrowth: "0",
    committed: "3",
    released: "0",
    stillHeld: "2",
    resourceId: "resource-1",
    evidenceId: "evidence-1",
    producerVersion: 1,
    evidenceRevision: "revision-1",
    resultHash: "a".repeat(64),
    ...override,
  };
}

function revision(line: PilotVerifiedSettlementLine): PilotSettlementRevision {
  return {
    producerVersion: line.producerVersion,
    evidenceRevision: line.evidenceRevision,
    resultHash: line.resultHash,
    line: {
      meter: line.meter,
      originallyHeld: line.originallyHeld,
      approvedGrowth: line.approvedGrowth,
      committed: line.committed,
      released: line.released,
      stillHeld: line.stillHeld,
      resourceId: line.resourceId,
      evidenceId: line.evidenceId,
    },
  };
}
