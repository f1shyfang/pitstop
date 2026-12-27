export type Mode = "connection_request" | "existing_connection";
export type Slot = "note" | "initial" | "follow_up_1" | "follow_up_2";
export const slotsForMode = (mode: Mode): readonly Slot[] =>
  mode === "connection_request"
    ? ["note"]
    : ["initial", "follow_up_1", "follow_up_2"];
export type Classification = "confirmed" | "hypothesis" | "excluded";
export type Fact = Readonly<{
  id: string;
  subject: string;
  attribute?: string;
  text: string;
  classification: Classification;
  sourceLabel?: string;
  sourceUrl?: string;
}>;
export type Brief = Readonly<{
  sender: string;
  offer: string;
  audience: string;
  cta: string;
  tone: string;
  language: "en";
  facts: readonly Fact[];
}>;
export type Prospect = Readonly<{
  name: string;
  role: string;
  company: string;
  profileUrl?: string;
  facts: readonly Fact[];
}>;
export type Conflict = Readonly<{
  id: string;
  factIds: readonly string[];
  reason: string;
}>;
export type Resolution =
  | Readonly<{ conflictId: string; choice: "select"; selectedFactId: string }>
  | Readonly<{ conflictId: string; choice: "exclude_all" }>
  | Readonly<{ conflictId: string; choice: "replace"; replacement: Fact }>;
export type ContextField =
  | "sender"
  | "offer"
  | "audience"
  | "cta"
  | "tone"
  | "recipient_name"
  | "recipient_role"
  | "recipient_company";
export type Context = Readonly<{
  id: string;
  workspaceId: string;
  prospectId: string;
  briefRevisionId: string;
  prospectRevisionId: string;
  briefSnapshot: Brief;
  prospectSnapshot: Prospect;
  requiredFactIds: readonly string[];
  fieldBindings: Readonly<Partial<Record<ContextField, string>>>;
  reviewVersion: number;
  reviewerVersion: string;
  status: "pending" | "clear" | "blocked" | "unavailable" | "incomplete";
  confirmedReviewVersion: number | null;
  facts: readonly Fact[];
  conflicts: readonly Conflict[];
  /** Semantic reviewer findings are distinct from fact conflicts. */
  reviewFindings?: readonly Finding[];
  parentContextId?: string;
  resolutions?: readonly Resolution[];
}>;
export type Finding = Readonly<{
  id: string;
  code: string;
  severity: "blocking" | "advisory";
  message: string;
  factIds?: readonly string[];
}>;
export type TextRevision = Readonly<{
  id: string;
  candidateId: string;
  draftId: string;
  slot: Slot;
  text: string;
}>;
export type ValidationIdentity = Readonly<{
  workspaceId: string;
  draftId: string;
  slot: Slot;
  textRevisionId: string;
  contextId: string;
  contextReviewVersion: number;
  precedingRevisionIds: readonly string[];
  validatorVersion: string;
}>;
export type ValidationResult = Readonly<{
  id: string;
  identity: ValidationIdentity;
  status: "pending" | "pass" | "block" | "unavailable";
  findings: readonly Finding[];
  mappings: readonly { claim: string; factIds: readonly string[] }[];
}>;
export type Acceptance = Readonly<{
  id: string;
  identity: ValidationIdentity;
  validationId: string;
  acknowledgedWarningIds: readonly string[];
}>;
export type Draft = Readonly<{
  id: string;
  workspaceId: string;
  prospectId: string;
  mode: Mode;
  version: number;
  contextId: string;
  contextEpoch: number;
  selected: Readonly<Partial<Record<Slot, TextRevision>>>;
  acceptances: Readonly<Partial<Record<Slot, Acceptance>>>;
}>;
export type GenerationFingerprint = Readonly<{
  draftId: string;
  prospectId: string;
  mode: Mode;
  contextId: string;
  contextReviewVersion: number;
  contextEpoch: number;
  generatorVersion: string;
  slots: readonly Slot[];
  targetRevisionIds: readonly (string | null)[];
  precedingRevisionIds: readonly string[];
}>;
export type JobState =
  | "queued"
  | "running"
  | "settling"
  | "succeeded"
  | "blocked"
  | "failed"
  | "cancelled";
export type Disposition =
  | "publish"
  | "discard_obsolete_text"
  | "discard_obsolete_context"
  | "discard_deleted"
  | "discard_access_revoked"
  | "blocked"
  | "failed";
export type BillingState =
  | "reserved"
  | "settle_unknown"
  | "debited"
  | "released"
  | "reversed";
export type CompletionDecision = Readonly<{
  disposition: Disposition;
  terminalState: "succeeded" | "cancelled" | "blocked" | "failed" | null;
  charge: "quoted_once" | "zero";
  next:
    | "settle"
    | "reconcile_settle"
    | "release"
    | "reverse"
    | "publish"
    | "finish";
}>;
