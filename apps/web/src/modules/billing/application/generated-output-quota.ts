import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";

export type GeneratedOutputLocator = Readonly<{
  workspaceId: string;
  jobId: string;
}>;

/** Facts reloaded and locked from Creative's persisted job row. */
export type GeneratedOutputIntent = GeneratedOutputLocator &
  Readonly<{
    actorId: string;
    inputHash: string;
    operation: "image" | "video" | "persona_base";
    executionState: string;
    settlementState: string;
    reservationId: string | null;
    reservationKey: string | null;
    reservationBytes: string | null;
    quotaState: string;
  }>;

export interface GeneratedOutputEvidenceBinding {
  lockIntent(
    tx: AppTx,
    locator: GeneratedOutputLocator,
  ): Promise<GeneratedOutputIntent>;
  attachReservation(
    tx: AppTx,
    intent: GeneratedOutputIntent,
    reservationId: string,
    bytes: string,
  ): Promise<void>;
}

export type GeneratedOutputReservation = Readonly<{
  reservationId: string;
  workspaceId: string;
  jobId: string;
  requestedBytes: string;
  state: "held";
}>;

/**
 * Member-authorized reservation and lookup for one generated object on Pilot's
 * existing storage.bytes meter. Terminal settlement is intentionally a later
 * contract: current Creative jobs do not persist authoritative output/deletion
 * effect receipts or a monotonic lease fence.
 */
export interface BillingGeneratedOutputQuota {
  holdInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    locator: GeneratedOutputLocator,
  ): Promise<GeneratedOutputReservation>;
  lookupInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    locator: GeneratedOutputLocator,
  ): Promise<GeneratedOutputReservation | null>;
}
