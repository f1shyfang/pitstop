import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import type {
  PilotFirstOwnerCapacityPorts,
  PilotOpeningCollectorRegistry,
  PilotOwnerCapacityRegistry,
  PilotPorts,
  PilotProducerEvidenceRegistry,
} from "../application/pilot-ports";
import type { BillingPilotStorageQuota } from "../application/pilot-storage-quota";
import {
  grantPilotWorkspaceInTransaction,
  readPilotDecisionInTransaction,
  readPilotUsageInTransaction,
  reservePilotActionInTransaction,
  settlePilotActionInTransaction,
  unboundVerifier,
  withPilotFirstOwnerCapacityInTransaction,
} from "./pilot-repository";

export function createPilotRuntime(
  verifiers: Partial<PilotProducerEvidenceRegistry> = {},
  collectors: Partial<PilotOpeningCollectorRegistry> = {},
  ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
): PilotPorts {
  return {
    getPilotAccessInTransaction(tx, context) {
      return readPilotDecisionInTransaction(
        tx,
        context,
        ownerCapacity,
        storageQuota,
      );
    },
    grantPilotWorkspaceInTransaction(tx, owner, source, enrollmentLock) {
      return grantPilotWorkspaceInTransaction(
        tx,
        owner,
        source,
        enrollmentLock,
        collectors,
        ownerCapacity,
        storageQuota,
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
      return readPilotUsageInTransaction(
        tx,
        context,
        ownerCapacity,
        storageQuota,
      );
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

/** The sole executable Intelligence owner binding; callbacks stay inside the supplied AppTx. */
export function withIntelligencePilotOwnerCapacityInTransaction<T>(
  tx: AppTx,
  current: WorkspaceContext,
  run: (ports: PilotFirstOwnerCapacityPorts) => Promise<T>,
): Promise<T> {
  return withPilotFirstOwnerCapacityInTransaction(tx, current, run);
}
