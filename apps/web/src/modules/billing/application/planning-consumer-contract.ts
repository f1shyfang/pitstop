import type { AppTx } from "@/lib/db";
import type {
  ServiceWorkspaceContext,
  ServiceWorkspaceSettlementContext,
} from "@/lib/jobs/service";

/** Immutable Planning facts bound to one configured Billing action and attempt. */
export type PlanningReservationRequest = Readonly<{
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptNumber: number;
  attemptFence: number;
  requestLeaseToken: string;
  requestLeaseExpiresAt: string;
  initiatorUserId: string;
  quoteInputs: Record<string, unknown>;
  requestInputHash: string;
  brandSnapshotHash: string | null;
  brandKnowledgeRevision: number | null;
  idempotencyKey: string;
}>;

export type PlanningReservation = Readonly<{
  operationId: string;
  workspaceId: string;
  requestId: string;
  attemptId: string;
  action: "planning.relay";
  catalogVersion: string;
  quoteId: string;
  inputHash: string;
  units: string;
  state: "reserved";
}>;

export type PlanningSettlementLocator = Readonly<{
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptFence: number;
  outboxId: string;
  outboxFence: number;
  outboxLeaseToken: string;
  reservationId: string;
}>;

/** Evidence returned only by Planning's persisted receipt verifier on this AppTx. */
export type VerifiedPlanningSettlementEvidence = Readonly<{
  authority: "planning_relay_receipt_v1";
  outcome:
    | "delivered"
    | "verified_not_dispatched"
    | "verified_terminal_no_delivery";
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptFence: number;
  outboxId: string;
  outboxFence: number;
  reservationId: string;
  operationId: string;
  quoteId: string;
  action: "planning.relay";
  catalogVersion: string;
  billingUnits: string;
  originalActorId: string;
  requestInputHash: string;
  billingInputHash: string;
  brandSnapshotHash: string | null;
  brandKnowledgeRevision: number | null;
  causalReceiptIds: readonly string[];
  receiptHashes: readonly string[];
  evidenceHash: string;
}>;

export type PlanningSettlementVerifier = (
  tx: AppTx,
  locator: PlanningSettlementLocator,
  principal: ServiceWorkspaceSettlementContext,
) => Promise<VerifiedPlanningSettlementEvidence>;

export type PlanningSettlementCommand = Readonly<{
  locator: PlanningSettlementLocator;
  operationId: string;
}>;

export type PlanningSettlementResult =
  | Readonly<{
      state: "captured" | "released";
      operationId: string;
      receiptId: string;
    }>
  | Readonly<{
      state: "retained";
      operationId: string;
      receiptId: null;
      reason: "unknown";
    }>;

/** Public Planning-specific Billing methods; all share the caller's transaction. */
export type PlanningBillingConsumer = Readonly<{
  reserveInTransaction(
    tx: AppTx,
    principal: ServiceWorkspaceContext,
    input: PlanningReservationRequest,
  ): Promise<PlanningReservation>;
  settleInTransaction(
    tx: AppTx,
    principal: ServiceWorkspaceSettlementContext,
    input: PlanningSettlementCommand,
  ): Promise<PlanningSettlementResult>;
}>;
