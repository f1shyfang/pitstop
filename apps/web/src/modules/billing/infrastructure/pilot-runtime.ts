import "server-only";
import { type AppTx, getDb } from "@/lib/db";
import type { PilotPorts } from "../application/pilot-ports";
import {
  grantPilotWorkspaceInTransaction,
  readPilotDecisionInTransaction,
  readPilotUsageInTransaction,
  reservePilotActionInTransaction,
  unboundVerifier,
} from "./pilot-repository";

export function createPilotRuntime(): PilotPorts {
  return {
    getPilotAccessInTransaction(tx, context) {
      return readPilotDecisionInTransaction(tx, context);
    },
    grantPilotWorkspaceInTransaction(tx, owner, source, enrollmentLock) {
      return grantPilotWorkspaceInTransaction(
        tx,
        owner,
        source,
        enrollmentLock,
      );
    },
    reservePilotActionInTransaction(tx, context, command) {
      return reservePilotActionInTransaction(tx, context, command);
    },
    settlePilotActionInTransaction(_tx, _capability, _command) {
      unboundVerifier("producer settlement");
    },
    settlePilotOwnerConnectionInTransaction(_tx, _owner, _command) {
      unboundVerifier("Publishing connection");
    },
    commitPilotOwnerCapacityInTransaction(_tx, _owner, _command) {
      unboundVerifier("owner capacity");
    },
    releasePilotOwnerCapacityInTransaction(_tx, _owner, _command) {
      unboundVerifier("owner capacity release");
    },
    releasePilotServiceCapacityInTransaction(_tx, _capability, _command) {
      unboundVerifier("service capacity release");
    },
    readPilotUsageInTransaction(tx, context) {
      return readPilotUsageInTransaction(tx, context);
    },
  };
}

/** Production entry: binds the actual shared database and no injected ports. */
export async function withDefaultPilotTransaction<T>(
  run: (tx: AppTx, runtime: PilotPorts) => Promise<T>,
): Promise<T> {
  const runtime = createPilotRuntime();
  return getDb().transaction((tx) => run(tx, runtime));
}
