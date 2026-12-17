export const publishingModes = [
  "tiktok_direct",
  "tiktok_inbox",
  "instagram_reels",
  "youtube_shorts",
  "linkedin_video",
] as const;

export type PublishingMode = (typeof publishingModes)[number];
export const publicationStates = [
  "draft",
  "scheduled",
  "dispatching",
  "processing",
  "awaiting_user_action",
  "published",
  "blocked",
  "failed",
  "outcome_unknown",
  "cancelled",
] as const;
export type PublicationState = (typeof publicationStates)[number];
export type Audience = "public" | "private" | "unknown" | "inbox_user_choice";

export type PlacementSnapshot = Readonly<{
  distributionRevisionId?: string;
  distributionContentDigest?: string;
  creativeVersionId: string;
  mediaId: string;
  mediaSha256: string;
  mediaBytes: number;
  mediaContentType: string;
  accountId: string;
  mode: PublishingMode;
  caption: string;
  audience: Audience;
  disclosures: readonly string[];
  disclosurePolicyRevision: number;
  sourceRevision: number;
  providerOptions: Readonly<Record<string, string | number | boolean | null>>;
  scheduledAt: string;
  timeZone: string;
  chosenOffset: string;
  assetVersion?: string;
  immutableObjectVersion?: string;
  executionApprovalId?: string;
  provenanceSourceId?: string;
  provenanceApprovalDigest?: string;
  accountSourceVersion?: string;
  campaignId?: string | null;
  campaignVersion?: number | null;
  campaignBriefId?: string | null;
}>;

export type Capability = Readonly<{
  mode: PublishingMode;
  available: boolean;
  reason:
    | "ready"
    | "provider_unconfigured"
    | "connection_required"
    | "reconnect_required"
    | "insufficient_grant"
    | "disabled"
    | "unsupported";
}>;

export type AccountSummary = Readonly<{
  id: string;
  revision: string;
  provider: "tiktok" | "instagram" | "youtube" | "linkedin";
  displayName: string;
  handle: string | null;
  status: "connected" | "reconnect_required" | "disabled";
  grantedScopes: readonly string[];
  capabilities: readonly Capability[];
}>;

export type AccountListPage = Readonly<{
  items: AccountSummary[];
  nextCursor: string | null;
}>;

export type PublicationSummary = Readonly<{
  id: string;
  state: PublicationState;
  mode: PublishingMode;
  scheduledAt: string | null;
  externalId: string | null;
  reason: string | null;
}>;

export type PublishingCalendarItem = Readonly<{
  placementId: string;
  revision: number;
  state: string;
  reason: string | null;
  scheduledAt: string;
  sourceTimeZone: string;
  chosenOffset: string;
  displayDate: string;
  displayTime: string;
  displayOffset: string;
}>;

export type PublishingCalendarPage = Readonly<{
  state?: PublicationState;
  workspaceId: string;
  from: string;
  to: string;
  displayTimeZone: string;
  preferenceVersion?: number;
  coverage: Readonly<{
    dateBasis: "current_snapshot_scheduled_at";
    plannedDrafts: "dated_current_snapshots" | "unavailable";
  }>;
  items: readonly PublishingCalendarItem[];
  nextCursor: string | null;
}>;

export type DraftSource = Readonly<{
  distributionRevisionId?: string;
  creativeVersionId: string;
  mediaId: string;
  assetVersion: string;
}>;

export type DraftEditRequest = Readonly<{
  requestKey: string;
  expectedRevision: number;
  caption: string;
  creativeVersionId: string | null;
  mediaId: string | null;
  assetVersion?: string;
  distributionRevisionId?: string;
}>;

export type DraftEditResult = Readonly<{
  id: string;
  state: "draft";
  revision: number;
}>;

export type DraftDetail = Readonly<{
  id: string;
  state: PublicationState;
  revision: number;
  caption: string;
  updatedAt: string;
  source?: (DraftSource & { distributionContentDigest?: string }) | null;
}>;

export type DraftListItem = Readonly<{
  id: string;
  state: PublicationState;
  updatedAt: string;
}>;

export type DraftListPage = Readonly<{
  items: readonly DraftListItem[];
  nextCursor: string | null;
}>;
