/** Conservative existing-clock maximum; status changes never renew content. */
export const CONTENT_RETENTION_BATCH_LIMIT = 10;
export type ContentRetentionCounts = {
  evidenceExpired: number;
  insightsExpired: number;
};
export type ContentRetentionSummary = {
  expiredEvidencePending: number;
  expiredInsightsPending: number;
};
export type ContentRetentionOptions = {
  /** Internal skip-only preflight. Real erasure always verifies the active key again. */
  canExpireEvidence?: boolean;
  shouldContinue(): boolean;
  onExpired(
    workspaceId: string,
    id: string,
    kind: "evidence" | "insight",
  ): Promise<void>;
};

/** Audited ordinary replay only: financial/research originals and unknown operations never expire here. */
export const ORDINARY_RECEIPT_OPERATIONS = [
  "competitor.update",
  "audiences.replace",
  "evidence.create",
  "evidence.correct",
  "evidence.redact",
  "insight.create",
  "insight.edit",
  "insight.accept",
  "insight.archive",
  "opportunity.create",
  "opportunity.revalidate",
  "opportunity.archive",
] as const;
export type OrdinaryReceiptRetentionOptions = {
  shouldContinue(): boolean;
  onCleared(workspaceId: string): Promise<void>;
};
