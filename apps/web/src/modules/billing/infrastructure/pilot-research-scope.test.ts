import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type {
  PilotPreparedResearchReservation,
  PilotResearchAdmissionScope,
  PilotResearchTerminalScope,
} from "../application/pilot-ports";
import {
  withResearchAdmissionScope,
  withResearchTerminalScope,
} from "./pilot-research-scope";
import { createPilotResearchRuntime } from "./pilot-runtime";

const owner = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actor: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "owner",
    sessionId: "session",
  },
  role: "owner",
} as WorkspaceContext;
const command = {
  operationId: "10000000-0000-4000-8000-000000000003",
  jobId: "10000000-0000-4000-8000-000000000004",
  idempotencyKey: "research-test-key-0001",
  canonicalIntent: "{}",
};
function fixture() {
  const tx = {} as AppTx;
  const record = { immutable: "private" };
  const receipt = {
    reservationId: "existing-reservation",
    state: "held" as const,
    policyHash: "policy",
    intentHash: "intent",
  };
  const prepare = vi.fn(async () => ({
    kind: "new" as const,
    record,
    intentHash: "intent",
  }));
  const commit = vi.fn(
    async (_record: typeof record, reservationId: string) => ({
      ...receipt,
      reservationId,
    }),
  );
  const run = <T>(
    callback: (scope: PilotResearchAdmissionScope) => Promise<T>,
  ) =>
    withResearchAdmissionScope({
      tx,
      owner,
      grantId: "grant",
      policyHash: "policy",
      prepare,
      commit,
      run: callback,
    });
  return { tx, record, receipt, prepare, commit, run };
}
async function prepared(scope: PilotResearchAdmissionScope, tx: AppTx) {
  const result = await scope.prepareInTransaction(tx, owner, command);
  if (result.kind !== "prepared") throw new Error("Expected preparation");
  return result.prepared;
}

describe("private research transaction lifetime", () => {
  it("allocates one frozen server UUID and consumes only its private record", async () => {
    const f = fixture();
    await f.run(async (scope) => {
      const token = await prepared(scope, f.tx);
      expect(Object.isFrozen(token)).toBe(true);
      expect(token.reservationId).toMatch(/^[a-f0-9-]{36}$/);
      expect(token).toMatchObject({
        operationId: command.operationId,
        jobId: command.jobId,
        grantId: "grant",
      });
      expect(await scope.commitInTransaction(f.tx, owner, token)).toMatchObject(
        { reservationId: token.reservationId },
      );
      expect(f.commit).toHaveBeenCalledWith(
        f.record,
        token.reservationId,
        expect.any(Function),
      );
      await expect(
        scope.commitInTransaction(f.tx, owner, token),
      ).rejects.toThrow(/invalid/);
      await expect(
        scope.prepareInTransaction(f.tx, owner, command),
      ).rejects.toThrow(/already_used/);
    });
  });
  it.each([
    "copied",
    "foreign-tx",
    "foreign-actor",
    "foreign-session",
    "foreign-workspace",
  ])(
    "rejects %s tokens without consuming the genuine preparation",
    async (attack) => {
      const f = fixture();
      await f.run(async (scope) => {
        const token = await prepared(scope, f.tx);
        const actualOwner =
          attack === "foreign-actor"
            ? { ...owner, actor: { ...owner.actor, userId: "foreign" } }
            : attack === "foreign-session"
              ? { ...owner, actor: { ...owner.actor, sessionId: "foreign" } }
              : attack === "foreign-workspace"
                ? { ...owner, workspaceId: "foreign" }
                : owner;
        await expect(
          scope.commitInTransaction(
            attack === "foreign-tx" ? ({} as AppTx) : f.tx,
            actualOwner as WorkspaceContext,
            attack === "copied" ? { ...token } : token,
          ),
        ).rejects.toThrow(/invalid/);
        expect(f.commit).not.toHaveBeenCalled();
        await scope.commitInTransaction(f.tx, owner, token);
      });
    },
  );
  it("rejects unconsumed preparations and escaped methods even on the same tx", async () => {
    const f = fixture();
    let escaped: PilotResearchAdmissionScope | undefined;
    let token: PilotPreparedResearchReservation | undefined;
    await expect(
      f.run(async (scope) => {
        escaped = scope;
        token = await prepared(scope, f.tx);
      }),
    ).rejects.toThrow(/uncommitted/);
    if (!escaped || !token) throw new Error("Missing test handle");
    await expect(
      escaped.commitInTransaction(f.tx, owner, token),
    ).rejects.toThrow(/scope_invalid/);
    await expect(
      escaped.prepareInTransaction(f.tx, owner, command),
    ).rejects.toThrow(/scope_invalid/);
  });
  it("poisons the callback after caught persistence failure", async () => {
    const f = fixture();
    f.commit.mockRejectedValueOnce(new Error("audit_failed"));
    await expect(
      f.run(async (scope) => {
        const token = await prepared(scope, f.tx);
        await expect(
          scope.commitInTransaction(f.tx, owner, token),
        ).rejects.toThrow("audit_failed");
        await expect(
          scope.commitInTransaction(f.tx, owner, token),
        ).rejects.toThrow(/invalid/);
      }),
    ).rejects.toThrow(/uncommitted/);
    expect(f.commit).toHaveBeenCalledTimes(1);
  });
  it("permits durable replay without allocating or committing another hold", async () => {
    const f = fixture();
    await withResearchAdmissionScope({
      tx: f.tx,
      owner,
      grantId: "grant",
      policyHash: "policy",
      prepare: async () => ({ kind: "replay", receipt: f.receipt }),
      commit: f.commit,
      run: async (scope) => {
        expect(await scope.prepareInTransaction(f.tx, owner, command)).toEqual({
          kind: "replay",
          receipt: f.receipt,
        });
      },
    });
    expect(f.commit).not.toHaveBeenCalled();
  });
  it("rejects overlapping preparations while the first is awaiting storage", async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.prepare.mockImplementationOnce(async () => {
      await gate;
      return { kind: "new", record: f.record, intentHash: "intent" };
    });
    await f.run(async (scope) => {
      const pending = scope.prepareInTransaction(f.tx, owner, command);
      try {
        await expect(
          scope.prepareInTransaction(f.tx, owner, command),
        ).rejects.toThrow(/already_used/);
      } finally {
        release();
      }
      const result = await pending;
      if (result.kind !== "prepared") throw new Error("Expected preparation");
      await scope.commitInTransaction(f.tx, owner, result.prepared);
    });
  });
  it.each(["prepare", "commit"])(
    "drains an unawaited %s and prevents persistence after callback exit",
    async (operation) => {
      const f = fixture();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const writes = vi.fn();
      let started!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      let completed = false;
      const pending = withResearchAdmissionScope({
        tx: f.tx,
        owner,
        grantId: "grant",
        policyHash: "policy",
        prepare: async () => {
          if (operation === "prepare") {
            started();
            await gate;
          }
          return { kind: "new", record: f.record, intentHash: "intent" };
        },
        commit: async (_record, reservationId, assertActive) => {
          started();
          await gate;
          assertActive();
          writes();
          return { ...f.receipt, reservationId };
        },
        run: async (scope) => {
          if (operation === "prepare") {
            void scope.prepareInTransaction(f.tx, owner, command);
          } else {
            const token = await prepared(scope, f.tx);
            void scope.commitInTransaction(f.tx, owner, token);
          }
        },
      }).finally(() => {
        completed = true;
      });
      const rejected = expect(pending).rejects.toThrow(/uncommitted/);
      await entered;
      await Promise.resolve();
      expect(completed).toBe(false);
      release();
      await rejected;
      expect(writes).not.toHaveBeenCalled();
    },
  );
  it("fails missing registry before callback or database work", async () => {
    const runtime = createPilotResearchRuntime();
    const run = vi.fn();
    await expect(
      runtime.withAdmissionInTransaction(null as never, owner, run),
    ).rejects.toMatchObject({ code: "PILOT_VERIFIER_UNBOUND" });
    await expect(
      runtime.withTerminalInTransaction(
        null as never,
        null as never,
        { reservationId: "missing", producerOperationId: command.operationId },
        run,
      ),
    ).rejects.toMatchObject({ code: "PILOT_VERIFIER_UNBOUND" });
    expect(run).not.toHaveBeenCalled();
  });
  it("keeps terminal authority exact, single-use and capability-current", async () => {
    const oldToken = process.env.INTERNAL_JOB_TOKEN;
    const oldScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "a".repeat(64);
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    try {
      const capability = serviceCapabilityForCli("intelligence.jobs.run");
      const f = fixture();
      const locator = {
        reservationId: "reservation",
        producerOperationId: command.operationId,
      };
      const evidence = { ...locator, evidenceRevision: "final-1" };
      const settle = vi.fn(async () => ({ state: "captured" as const }));
      let escaped: PilotResearchTerminalScope | undefined;
      await withResearchTerminalScope({
        tx: f.tx,
        capability,
        locator,
        settle,
        run: async (scope) => {
          escaped = scope;
          await expect(
            scope.settleInTransaction({} as AppTx, capability, evidence),
          ).rejects.toThrow(/invalid/);
          await expect(
            scope.settleInTransaction(f.tx, { ...capability }, evidence),
          ).rejects.toThrow(/invalid/);
          await expect(
            scope.settleInTransaction(f.tx, capability, {
              ...evidence,
              reservationId: "foreign",
            }),
          ).rejects.toThrow(/invalid/);
          process.env.INTERNAL_JOB_SCOPES = "";
          await expect(
            scope.settleInTransaction(f.tx, capability, evidence),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(settle).not.toHaveBeenCalled();
          process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
          await scope.settleInTransaction(f.tx, capability, evidence);
          await expect(
            scope.settleInTransaction(f.tx, capability, evidence),
          ).rejects.toThrow(/invalid/);
        },
      });
      if (!escaped) throw new Error("Missing terminal handle");
      await expect(
        escaped.settleInTransaction(f.tx, capability, evidence),
      ).rejects.toThrow(/invalid/);
      expect(settle).toHaveBeenCalledTimes(1);
    } finally {
      if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = oldToken;
      if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = oldScopes;
    }
  });
});
