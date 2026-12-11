import type {
  Context,
  Draft,
  Fact,
  GenerationFingerprint,
  JobState,
  Mode,
  Slot,
  ValidationIdentity,
  ValidationResult,
} from "../domain/model";
import type { providerContext, reviewContext } from "../domain/policies";
export type ProviderContext = ReturnType<typeof providerContext>;
export type ReviewContext = ReturnType<typeof reviewContext>;

export interface Clock {
  now(): Date;
}
export interface IdSource {
  next(): string;
}
export type Scope = Readonly<{ workspaceId: string; actorId: string }>;
export type ProviderEvidence = Readonly<{
  requestKey: string;
  providerRequestId?: string;
  modelVersion: string;
  settingsVersion: string;
  safeCode?: string;
}>;
export type ProviderFailure = Readonly<{
  kind: "transient" | "unknown" | "terminal" | "conflict";
  safeCode: string;
  evidence?: ProviderEvidence;
}>;
export type ProviderOutcome<T> =
  | { ok: true; value: T; evidence: ProviderEvidence }
  | { ok: false; failure: ProviderFailure };
export interface GenerationProvider {
  generate(input: {
    context: ProviderContext;
    mode: Mode;
    slots: readonly Slot[];
    precedingTexts: readonly string[];
    promptVersion: string;
    schemaVersion: string;
    attemptKey: string;
    deadline: Date;
    signal: AbortSignal;
  }): Promise<
    ProviderOutcome<{
      candidates: readonly {
        slot: Slot;
        text: string;
        factIds: readonly string[];
      }[];
      conflicts: readonly {
        id: string;
        factIds: readonly string[];
        reason: string;
      }[];
    }>
  >;
  reconcile(
    evidence: ProviderEvidence,
  ): Promise<"pending" | "absent" | "completed" | "unknown">;
  cancel(evidence: ProviderEvidence): Promise<void>;
}
export interface SemanticReviewer {
  review(input: {
    context: ReviewContext;
    confirmedFacts: readonly Fact[];
    text?: string;
    precedingTexts: readonly string[];
    validatorVersion: string;
    attemptKey: string;
    deadline: Date;
    signal: AbortSignal;
  }): Promise<
    ProviderOutcome<{
      conflicts: readonly {
        id: string;
        factIds: readonly string[];
        reason: string;
      }[];
      findings: ValidationResult["findings"];
      mappings: ValidationResult["mappings"];
    }>
  >;
  reconcile(
    evidence: ProviderEvidence,
  ): Promise<"pending" | "absent" | "completed" | "unknown">;
}
export type GenerationQuote = Readonly<{
  quoteId: string;
  token: string;
  workspaceId: string;
  mode: Mode;
  operation: "whole_set" | "slot";
  amount: string;
  policyVersion: string;
  expiresAt: Date;
  entitled: boolean;
}>;
export type Obligation = Readonly<{
  id: string;
  generationRequestId: string;
  workspaceId: string;
  quoteId: string;
  reservationId: string;
  quotedAmount: string;
  policyVersion: string;
  publication: "unpublished" | "published";
  discardReason: string | null;
  fence: number;
}>;
/** Bound to the real Billing authority using the supplied transaction, never a local ledger. */
export interface BillingPort<Tx> {
  quote(
    tx: Tx,
    scope: Scope,
    mode: Mode,
    operation: "whole_set" | "slot",
  ): Promise<GenerationQuote>;
  readQuote(tx: Tx, scope: Scope, token: string): Promise<GenerationQuote>;
  reserve(
    tx: Tx,
    scope: Scope,
    quote: GenerationQuote,
    requestId: string,
    commandKey: string,
  ): Promise<Obligation>;
  settle(
    tx: Tx,
    obligation: Obligation,
    commandKey: string,
  ): Promise<"debited" | "unknown">;
  release(
    tx: Tx,
    obligation: Obligation,
    commandKey: string,
  ): Promise<"released" | "unknown">;
  reverse(
    tx: Tx,
    obligation: Obligation,
    commandKey: string,
  ): Promise<"reversed" | "unknown">;
  reconcile(
    tx: Tx,
    obligation: Obligation,
    commandKey: string,
  ): Promise<"reserved" | "debited" | "released" | "reversed" | "unknown">;
}
/** Content-free recovery authority: no prompt, model, publication or new reservation interface. */
export interface ExistingObligationReconciler {
  run(control: {
    maxJobs: 1 | 2;
  }): Promise<{ examined: number; unresolved: number }>;
}
export type DurableJob = Readonly<{
  id: string;
  scope: Scope;
  kind: "generation" | "context_review" | "validation";
  state: JobState;
  cycle: number;
  attemptCount: number;
  fence: number;
  leaseToken: string | null;
  deadline: Date;
  disposition?: string | null;
  providerEvidence?: ProviderEvidence;
}>;
export interface JobRepository<Tx> {
  attachValidation(
    tx: Tx,
    scope: Scope,
    identity: ValidationIdentity,
  ): Promise<DurableJob | ValidationResult | null>;
  admitValidation(
    tx: Tx,
    scope: Scope,
    identity: ValidationIdentity,
    now: Date,
  ): Promise<DurableJob>;
  admitGeneration(
    tx: Tx,
    scope: Scope,
    requestId: string,
    fingerprint: GenerationFingerprint,
    obligation: Obligation,
    now: Date,
  ): Promise<DurableJob>;
  claim(tx: Tx, jobId: string, now: Date): Promise<DurableJob | null>;
  fenceCompletion(
    tx: Tx,
    jobId: string,
    fence: number,
    leaseToken: string,
  ): Promise<boolean>;
}
export interface OutboundRepository<Tx> {
  getDraft(tx: Tx, scope: Scope, id: string): Promise<Draft | null>;
  getContext(tx: Tx, scope: Scope, id: string): Promise<Context | null>;
  saveDraft(
    tx: Tx,
    scope: Scope,
    draft: Draft,
    expectedVersion: number,
  ): Promise<void>;
  getValidation(
    tx: Tx,
    scope: Scope,
    identity: ValidationIdentity,
  ): Promise<ValidationResult | null>;
  purgeProspect(
    tx: Tx,
    scope: Scope,
    prospectId: string,
    expectedVersion: number,
  ): Promise<void>;
}
export interface WorkspaceTransactions<Tx> {
  /** Real Identity adapter acquires workspace lock, checks membership and audits in this transaction. */
  mutation<T>(scope: Scope, run: (tx: Tx) => Promise<T>): Promise<T>;
  serviceMutation<T>(
    persistedJobId: string,
    run: (tx: Tx, scope: Scope) => Promise<T>,
  ): Promise<T>;
}
