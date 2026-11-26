import "server-only";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { PILOT_POLICY_VERSION } from "../domain/pilot-policy";
import { installPilotPolicyInTransaction as installPolicy } from "../infrastructure/pilot-repository";
import { createPilotRuntime } from "../infrastructure/pilot-runtime";
import type { PilotEnrollmentLock } from "./pilot-enrollment-lock";
import { lockPilotEnrollmentActorInTransaction } from "./pilot-enrollment-lock";
import type {
  PilotEvidenceSettlementCommand,
  PilotOwnerCapacityCommand,
  PilotOwnerConnectionCommand,
  PilotPorts,
  PilotReservationCommand,
  PilotWorkspaceGrantSource,
} from "./pilot-ports";

/** Explicit application operation. It must be called by a reviewed setup path, never a read. */
export function installPilotPolicyInTransaction(tx: AppTx): Promise<void> {
  return installPolicy(tx);
}

/** Locks the Actor's preference row before any caller obtains a WorkspaceContext. */
export function beginPilotEnrollmentInTransaction(
  tx: AppTx,
  actor: Actor,
): Promise<PilotEnrollmentLock> {
  return lockPilotEnrollmentActorInTransaction(tx, actor);
}

/** Persistent Billing producer interface. Every call uses the supplied Identity AppTx. */
export const pilotService: PilotPorts = createPilotRuntime();

export function grantPilotWorkspaceInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  source: PilotWorkspaceGrantSource,
  actorLock: PilotEnrollmentLock,
) {
  return pilotService.grantPilotWorkspaceInTransaction(
    tx,
    owner,
    source,
    actorLock,
  );
}

export function getPilotAccessInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
) {
  return pilotService.getPilotAccessInTransaction(tx, context);
}

export function reservePilotActionInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  command: PilotReservationCommand,
) {
  return pilotService.reservePilotActionInTransaction(tx, context, command);
}

export function settlePilotActionInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  command: PilotEvidenceSettlementCommand,
) {
  return pilotService.settlePilotActionInTransaction(tx, capability, command);
}

export function settlePilotOwnerConnectionInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  command: PilotOwnerConnectionCommand,
) {
  return pilotService.settlePilotOwnerConnectionInTransaction(
    tx,
    owner,
    command,
  );
}

export function commitPilotOwnerCapacityInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  command: PilotOwnerCapacityCommand,
) {
  return pilotService.commitPilotOwnerCapacityInTransaction(tx, owner, command);
}

export function releasePilotOwnerCapacityInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  command: PilotOwnerCapacityCommand,
) {
  return pilotService.releasePilotOwnerCapacityInTransaction(
    tx,
    owner,
    command,
  );
}

export function releasePilotServiceCapacityInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  command: PilotEvidenceSettlementCommand,
) {
  return pilotService.releasePilotServiceCapacityInTransaction(
    tx,
    capability,
    command,
  );
}

export function readPilotUsageInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
) {
  return pilotService.readPilotUsageInTransaction(tx, context);
}

export {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

export async function readPilotActorSlotsInTransaction(
  tx: AppTx,
  actor: Actor,
): Promise<{ slotsUsed: number; slotsRemaining: number }> {
  const result = await tx.execute(
    sql`select count(*)::integer as used from billing_pilot_actor_slots where actor_id=${actor.userId} and policy_version=${PILOT_POLICY_VERSION}`,
  );
  const rows = Array.isArray(result)
    ? result
    : ((result as { rows?: { used: number }[] }).rows ?? []);
  const slotsUsed = Number(
    (rows[0] as { used: number } | undefined)?.used ?? 0,
  );
  return { slotsUsed, slotsRemaining: Math.max(0, 2 - slotsUsed) };
}
