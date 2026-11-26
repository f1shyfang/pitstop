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

export const PILOT_CAPACITY_METERS = [
  "intelligence.competitors",
  "planning.campaigns",
  "advertising.campaigns",
  "publishing.connections",
  "storage.bytes",
] as const;
export type PilotCapacityMeter = (typeof PILOT_CAPACITY_METERS)[number];
export type PilotCapacityResourceKind =
  | "competitor"
  | "planning_campaign"
  | "advertising_campaign"
  | "publishing_connection"
  | "creative_media";
export type PilotOpeningReason =
  | "missing_source_binding"
  | "ambiguous_backing"
  | "missing_measurement"
  | "unconfirmed_deletion"
  | "legacy_quota_mismatch"
  | "inventory_limit_exceeded"
  | "reconciliation_required"
  | "missing_baseline";
export type PilotOpeningCollectorId =
  | "intelligence.competitors.v1"
  | "planning.campaigns.v1"
  | "advertising.campaigns.v1"
  | "publishing.connections.v1"
  | "creative.storage.v1";
export type PilotOpeningSourceKind =
  | "intelligence_competitor"
  | "planning_campaign"
  | "advertising_campaign"
  | "publishing_account"
  | "publishing_oauth_flow"
  | "creative_media"
  | "creative_media_effect"
  | "creative_job";
export type PilotOwnerDomainOperation =
  | "intelligence.competitor.create"
  | "intelligence.competitor.archive"
  | "intelligence.competitor.restore"
  | "planning.campaign.create"
  | "planning.campaign.archive"
  | "planning.campaign.restore"
  | "advertising.campaign.create"
  | "advertising.campaign.archive"
  | "advertising.campaign.restore";

export type PilotTotals =
  | Readonly<{
      state: "verified";
      used: string;
      held: string;
      knownUsedLowerBound: string;
      knownHeldLowerBound: string;
    }>
  | Readonly<{
      state: "unavailable";
      used: null;
      held: null;
      knownUsedLowerBound: string;
      knownHeldLowerBound: string;
      reason: PilotOpeningReason;
    }>;

export type PilotMeterSnapshot = Readonly<{
  limit: string;
  kind: "lifetime" | "capacity";
  totals: PilotTotals;
  openingHeaderId: string | null;
  openingSequence: string | null;
  mutationBindingReady: boolean;
  overLimit: boolean | null;
  remaining: string | null;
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

declare const preparedResearchBrand: unique symbol;
/** A locator view only; Billing privately verifies token identity and transaction lifetime. */
export type PilotPreparedResearchReservation = Readonly<{
  [preparedResearchBrand]: true;
  reservationId: string;
  grantId: string;
  workspaceId: string;
  operationId: string;
  jobId: string;
  policyHash: string;
  intentHash: string;
}>;
export type PilotResearchReservationInput = Readonly<{
  operationId: string;
  jobId: string;
  idempotencyKey: string;
  canonicalIntent: string;
}>;
export type PilotResearchPreparation =
  | Readonly<{ kind: "replay"; receipt: PilotReservationReceipt }>
  | Readonly<{ kind: "prepared"; prepared: PilotPreparedResearchReservation }>;
export interface PilotResearchAdmissionScope {
  prepareInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    input: PilotResearchReservationInput,
  ): Promise<PilotResearchPreparation>;
  commitInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    prepared: PilotPreparedResearchReservation,
  ): Promise<PilotReservationReceipt>;
}
export interface PilotResearchTerminalScope {
  settleInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    command: PilotEvidenceSettlementCommand,
  ): Promise<PilotSettlementReceipt>;
}
/** Internal research integration. Never binds itself into the default public runtime. */
export interface PilotResearchPorts {
  withAdmissionInTransaction<T>(
    tx: AppTx,
    owner: WorkspaceContext,
    run: (scope: PilotResearchAdmissionScope) => Promise<T>,
  ): Promise<T>;
  withTerminalInTransaction<T>(
    tx: AppTx,
    capability: ServiceCapability,
    locator: Readonly<{ reservationId: string; producerOperationId: string }>,
    run: (scope: PilotResearchTerminalScope) => Promise<T>,
  ): Promise<T>;
}

export type PilotEvidenceSettlementCommand = Readonly<{
  reservationId: string;
  producerOperationId: string;
  evidenceRevision: string;
}>;

export type PilotSettlementReceipt = Readonly<{
  state: PilotReservationState;
}>;

export type PilotOwnerCapacityCommand = Readonly<{
  allocationId: string;
  lifecycleGeneration: string;
  resourceId: string;
  expectedResourceVersion: number;
  domainOperation: PilotOwnerDomainOperation;
  requestKey: string;
}>;

export type PilotOwnerCapacityProof = Readonly<{
  producer: "intelligence" | "planning" | "advertising";
  meter:
    | "intelligence.competitors"
    | "planning.campaigns"
    | "advertising.campaigns";
  workspaceId: string;
  actorId: string;
  resourceId: string;
  grantId: string;
  allocationId: string;
  lifecycleGeneration: string;
  reservationId: string | null;
  openingManifestId: string | null;
  openingEntryOrdinal: number | null;
  backing: "opening_capacity" | "pilot_reservation";
  operationId: string;
  intentHash: string;
  domainOperation: PilotOwnerDomainOperation;
  domainRequestKey: string;
  domainRequestDigest: string;
  effect: "create" | "archive" | "restore";
  previousResourceVersion: number | null;
  currentResourceVersion: number;
  activeAfter: boolean;
  auditId: string;
  units: "1";
  evidenceRevision: string;
  resultHash: string;
}>;

export interface PilotOwnerCapacityVerifier {
  readonly producer: PilotOwnerCapacityProof["producer"];
  readonly meter: PilotOwnerCapacityProof["meter"];
  verifyCurrentResourceInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    command: PilotOwnerCapacityCommand,
  ): Promise<PilotOwnerCapacityProof>;
}

export type PilotFirstOwnerOperation =
  | "intelligence.competitor.create"
  | "intelligence.competitor.archive";
export type PilotOwnerPreparationInput = Readonly<{
  domainOperation: PilotFirstOwnerOperation;
  requestKey: string;
  canonicalIntent: string;
}>;
export type PilotPreparedOwnerCapacity = Readonly<{
  readonly [pilotPreparedOwnerCapacityBrand]: true;
}>;
export type PilotPreparedOwnerCapacityView = Readonly<{
  domainOperation: PilotFirstOwnerOperation;
  requestKey: string;
  requestDigest: string;
  grantId: string;
  allocationId: string;
  lifecycleGeneration: string;
  resourceId: string;
  operationId: string;
  reservationId: string | null;
  openingManifestId: string | null;
  openingEntryOrdinal: number | null;
  backing: "opening_capacity" | "pilot_reservation";
}>;
export type PilotOwnerPreparationResult =
  | Readonly<{ state: "prepared"; prepared: PilotPreparedOwnerCapacity }>
  | Readonly<{
      state: "replay";
      bindingId: string;
      resourceId: string;
      currentResourceVersion: number;
      active: boolean;
    }>
  | Readonly<{ state: "conflict"; reason: "digest_mismatch" }>
  | Readonly<{
      state: "blocked";
      reason: "scrubbed" | "capacity_exhausted";
    }>;
export type PilotIntelligenceCapacityEvidence = Readonly<{
  resourceId: string;
  currentResourceVersion: number;
  active: boolean;
  domainReceiptId: PilotIntelligenceReceiptLocator;
}>;
export type PilotSealedOwnerCapacityProof = Readonly<{
  readonly [pilotSealedOwnerCapacityProofBrand]: true;
}>;
export type PilotOwnerCapacityRegistry = Partial<
  Readonly<Record<PilotOwnerCapacityMeter, PilotOwnerCapacityVerifier>>
>;

declare const pilotOpeningPermitBrand: unique symbol;
declare const pilotCompetitorRecoveryPermitBrand: unique symbol;
declare const pilotOpeningCursorBrand: unique symbol;
declare const pilotOpeningBackingBrand: unique symbol;
declare const pilotOpeningCompletionBrand: unique symbol;
declare const pilotPreparedOwnerCapacityBrand: unique symbol;
declare const pilotSealedOwnerCapacityProofBrand: unique symbol;
declare const pilotIntelligenceReceiptLocatorBrand: unique symbol;
export type PilotOpeningResource = Readonly<{
  kind: PilotCapacityResourceKind;
  id: string;
}>;
export type PilotOpeningEntry = Readonly<{
  ordinal: number;
  sourceKind: PilotOpeningSourceKind;
  sourceId: string;
  sourceFingerprint: string;
  sourceVersion: string;
  backingHash: string;
  knownUsedLowerBound: string;
  knownHeldLowerBound: string;
  backingProvenance: PilotOpeningBackingProvenance;
}> &
  (
    | Readonly<{
        classification: "used" | "held" | "released";
        resource: PilotOpeningResource;
        quantity: string;
        knownLowerBound: string;
      }>
    | Readonly<{
        classification: "unresolved";
        resource: PilotOpeningResource | null;
        quantity: null;
        knownLowerBound: string;
      }>
  );
export type PilotOpeningScanPermit = Readonly<{
  readonly [pilotOpeningPermitBrand]: true;
  protocol: "mvp-opening-v1";
  scanRunId: string;
  workspaceId: string;
  grantId: string;
  headerId: string;
  headerSequence: string;
  cutoverAt: string;
  policyHash: string;
  collectorId: PilotOpeningCollectorId;
  collectorSourceHash: string;
  meter: PilotCapacityMeter;
  pageSize: 200;
  maximumEntries: 10000;
}>;
export type PilotOpeningCursor = string & {
  readonly [pilotOpeningCursorBrand]: true;
};
export type PilotOpeningCursorState = Readonly<{
  protocol: "mvp-opening-cursor-v1";
  scanRunId: string;
  workspaceId: string;
  grantId: string;
  headerId: string;
  meter: PilotCapacityMeter;
  collectorId: PilotOpeningCollectorId;
  collectorSourceHash: string;
  sourceStage: PilotOpeningSourceKind;
  lastSourceId: string | null;
  emitted: number;
}>;
export type PilotOpeningPage = Readonly<{
  sourceStage: PilotOpeningSourceKind;
  sourceExhausted: boolean;
  entries: readonly PilotOpeningEntry[];
  nextCursor: PilotOpeningCursor | null;
}>;
/** Source-owned, bounded query output. B1 alone adds provenance, cursors and completion seals. */
export type PilotOpeningSourceObservation = Readonly<{
  sourceKind: PilotOpeningSourceKind;
  sourceId: string;
  sourceFingerprint: string;
  sourceVersion: string;
  resource: PilotOpeningResource | null;
  classification: "used" | "held" | "released" | "unresolved";
  quantity: string | null;
  knownUsedLowerBound: string;
  knownHeldLowerBound: string;
  domainReceiptId: PilotIntelligenceReceiptLocator | null;
}>;
export type PilotOpeningSourcePage = Readonly<{
  sourceStage: PilotOpeningSourceKind;
  sourceExhausted: boolean;
  entries: readonly PilotOpeningSourceObservation[];
}>;
export type PilotOpeningStageManifest = Readonly<{
  sourceKind: PilotOpeningSourceKind;
  entryCount: number;
  firstSourceId: string | null;
  lastSourceId: string | null;
  exhausted: boolean;
}>;
export type PilotOpeningScanCompletion = Readonly<{
  readonly [pilotOpeningCompletionBrand]: true;
}>;
export type PilotOpeningMeterResult = Readonly<{
  protocol: "mvp-opening-v1";
  inventoryOnly: true;
  scanRunId: string;
  headerId: string;
  workspaceId: string;
  grantId: string;
  meter: PilotCapacityMeter;
  collectorId: PilotOpeningCollectorId;
  collectorSourceHash: string;
  cutoverAt: string;
  totals: PilotTotals;
  entries: readonly PilotOpeningEntry[];
  entryCount: number;
  entryHash: string;
  sourceSummaryHash: string;
  stageManifest: readonly PilotOpeningStageManifest[];
  scanCompletion: PilotOpeningScanCompletion;
}>;

export type PilotOpeningBackingProvenance = Readonly<{
  protocol: "mvp-opening-backing-v1";
  kind:
    | "precutover_inventory"
    | "current_inventory"
    | "opening_allocation"
    | "pilot_allocation"
    | "unavailable";
  reason: PilotOpeningReason | null;
  allocationId: string | null;
  generation: string | null;
  reservationId: string | null;
  reservationOperationId: string | null;
  reservationLineVersion: string | null;
  openingHeaderId: string | null;
  openingEntryOrdinal: string | null;
  openingAuditId: string | null;
  currentEffectId: string | null;
  effectOperationId: string | null;
  effectAuditId: string | null;
  requestBindingId: string | null;
  domainReceiptId: string | null;
  domainOperationId: string | null;
  domainAuditId: string | null;
  resourceVersion: string | null;
  backingState: "held" | "used" | "released" | null;
  backingQuantity: string | null;
}>;
export type PilotOpeningBackingProbe = Readonly<{
  sourceKind: PilotOpeningSourceKind;
  sourceId: string;
  resource: PilotOpeningResource | null;
  domainReceiptId: PilotIntelligenceReceiptLocator | null;
}>;
export type PilotIntelligenceReceiptReference = Readonly<{
  workspaceId: string;
  actorId: string;
  operation: "competitor.create" | "competitor.archive";
  key: string;
}>;
export type PilotIntelligenceReceiptLocator = string & {
  readonly [pilotIntelligenceReceiptLocatorBrand]: true;
};
export type PilotOpeningBacking = Readonly<{
  readonly [pilotOpeningBackingBrand]: true;
  disposition: PilotOpeningBackingProvenance["kind"];
  provenance: PilotOpeningBackingProvenance;
}>;
export interface PilotOpeningBackingReader {
  readInTransaction(
    tx: AppTx,
    permit: PilotOpeningScanPermit,
    probe: PilotOpeningBackingProbe,
  ): Promise<PilotOpeningBacking>;
}
export interface PilotOpeningCollector {
  readonly id: PilotOpeningCollectorId;
  readonly meter: PilotCapacityMeter;
  /** Static raw-source SHA256 supplied by the trusted server binding composition. */
  readonly sourceHash: string;
  readPageInTransaction(
    tx: AppTx,
    permit: PilotOpeningScanPermit,
    stage: PilotOpeningSourceKind,
    afterSourceId: string | null,
    limit: 200,
  ): Promise<PilotOpeningSourcePage>;
  collectInTransaction(
    tx: AppTx,
    permit: PilotOpeningScanPermit,
  ): Promise<PilotOpeningMeterResult>;
}
export type PilotOpeningCollectorRegistry = Readonly<
  Record<PilotCapacityMeter, PilotOpeningCollector>
>;

/** A server-owned one-shot mutation; callers cannot choose inventory or accounting facts. */
export type PilotCompetitorRecoveryCommand = Readonly<{
  operationId: string;
  disclosureVersion: "current-competitor-capacity-v1";
}>;
export type PilotCompetitorRecoveryReceipt = Readonly<{
  evidenceId: string;
  workspaceId: string;
  grantId: string;
  observedAt: string;
  activeCompetitors: string;
  archivedCompetitors: string;
}>;
export type PilotCompetitorRecoveryResult = Readonly<{
  delivery: "accepted" | "replayed";
  receipt: PilotCompetitorRecoveryReceipt;
}>;

/** Internal, opaque authority minted by Billing and bound to one live AppTx. */
export type PilotCompetitorRecoveryPermit = Readonly<{
  readonly [pilotCompetitorRecoveryPermitBrand]: true;
  protocol: "mvp-current-competitor-v1";
  scanRunId: string;
  workspaceId: string;
  grantId: string;
  headerId: string;
  headerSequence: string;
  cutoverAt: string;
  observedAt: string;
  operationId: string;
  collectorId: "intelligence.competitors.current.v1";
  collectorSourceHash: string;
  meter: "intelligence.competitors";
  pageSize: 200;
  maximumEntries: 10000;
}>;
export type PilotCompetitorRecoveryObservation = Readonly<{
  sourceId: string;
  sourceVersion: string;
  sourceFingerprint: string;
  classification: "used" | "released";
  quantity: "1";
}>;
export type PilotCompetitorRecoveryPage = Readonly<{
  entries: readonly PilotCompetitorRecoveryObservation[];
  sourceExhausted: boolean;
}>;
/** Intelligence owns the read; Billing owns permit issuance, validation and accounting. */
export interface PilotCompetitorRecoverySource {
  readonly id: "intelligence.competitors.current.v1";
  readonly sourceHash: string;
  readPageInTransaction(
    tx: AppTx,
    permit: PilotCompetitorRecoveryPermit,
    afterSourceId: string | null,
    limit: 200,
  ): Promise<PilotCompetitorRecoveryPage>;
}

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

  /** Explicit current-owner recovery of one existing grant's competitor baseline. */
  recoverPilotCompetitorCapacityInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    command: PilotCompetitorRecoveryCommand,
  ): Promise<PilotCompetitorRecoveryResult>;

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

/** Reserved type-only future contract for Intelligence create/archive; no executable factory or default binding exists. */
export interface PilotFirstOwnerCapacityPorts {
  prepareOwnerCapacityInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    input: PilotOwnerPreparationInput,
  ): Promise<PilotOwnerPreparationResult>;
  inspectPreparedOwnerCapacityInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PilotPreparedOwnerCapacity,
  ): PilotPreparedOwnerCapacityView;
  verifyPreparedOwnerCapacityInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PilotPreparedOwnerCapacity,
    evidence: PilotIntelligenceCapacityEvidence,
    actualAuditId: string,
  ): Promise<PilotSealedOwnerCapacityProof>;
  commitPilotOwnerCapacityInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PilotPreparedOwnerCapacity,
    proof: PilotSealedOwnerCapacityProof,
  ): Promise<Readonly<{ state: "captured" }>>;
  releasePilotOwnerCapacityInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PilotPreparedOwnerCapacity,
    proof: PilotSealedOwnerCapacityProof,
  ): Promise<Readonly<{ state: "released" }>>;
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
