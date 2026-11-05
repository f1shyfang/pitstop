import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { GeneratedOutputIntent } from "./generated-output-quota";

/** The claim identifies the current worker; it is never terminal evidence itself. */
export type GeneratedOutputClaim = Readonly<{
  workspaceId: string;
  jobId: string;
  leaseToken: string;
  fence: number;
}>;

export type GeneratedOutputObjectProof = Readonly<{
  assetId: string;
  objectKey: string;
  objectVersion: string;
  checksumSha256: string;
  byteSize: string;
  writeReceiptId: string;
}>;

export type GeneratedOutputProviderProof = Readonly<{
  provider: string;
  providerJobId: string;
  clientReference: string;
  modelVersion: string;
  receiptId: string;
  receiptHash: string;
}>;

type TerminalBase = Readonly<{
  intent: GeneratedOutputIntent;
  claim: GeneratedOutputClaim;
  billingOperationId: string;
  receiptId: string;
  receiptHash: string;
  receiptFence: number;
  authority: "creative_generated_output_receipt_v1";
}>;

/** Returned only after Creative reloads and verifies its durable receipts. */
export type GeneratedOutputTerminalProof = TerminalBase &
  (
    | Readonly<{
        kind: "captured_output";
        provider: GeneratedOutputProviderProof;
        object: GeneratedOutputObjectProof;
      }>
    | Readonly<{
        kind: "terminal_no_output";
        provider: GeneratedOutputProviderProof;
        deletionReceiptIds: readonly string[];
      }>
    | Readonly<{
        kind: "never_dispatched";
        dispatchExclusionReceiptId: string;
      }>
    | Readonly<{
        kind: "deleted_output";
        provider: GeneratedOutputProviderProof;
        object: GeneratedOutputObjectProof;
        deletionReceiptIds: readonly string[];
      }>
  );

export interface GeneratedOutputTerminalEvidenceBinding {
  /**
   * Lock and verify current claim plus original job/credit/byte bindings. Capture
   * and release both require all PUT attempts quiescent. A successful capture
   * has exactly one surviving verified object; releases require dispatch
   * exclusion or authenticated terminal observation and confirmed deletion of
   * every successful write. Unknown attempts retain their holds.
   */
  lockTerminal(
    tx: AppTx,
    capability: ServiceCapability,
    claim: GeneratedOutputClaim,
    outcome: "capture" | "release",
  ): Promise<GeneratedOutputTerminalProof>;
  /** Project only the job byte-quota state; delivery and credits are finalized later on the same AppTx. */
  projectTerminal(
    tx: AppTx,
    proof: GeneratedOutputTerminalProof,
    state: "committed" | "released",
  ): Promise<void>;
}

export type GeneratedOutputSettlement = Readonly<{
  reservationId: string;
  jobId: string;
  workspaceId: string;
  state: "held" | "used" | "released";
  requestedBytes: string;
  actualBytes: string | null;
  receiptId: string;
}>;

export interface BillingGeneratedOutputTerminalQuota {
  /** Lock Identity/Pilot usage before Billing accounts and Creative evidence. */
  lockScopeInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    claim: GeneratedOutputClaim,
  ): Promise<void>;
  captureInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    claim: GeneratedOutputClaim,
  ): Promise<GeneratedOutputSettlement>;
  releaseInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    claim: GeneratedOutputClaim,
  ): Promise<GeneratedOutputSettlement>;
}
