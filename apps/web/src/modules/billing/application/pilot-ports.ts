import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { UserId } from "@/modules/identity/domain/ids";
import type { PilotSettlementLine } from "../domain/pilot-accounting";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
  type PilotMeter,
  type PilotOwnerCapacityMeter,
  type PilotProducer,
} from "../domain/pilot-policy";
import type { PilotEnrollmentLock } from "./pilot-enrollment-lock";

export type PilotGrantState = "active" | "revoked";
export type PilotReservationState =
  | "held"
  | "partial"
  | "captured"
  | "released";
export type PilotSupplierPurchaseCapability = Readonly<{
  state: "deferred";
  reason: "supplier_purchasing_deferred";
}>;
export type PilotProvisioningSummary = Readonly<{
  supplierPurchase: PilotSupplierPurchaseCapability;
  existingAccountSetupMeter: "publishing.connections";
}>;
export type { PilotOwnerCapacityMeter };

export type PilotMeterSnapshot = Readonly<{
  limit: string;
  used: string;
  held: string;
}>;

/** Read model only. It carries no entitlement or mutation authority by itself. */
export type PilotDecision = Readonly<{
  grantId: string;
  policyVersion: typeof PILOT_POLICY_VERSION;
  policyHash: string;
  state: PilotGrantState;
  meters: Readonly<Record<PilotMeter, PilotMeterSnapshot>>;
  provisioning: PilotProvisioningSummary;
}>;

/** Permanent v1 tombstone: transfer, revoke, delete, or account changes never free a slot. */
export type PilotActorSlot = Readonly<{
  issuerActorId: UserId;
  policyVersion: typeof PILOT_POLICY_VERSION;
  workspaceId: string;
  grantId: string;
  slotOrdinal: 1 | 2;
}>;

export type PilotWorkspaceGrantSource = Readonly<{
  operationId: string;
  source: "workspace_create" | "owner_enrollment";
}>;

export type PilotReservationLineRequest = Readonly<{
  meter: PilotMeter;
  units: string;
}>;

export type PilotReservationCommand = Readonly<{
  operationId: string;
  producer: PilotProducer;
  jobOrResourceId: string;
  idempotencyKey: string;
  /** Producer-validated canonical JSON, UTF-8 bounded to 32 KiB. */
  canonicalIntent: string;
  lines: readonly PilotReservationLineRequest[];
}>;

export type PilotReservationReceipt = Readonly<{
  reservationId: string;
  state: PilotReservationState;
  policyHash: string;
  intentHash: string;
}>;

export type PilotEvidenceSettlementCommand = Readonly<{
  reservationId: string;
  producerOperationId: string;
  evidenceRevision: string;
}>;

export type PilotSettlementReceipt = Readonly<{
  state: PilotReservationState;
}>;

export type PilotOwnerCapacityCommand = Readonly<{
  reservationId: string;
  resourceId: string;
  expectedResourceVersion: number;
}>;

export type PilotOwnerConnectionCommand = Readonly<{
  reservationId: string;
  operationId: string;
  expectedVersion: number;
}>;

export type PilotReadSummary = Readonly<{
  policyVersion: typeof PILOT_POLICY_VERSION;
  policyHash: string;
  state: PilotGrantState;
  meters: Readonly<Record<PilotMeter, PilotMeterSnapshot>>;
  provisioning: PilotProvisioningSummary;
}>;

/**
 * Producer contract only. Every method receives the caller-owned Identity AppTx; these
 * declarations deliberately have no implementation or default-success adapter.
 *
 * Implementations must follow the reviewed acquisition order:
 * explicit same-transaction Actor-first enrollment lock for enroll/create -> workspace UUID
 * locks -> grant -> all
 * usage rows in stable meter order -> producer job/resource/result rows -> reservation
 * family/line rows -> audit/outbox. Scope discovery may read immutable IDs only and grants
 * no authority. Re-read mutable proof after locks. Provider effects stay outside AppTx.
 * Pure arithmetic and this TypeScript contract are not authorization: persisted membership,
 * grant, capability, producer evidence and resource lifecycle must be verified under locks.
 */
export interface PilotPorts {
  getPilotAccessInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
  ): Promise<PilotDecision>;

  /** Called by atomic creation/enrollment after the module-issued Actor-first lock witness. */
  grantPilotWorkspaceInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    source: PilotWorkspaceGrantSource,
    enrollmentLock: PilotEnrollmentLock,
  ): Promise<PilotDecision>;

  /**
   * Revalidates current membership/grant and the closed producer map under the supplied tx.
   * Existing-account setup reached from Provisioning delegates to Publishing's shared
   * publishing.connections allocation; this producer registry has no Provisioning producer.
   */
  reservePilotActionInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    command: PilotReservationCommand,
  ): Promise<PilotReservationReceipt>;

  /**
   * The caller supplies no units or outcome. A registered producer verifier reloads persisted
   * evidence, current monotonic version/fence and original reservation binding in this tx.
   */
  settlePilotActionInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    command: PilotEvidenceSettlementCommand,
  ): Promise<PilotSettlementReceipt>;

  /**
   * Current-owner OAuth completion uses Publishing's persisted result/audit/CAS proof.
   * Provisioning entry points share the same Publishing connection identity and capacity.
   */
  settlePilotOwnerConnectionInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    command: PilotOwnerConnectionCommand,
  ): Promise<Readonly<{ state: "captured" | "released" }>>;

  /** Synchronous Planning/Advertising/Intelligence resource create + quota + audit. */
  commitPilotOwnerCapacityInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    command: PilotOwnerCapacityCommand,
  ): Promise<Readonly<{ state: "captured" }>>;

  /** Synchronous verified archive/delete; only a capacity meter may release used units. */
  releasePilotOwnerCapacityInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    command: PilotOwnerCapacityCommand,
  ): Promise<Readonly<{ state: "released" }>>;

  /** Genuine service verifier for persisted terminal cleanup of capacity resources. */
  releasePilotServiceCapacityInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    command: PilotEvidenceSettlementCommand,
  ): Promise<Readonly<{ state: "released" }>>;

  /** Read-only authorized summary; never enrolls, initializes, or changes quota state. */
  readPilotUsageInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
  ): Promise<PilotReadSummary>;
}

/** Contract-level pin to make accidental dependency drift visible to consumers. */
export const PILOT_PORT_POLICY_PIN = Object.freeze({
  version: PILOT_POLICY_VERSION,
  hash: PILOT_POLICY_HASH,
});

/** The verifier result is internal producer evidence, never an API request shape. */
export type PilotVerifiedSettlementLine = PilotSettlementLine &
  Readonly<{
    approvedGrowth: string;
    producerVersion: number;
    evidenceRevision: string;
    resultHash: string;
  }>;

export type PilotProducerEvidenceCommand = PilotEvidenceSettlementCommand;
export type PilotVerifiedProducerSettlement = Readonly<{
  producer: PilotProducer;
  producerOperationId: string;
  lines: readonly PilotVerifiedSettlementLine[];
}>;

/**
 * Each implementation is registered by producer on the server. It must reload the persisted
 * operation/provider/resource facts and authoritative monotonic fence in this AppTx; this
 * verifier result is evidence input to pure accounting, not evidence supplied by the caller.
 */
export interface PilotProducerEvidenceVerifier {
  readonly producer: PilotProducer;
  verifyPersistedEvidenceInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    command: PilotProducerEvidenceCommand,
  ): Promise<PilotVerifiedProducerSettlement>;
}

export type PilotProducerEvidenceRegistry = Readonly<
  Record<PilotProducer, PilotProducerEvidenceVerifier>
>;
