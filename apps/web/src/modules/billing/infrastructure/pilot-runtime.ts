import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import { readPilotRelayAdmissionConfiguration } from "@/modules/planning/infrastructure/pilot-relay-configuration";
import type {
  PilotCompetitorRecoverySource,
  PilotFirstOwnerCapacityPorts,
  PilotOpeningCollectorRegistry,
  PilotOwnerCapacityRegistry,
  PilotPorts,
  PilotProducerEvidenceRegistry,
  PilotResearchPorts,
} from "../application/pilot-ports";
import type { BillingPilotStorageQuota } from "../application/pilot-storage-quota";
import type { PilotMeter } from "../domain/pilot-policy";
import {
  createPilotResearchRepositoryPorts,
  grantPilotWorkspaceInTransaction,
  readPilotDecisionInTransaction,
  readPilotUsageInTransaction,
  recoverPilotCompetitorCapacityInTransaction,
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
  competitorRecoverySource?: PilotCompetitorRecoverySource,
  boundMutations: readonly PilotMeter[] = [],
): PilotPorts {
  return {
    getPilotAccessInTransaction(tx, context) {
      return readPilotDecisionInTransaction(
        tx,
        context,
        ownerCapacity,
        storageQuota,
        boundMutations,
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
        boundMutations,
      );
    },
    recoverPilotCompetitorCapacityInTransaction(tx, owner, command) {
      if (!competitorRecoverySource)
        return unboundVerifier("competitor recovery");
      return recoverPilotCompetitorCapacityInTransaction(
        tx,
        owner,
        command,
        competitorRecoverySource,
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
        boundMutations,
      );
    },
  };
}

/** Production entry: binds the actual shared database and no injected ports. */
export async function withDefaultPilotTransaction<T>(
  run: (tx: AppTx, runtime: PilotPorts) => Promise<T>,
): Promise<T> {
  const runtime = createPilotRuntime(
    {},
    {},
    {},
    undefined,
    undefined,
    readPilotRelayAdmissionConfiguration() ? ["planning.relay"] : [],
  );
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

/** Deliberately separate from default PilotPorts; composition must bind a real verifier. */
export function createPilotResearchRuntime(
  verifiers: Partial<PilotProducerEvidenceRegistry> = {},
): PilotResearchPorts {
  return createPilotResearchRepositoryPorts(verifiers);
}
