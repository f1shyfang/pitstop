import type {
  AccountSummary,
  PlacementSnapshot,
  PublishingMode,
} from "./contracts";

export type SchedulingOptions = {
  workspaceId: string;
  creativeVersionId: string;
  accounts: AccountSummary[];
  campaigns: Array<{
    id: string;
    version: number;
    briefId: string;
    label: string;
  }>;
  media: Array<{
    id: string;
    assetVersion: string;
    mime: string;
    byteSize: number;
    durationMs: number | null;
  }>;
  mandatoryDisclosures: string[];
};
export type PlacementReviewRequest = {
  requestKey: string;
  creativeVersionId: string;
  mediaId: string;
  assetVersion: string;
  campaignId: string | null;
  accountId: string;
  mode: PublishingMode;
  caption: string;
  audience: "public" | "inbox_user_choice";
  disclosures: string[];
  providerOptions: Record<string, string | number | boolean | null>;
  localDateTime: string;
  timeZone: string;
  chosenOffset?: string;
};
export type PlacementReviewResult = {
  placementId: string;
  revision: number;
  digest: string;
  expiresAt: string;
  snapshot: PlacementSnapshot;
  accountLabel: string;
};
export type PlacementConfirmRequest = {
  requestKey: string;
  placementId: string;
  expectedRevision: number;
  reviewDigest: string;
};
export type PlacementRescheduleReviewRequest = {
  requestKey: string;
  placementId: string;
  expectedRevision: number;
  localDateTime: string;
  timeZone: string;
  chosenOffset?: string;
};
export type PlacementRescheduleReviewResult = PlacementReviewResult & {
  state: "draft";
};
export type PlacementConfirmResult = {
  placementId: string;
  revision: number;
  state: "scheduled";
  scheduledAt: string;
  jobId: string;
};
export type PlacementCancelRequest = {
  requestKey: string;
  placementId: string;
  expectedRevision: number;
};
export type PlacementCancelResult = {
  placementId: string;
  revision: number;
  state: "cancelled";
};
