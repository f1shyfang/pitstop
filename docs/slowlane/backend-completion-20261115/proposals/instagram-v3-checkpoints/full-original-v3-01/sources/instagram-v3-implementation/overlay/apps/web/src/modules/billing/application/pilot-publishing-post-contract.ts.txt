import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";

declare const preparedPost: unique symbol;
/** Locator view only. The factory retains transaction/principal identity privately. */
export type PreparedPilotPost = Readonly<{
  [preparedPost]: true;
  protocol:
    | "pilot_publishing_post_v1"
    | "pilot_publishing_post_v2"
    | "pilot_publishing_post_v3";
  operationId: string;
  reservationId: string;
  grantId: string;
  intentHash: string;
  policyHash: string;
}>;
export type PilotPostAdmission = Readonly<{
  operationId: string;
  jobId: string;
  placementId: string;
  revision: number;
  snapshotDigest: string;
  auditId: string;
}>;
export type PilotPostAdmissionScope = Readonly<{
  prepareInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    input: PilotPostAdmission,
  ): Promise<PreparedPilotPost>;
  commitInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PreparedPilotPost,
  ): Promise<void>;
}>;
export type PilotPublishingPostFactory = Readonly<{
  /** Reads real installed policy/grant/usage; never reserves a post. */
  requireAvailableInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
  ): Promise<void>;
  withAdmissionInTransaction<T>(
    tx: AppTx,
    current: WorkspaceContext,
    run: (scope: PilotPostAdmissionScope) => Promise<T>,
  ): Promise<T>;
  /** Original immutable operation/results, never substituted current membership. */
  settleOriginalInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    input: Readonly<{ operationId: string; outcomeId: string }>,
  ): Promise<void>;
}>;
