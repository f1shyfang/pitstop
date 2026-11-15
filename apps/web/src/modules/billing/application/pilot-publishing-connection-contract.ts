import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";

declare const preparedConnection: unique symbol;
declare const verifiedConnection: unique symbol;
declare const lockedConnectionScope: unique symbol;
declare const terminalConnectionScope: unique symbol;
declare const connectionOpeningPermit: unique symbol;

export type PilotConnectionMode = "connect" | "refresh" | "restore";
export type PilotConnectionProvider =
  | "tiktok"
  | "instagram"
  | "youtube"
  | "linkedin";
export type PilotConnectionStart = Readonly<{
  operationId: string;
  flowId: string;
  requestKey: string;
  requestDigest: string;
  provider: PilotConnectionProvider;
  sessionBindingHash: string;
  sessionBindingKeyId: string;
}> &
  (
    | Readonly<{ mode: "connect"; connectionId: string }>
    | Readonly<{
        mode: "refresh" | "restore";
        connectionId: string;
        expectedAccountRevision: string;
      }>
  );

/** A locator view is never sufficient authorization. The factory owns all units,
 * policy identity and accounting state; clients cannot choose any of these facts. */
export type PilotConnectionBinding = Readonly<{
  protocol: "pilot_publishing_connection_v1";
  workspaceId: string;
  originalActorId: string;
  operationId: string;
  flowId: string;
  connectionId: string;
  grantId: string;
  allocationId: string;
  generation: string;
  reservationId: string | null;
  accountRevisionAtStart: string | null;
  mode: PilotConnectionMode;
  policyHash: string;
  intentHash: string;
  requestDigest: string;
}>;
export type PreparedPilotConnection = Readonly<{ [preparedConnection]: true }>;
export type VerifiedPilotConnection = Readonly<{ [verifiedConnection]: true }>;
export type PilotConnectionPreparation =
  | Readonly<{
      state: "prepared";
      prepared: PreparedPilotConnection;
      binding: PilotConnectionBinding;
    }>
  | Readonly<{
      state: "replayed";
      binding: PilotConnectionBinding;
      resultId: string | null;
    }>
  | Readonly<{
      state: "blocked";
      reason: "unavailable_baseline" | "exhausted" | "revoked";
    }>;
export type PilotConnectionResultLocator = Readonly<{
  workspaceId: string;
  connectionId: string;
  resultId: string;
  expectedAllocationGeneration: string;
}>;
export type PilotConnectionReceipt = Readonly<{
  resultId: string | null;
  allocationId: string;
  generation: string;
  state: "held" | "used" | "released";
  replayed: boolean;
}>;
export type PilotConnectionAccountBinding = Readonly<{
  workspaceId: string;
  connectionId: string;
  grantId: string;
  allocationId: string;
  generation: string;
  reservationId: string | null;
  intentHash: string;
  policyHash: string;
  accountRevision: string;
}>;

export interface PilotConnectionOwnerScope {
  readonly [lockedConnectionScope]: true;
  readAccountBindingInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    connectionId: string,
  ): Promise<PilotConnectionAccountBinding | null>;
  prepareStartInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    input: PilotConnectionStart,
  ): Promise<PilotConnectionPreparation>;
  /** Reloads the exact persisted flow, same session, original binding and real
   * audit after the producer writes; no declaration/authority string is proof. */
  verifyStartInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PreparedPilotConnection,
    actualAuditId: string,
  ): Promise<VerifiedPilotConnection>;
  commitStartInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PreparedPilotConnection,
    proof: VerifiedPilotConnection,
  ): Promise<PilotConnectionReceipt>;
  verifyResultInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    locator: PilotConnectionResultLocator,
  ): Promise<VerifiedPilotConnection>;
  applyResultInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    proof: VerifiedPilotConnection,
  ): Promise<PilotConnectionReceipt>;
}
export interface PilotConnectionTerminalScope {
  readonly [terminalConnectionScope]: true;
  /** Cleanup may only consume original persisted fail/refresh-failed OAuth facts. It cannot
   * start OAuth, attach/refresh credentials, read/export tokens or grow capacity. */
  verifyCleanupInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    locator: PilotConnectionResultLocator,
  ): Promise<VerifiedPilotConnection>;
  applyCleanupInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    proof: VerifiedPilotConnection,
  ): Promise<PilotConnectionReceipt>;
}
export type PilotConnectionOpeningSummary = Readonly<{
  snapshotSequence: string | null;
  knownUsedLowerBound: string;
  knownHeldLowerBound: string;
}> &
  (
    | Readonly<{ state: "verified"; used: string; held: string; reason: null }>
    | Readonly<{
        state: "unavailable";
        used: null;
        held: null;
        reason:
          | "missing_source_binding"
          | "ambiguous_backing"
          | "legacy_quota_mismatch"
          | "inventory_limit_exceeded"
          | "reconciliation_required";
      }>
  );
export type PilotConnectionOpeningPermit = Readonly<{
  [connectionOpeningPermit]: true;
  workspaceId: string;
  grantId: string;
  snapshotSequence: string;
  collectorSourceSha256: string;
  pageSize: 200;
  maximumEntries: 10000;
}>;
export type PilotConnectionInventoryObservation = Readonly<{
  sourceId: string;
  sourceRevision: string;
  sourceFingerprint: string;
  canonicalConnectionId: string;
}> &
  (
    | Readonly<{
        classification: "used";
        source: "publishing_account";
        quantity: "1";
      }>
    | Readonly<{
        classification: "held";
        source: "publishing_oauth_flow";
        quantity: "1";
      }>
    | Readonly<{
        classification: "represented";
        source: "publishing_oauth_flow";
        representedByAccountId: string;
        quantity: "0";
      }>
    | Readonly<{
        classification: "released";
        source: "publishing_account" | "publishing_oauth_flow";
        closureResultId: string;
        quantity: "0";
      }>
    | Readonly<{
        classification: "unresolved";
        source: "publishing_account" | "publishing_oauth_flow";
        knownUsedLowerBound: "0" | "1";
        knownHeldLowerBound: "0" | "1";
        reason:
          | "ambiguous_backing"
          | "legacy_quota_mismatch"
          | "reconciliation_required";
      }>
  );
/** Registered, read-only producer source. Same AppTx/permit identity is verified
 * by Billing; pages cannot omit expired/unknown OAuth or duplicate complete flows. */
export interface PilotPublishingConnectionOpeningSource {
  readonly id: "publishing.connections.current.v1";
  readonly sourceSha256: string;
  readPageInTransaction(
    tx: AppTx,
    permit: PilotConnectionOpeningPermit,
    stage: "publishing_account" | "publishing_oauth_flow",
    afterSourceId: string | null,
    limit: 200,
  ): Promise<
    Readonly<{
      entries: readonly PilotConnectionInventoryObservation[];
      exhausted: boolean;
    }>
  >;
}
/** Concrete implementation follows schema-unit review. This contract grants no
 * authority and is not a default-success adapter for the commercial BillingPort. */
export interface PilotPublishingConnectionFactory {
  withOwnerInTransaction<T>(
    tx: AppTx,
    current: WorkspaceContext,
    run: (scope: PilotConnectionOwnerScope) => Promise<T>,
  ): Promise<T>;
  withOriginalTerminalInTransaction<T>(
    tx: AppTx,
    capability: ServiceCapability,
    original: PilotConnectionBinding,
    run: (scope: PilotConnectionTerminalScope) => Promise<T>,
  ): Promise<T>;
  readOpeningInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
  ): Promise<PilotConnectionOpeningSummary>;
  /** Explicit current-owner request; never called from a read, grant replay or
   * connect automatically. Preserves old snapshot, grant and original backing. */
  recoverOpeningInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    input: {
      operationId: string;
      expectedSnapshotSequence: string;
      disclosureVersion: "current-publishing-connections-v1";
    },
  ): Promise<PilotConnectionOpeningSummary>;
}
