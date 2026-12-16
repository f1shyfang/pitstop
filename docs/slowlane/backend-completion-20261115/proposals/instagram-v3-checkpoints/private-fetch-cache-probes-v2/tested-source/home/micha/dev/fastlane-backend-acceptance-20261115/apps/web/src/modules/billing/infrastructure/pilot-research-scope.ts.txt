import "server-only";
import { randomUUID } from "node:crypto";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  PilotEvidenceSettlementCommand,
  PilotPreparedResearchReservation,
  PilotResearchAdmissionScope,
  PilotResearchReservationInput,
  PilotResearchTerminalScope,
  PilotReservationReceipt,
  PilotSettlementReceipt,
} from "../application/pilot-ports";

/** Private runtime adapter. A view (or a TypeScript cast) is never authority. */
export async function withResearchAdmissionScope<P, T>(input: {
  tx: AppTx;
  owner: WorkspaceContext;
  grantId: string;
  policyHash: string;
  prepare: (
    input: PilotResearchReservationInput,
  ) => Promise<
    | { kind: "replay"; receipt: PilotReservationReceipt }
    | { kind: "new"; record: P; intentHash: string }
  >;
  commit: (
    record: P,
    reservationId: string,
    assertActive: () => void,
  ) => Promise<PilotReservationReceipt>;
  run: (scope: PilotResearchAdmissionScope) => Promise<T>;
}): Promise<T> {
  const tx = input.tx;
  const workspaceId = input.owner.workspaceId;
  const actor = { ...input.owner.actor };
  let active = true;
  let state:
    | "fresh"
    | "preparing"
    | "prepared"
    | "committing"
    | "done"
    | "failed" = "fresh";
  const records = new WeakMap<object, P>();
  const assertScope = (actualTx: AppTx, owner: WorkspaceContext) => {
    if (
      !active ||
      actualTx !== tx ||
      owner.workspaceId !== workspaceId ||
      owner.actor.userId !== actor.userId ||
      owner.actor.clerkUserId !== actor.clerkUserId ||
      owner.actor.sessionId !== actor.sessionId
    )
      throw new Error("pilot_research_scope_invalid");
  };
  const ports: PilotResearchAdmissionScope =
    Object.freeze<PilotResearchAdmissionScope>({
      async prepareInTransaction(actualTx, owner, command) {
        assertScope(actualTx, owner);
        if (state !== "fresh")
          throw new Error("pilot_research_preparation_already_used");
        state = "preparing";
        try {
          const immutableInput = Object.freeze({ ...command });
          const result = await input.prepare(immutableInput);
          assertScope(actualTx, owner);
          if (result.kind === "replay") {
            state = "done";
            return result;
          }
          const prepared = Object.freeze({
            reservationId: randomUUID(),
            grantId: input.grantId,
            workspaceId,
            operationId: immutableInput.operationId,
            jobId: immutableInput.jobId,
            policyHash: input.policyHash,
            intentHash: result.intentHash,
          }) as unknown as PilotPreparedResearchReservation;
          records.set(prepared, result.record);
          state = "prepared";
          return { kind: "prepared", prepared };
        } catch (error) {
          state = "failed";
          throw error;
        }
      },
      async commitInTransaction(actualTx, owner, prepared) {
        assertScope(actualTx, owner);
        const record =
          prepared && typeof prepared === "object"
            ? records.get(prepared)
            : undefined;
        if (state !== "prepared" || record === undefined)
          throw new Error("pilot_research_preparation_invalid");
        state = "committing";
        records.delete(prepared);
        try {
          const receipt = await input.commit(
            record,
            prepared.reservationId,
            () => assertScope(actualTx, owner),
          );
          assertScope(actualTx, owner);
          state = "done";
          return receipt;
        } catch (error) {
          state = "failed";
          throw error;
        }
      },
    });
  const pending = new Set<Promise<unknown>>();
  function track<R>(operation: Promise<R>): Promise<R> {
    pending.add(operation);
    void operation.then(
      () => pending.delete(operation),
      () => pending.delete(operation),
    );
    return operation;
  }
  const tracked: PilotResearchAdmissionScope = Object.freeze({
    prepareInTransaction: (
      ...args: Parameters<PilotResearchAdmissionScope["prepareInTransaction"]>
    ) => track(ports.prepareInTransaction(...args)),
    commitInTransaction: (
      ...args: Parameters<PilotResearchAdmissionScope["commitInTransaction"]>
    ) => track(ports.commitInTransaction(...args)),
  });
  try {
    const result = await input.run(tracked);
    if (state !== "fresh" && state !== "done")
      throw new Error("pilot_research_preparation_uncommitted");
    return result;
  } finally {
    active = false;
    await Promise.allSettled(pending);
  }
}

export async function withResearchTerminalScope<T>(input: {
  tx: AppTx;
  capability: ServiceCapability;
  locator: Readonly<{ reservationId: string; producerOperationId: string }>;
  settle: (
    command: PilotEvidenceSettlementCommand,
    assertActive: () => void,
  ) => Promise<PilotSettlementReceipt>;
  run: (scope: PilotResearchTerminalScope) => Promise<T>;
}): Promise<T> {
  const { tx, capability } = input;
  const locator = { ...input.locator };
  let active = true;
  let state: "fresh" | "settling" | "done" | "failed" = "fresh";
  const ports: PilotResearchTerminalScope =
    Object.freeze<PilotResearchTerminalScope>({
      async settleInTransaction(actualTx, actualCapability, command) {
        if (
          !active ||
          actualTx !== tx ||
          actualCapability !== capability ||
          state !== "fresh" ||
          command.reservationId !== locator.reservationId ||
          command.producerOperationId !== locator.producerOperationId
        )
          throw new Error("pilot_research_terminal_scope_invalid");
        assertServiceCapability(capability, "intelligence.jobs.run");
        state = "settling";
        try {
          const result = await input.settle(
            Object.freeze({ ...command }),
            () => {
              if (!active)
                throw new Error("pilot_research_terminal_scope_invalid");
              assertServiceCapability(capability, "intelligence.jobs.run");
            },
          );
          if (!active) throw new Error("pilot_research_terminal_scope_invalid");
          state = "done";
          return result;
        } catch (error) {
          state = "failed";
          throw error;
        }
      },
    });
  const pending = new Set<Promise<unknown>>();
  const tracked: PilotResearchTerminalScope = Object.freeze({
    settleInTransaction: (
      ...args: Parameters<PilotResearchTerminalScope["settleInTransaction"]>
    ) => {
      const operation = ports.settleInTransaction(...args);
      pending.add(operation);
      void operation.then(
        () => pending.delete(operation),
        () => pending.delete(operation),
      );
      return operation;
    },
  });
  try {
    assertServiceCapability(capability, "intelligence.jobs.run");
    const result = await input.run(tracked);
    if (state !== "fresh" && state !== "done")
      throw new Error("pilot_research_terminal_uncommitted");
    return result;
  } finally {
    active = false;
    await Promise.allSettled(pending);
  }
}
