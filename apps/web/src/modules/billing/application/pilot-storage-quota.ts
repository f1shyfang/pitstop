import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { MediaQuotaReservation } from "./media-quota";

export type PilotStorageLocator = Readonly<{
  workspaceId: string;
  mediaId: string;
}>;
export type PilotStorageRecoveryLocator = PilotStorageLocator &
  Readonly<{ leaseToken: string; fenceVersion: number }>;
export type PilotStorageDeletionLocator = PilotStorageLocator &
  Readonly<{
    effectId: string;
    leaseToken: string;
    fenceVersion: number;
  }>;
export type PilotStorageIntent = PilotStorageLocator &
  Readonly<{
    actorId: string;
    status: string;
    uploadState: string;
    quotaState: string;
    declaredBytes: string;
    reservationId: string | null;
    quotaLedgerFamily: "legacy" | "pilot" | null;
    bindingHash: string;
  }>;
export type PilotStorageVerified = PilotStorageIntent &
  Readonly<{
    actualBytes: string;
    objectVersion: string;
    checksumSha256: string;
    evidenceId: string;
  }>;
export type PilotStorageDeleted = PilotStorageIntent &
  PilotStorageDeletionLocator &
  Readonly<{
    evidenceId: string;
    providerRequestId: string;
    objectKey: string;
    objectVersion: string | null;
    multipartUploadId: string | null;
  }>;

/** Server-owned persisted facts, loaded only after Billing's complete quota lock prefix. */
export interface PilotStorageEvidenceBinding {
  lockIntent(
    tx: AppTx,
    locator: PilotStorageLocator,
  ): Promise<PilotStorageIntent>;
  lockVerified(
    tx: AppTx,
    locator: PilotStorageLocator,
  ): Promise<PilotStorageVerified>;
  lockDeleted(
    tx: AppTx,
    locator: PilotStorageDeletionLocator,
    capability: ServiceCapability,
  ): Promise<PilotStorageDeleted>;
  fenceCaptureRecovery(
    tx: AppTx,
    capability: ServiceCapability,
    locator: PilotStorageRecoveryLocator,
  ): Promise<void>;
  attachReservation(
    tx: AppTx,
    intent: PilotStorageIntent,
    reservationId: string,
  ): Promise<void>;
  auditAndFenceDeleted(
    tx: AppTx,
    facts: PilotStorageDeleted,
    capability: ServiceCapability,
  ): Promise<void>;
}
export interface BillingPilotStorageQuota {
  hold(
    tx: AppTx,
    context: WorkspaceContext,
    locator: PilotStorageLocator,
  ): Promise<{ id: string }>;
  captureRecovery(
    tx: AppTx,
    capability: ServiceCapability,
    locator: PilotStorageRecoveryLocator,
  ): Promise<void>;
  capture(
    tx: AppTx,
    context: WorkspaceContext,
    locator: PilotStorageLocator,
  ): Promise<void>;
  lookup(
    tx: AppTx,
    context: WorkspaceContext,
    locator: PilotStorageLocator,
  ): Promise<MediaQuotaReservation | null>;
  lookupRecovery(
    tx: AppTx,
    capability: ServiceCapability,
    locator: PilotStorageLocator,
  ): Promise<MediaQuotaReservation | null>;
  reconcileDeleted(
    tx: AppTx,
    capability: ServiceCapability,
    locator: PilotStorageDeletionLocator,
  ): Promise<void>;
}
