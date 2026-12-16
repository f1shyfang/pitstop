import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { GeneratedOutputClaim } from "./generated-output-terminal";

export type PilotCreativeAction = "creative.static" | "creative.video";
export type PilotCreativeOperation = "image" | "persona_base" | "video";

export type GenerationFundingSelection =
  | Readonly<{ protocol: "credit_v1" }>
  | Readonly<{
      protocol: "pilot_creative_v1";
      grantId: string;
      policyVersion: "mvp-free-pilot-v1";
      policyHash: string;
      action: PilotCreativeAction;
      units: "1";
    }>;

export type GenerationFundingQuote =
  | Readonly<{
      protocol: "credit_v1";
      billingQuoteId: string;
      price: Record<string, unknown>;
      expiresAt: Date;
    }>
  | Readonly<{
      protocol: "pilot_creative_v1";
      funding: Extract<
        GenerationFundingSelection,
        { protocol: "pilot_creative_v1" }
      >;
      price: Readonly<{
        kind: "included";
        action: PilotCreativeAction;
        units: "1";
      }>;
      expiresAt: Date;
    }>;

declare const preparedAction: unique symbol;
export type PreparedPilotCreativeAction = Readonly<{
  [preparedAction]: true;
  operationId: string;
  reservationId: string;
}>;

export type PilotCreativeApprovalLocator = Readonly<{
  quoteId: string;
  jobId: string;
  auditId: string;
}>;

export interface PilotCreativeActionScope {
  /** Original record read only; the factory reloads the actual immutable producer binding. */
  lookupExistingReplayInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    input: Readonly<{ quoteId: string; idempotencyKey: string }>,
  ): Promise<Readonly<{ jobId: string; state: string; reused: true }> | null>;
  prepareInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    locator: PilotCreativeApprovalLocator,
  ): Promise<PreparedPilotCreativeAction>;
  commitInTransaction(
    tx: AppTx,
    current: WorkspaceContext,
    prepared: PreparedPilotCreativeAction,
  ): Promise<void>;
}

export interface PilotCreativeActionFactory {
  withAdmissionInTransaction<T>(
    tx: AppTx,
    current: WorkspaceContext,
    run: (scope: PilotCreativeActionScope) => Promise<T>,
  ): Promise<T>;
  settleOriginalInTransaction(
    tx: AppTx,
    capability: import("@/lib/jobs/service").ServiceCapability,
    claim: GeneratedOutputClaim,
  ): Promise<void>;
}
