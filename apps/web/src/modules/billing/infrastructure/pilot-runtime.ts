import "server-only";
import { type AppTx, getDb } from "@/lib/db";
import type {
  PilotOpeningCollectorRegistry,
  PilotPorts,
  PilotProducerEvidenceRegistry,
} from "../application/pilot-ports";
import {
  grantPilotWorkspaceInTransaction,
  readPilotDecisionInTransaction,
  readPilotUsageInTransaction,
  reservePilotActionInTransaction,
  settlePilotActionInTransaction,
  unboundVerifier,
} from "./pilot-repository";

export function createPilotRuntime(
  verifiers: Partial<PilotProducerEvidenceRegistry> = {},
  collectors: Partial<PilotOpeningCollectorRegistry> = {},
): PilotPorts {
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
        collectors,
      );
    },
    reservePilotActionInTransaction(tx, context, command) {
      return reservePilotActionInTransaction(tx, context, command);
    },
    settlePilotActionInTransaction(tx, capability, command) {
      if (Object.keys(verifiers).length === 0)
        return unboundVerifier("producer settlement");
      return settlePilotActionInTransaction(tx, capability, command, verifiers);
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
