import type { InstagramReviewSelection } from "./application/instagram-review-contract";
import type {
  DuplicateRiskAcknowledgement,
  DuplicateRiskWarning,
} from "./application/pilot-publication-risk-contract";
import type { TikTokDirectConsent } from "./application/tiktok-publication-contract";
import type {
  AccountSummary,
  PlacementSnapshot,
  PublishingMode,
} from "./contracts";

export type SchedulingOptions = {
  workspaceId: string;
  creativeVersionId: string;
  accounts: Array<Omit<AccountSummary, "revision"> & { revision?: string }>;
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
    derivedApprovalId?: string;
  }>;
  mandatoryDisclosures: string[];
};
export type PlacementReviewRequest = {
  distributionRevisionId?: string;
  draft?: Readonly<{ id: string; expectedRevision: number }>;
  instagramReview?: InstagramReviewSelection;
  duplicateRiskAcknowledgement?: DuplicateRiskAcknowledgement;
  tiktokDirectConsent?: TikTokDirectConsent;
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
  duplicateRiskWarning?: DuplicateRiskWarning;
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
export type ReviewedDestination = Omit<PlacementConfirmRequest, "requestKey">;
export type PlacementBatchConfirmRequest = {
  requestKey: string;
  consent: true;
  destinations: ReviewedDestination[];
};
export type PlacementBatchConfirmResult = {
  placements: PlacementConfirmResult[];
};
export type PlacementRescheduleReviewRequest = {
  instagramReview?: InstagramReviewSelection;
  duplicateRiskAcknowledgement?: DuplicateRiskAcknowledgement;
  tiktokDirectConsent?: TikTokDirectConsent;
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
  expectedState?: "draft" | "scheduled";
};
export type PlacementCancelResult = {
  placementId: string;
  revision: number;
  state: "cancelled";
};
export function matchesPlacementCancellation(
  value: unknown,
  placementId: string,
  revision: number,
): value is PlacementCancelResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const receipt = value as Partial<PlacementCancelResult>;
  return (
    Object.keys(value).length === 3 &&
    receipt.placementId === placementId &&
    receipt.revision === revision &&
    receipt.state === "cancelled"
  );
}
