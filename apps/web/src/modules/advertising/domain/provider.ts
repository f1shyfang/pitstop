import type { CampaignSnapshot, FieldIssue } from "./advertising";

export type ProviderAvailability =
  | { status: "available"; provider: "meta"; apiVersion: string }
  | { status: "unavailable"; provider: "meta"; reason: string };

export type ProviderDispatchStep = {
  ordinal: number;
  kind:
    | "campaign"
    | "ad_set"
    | "image_upload"
    | "ad_creative"
    | "ad"
    | "activate_ad"
    | "activate_ad_set"
    | "activate_campaign";
  method: "POST";
  path: string;
  body: Record<string, ProviderBodyValue>;
  references?: Array<{ field: string; providerKey: string }>;
  providerKey: string;
  localId: string;
  parentLocalId?: string;
};

export type ProviderBodyValue =
  | string
  | {
      kind: "json";
      value: unknown;
      references?: Array<{ path: string[]; providerKey: string }>;
    }
  | { kind: "reference"; providerKey: string };

export type ExpectedRemoteHierarchy = {
  accountLocalId: string;
  accountId: string;
  campaignId: string;
  campaignObjective: "OUTCOME_TRAFFIC";
  timezone: string;
  adSets: Array<{
    id: string;
    startsAt: string;
    endsAt: string;
    optimizationGoal: string;
    billingEvent: string;
    promotedObject: Record<string, unknown> | null;
    providerTargeting: Record<string, unknown>;
    ads: Array<{
      id: string;
      creativeId: string;
      creative: {
        name: string;
        pageId: string;
        imageHash: string;
        message: string;
        destinationUrl: string;
        creativeReference: string | null;
        creativeVersion: string | null;
      };
    }>;
  }>;
  budgetMode: "daily" | "lifetime";
  amountMinor: string;
  currency: string;
  startsAt: string;
  endsAt: string;
  dependencyVersions: Record<string, string>;
};

export type ExpectedHierarchyStatuses = {
  campaign: "PAUSED" | "ACTIVE";
  adSets: Record<string, "PAUSED" | "ACTIVE">;
  ads: Record<string, "PAUSED" | "ACTIVE">;
};

export type RemoteHierarchyInspection = {
  complete: boolean;
  observedAt: string;
  fingerprint: string | null;
  campaignStatus: string | null;
  blockers: Array<{ code: string; message: string }>;
  membership: { adSetIds: string[]; adIds: string[] } | null;
};

export type ProviderStepResult = {
  state: "confirmed" | "rejected" | "unknown";
  providerId?: string;
  parentProviderId?: string;
  safeError?: string;
  providerStatus?: string;
};

export type ProviderDispatchContext = {
  workspaceId: string;
  initiatorUserId: string;
  operationId: string;
  serviceCapability: import("@/lib/jobs/service").ServiceCapability;
  signal?: AbortSignal;
};

export interface AdvertisingProvider {
  availability(): ProviderAvailability;
  preflight(snapshot: CampaignSnapshot): Promise<FieldIssue[]>;
  buildPausedSteps(snapshot: CampaignSnapshot): ProviderDispatchStep[];
  inspectHierarchy(
    token: string,
    expected: ExpectedRemoteHierarchy,
    statuses?: ExpectedHierarchyStatuses,
    signal?: AbortSignal,
  ): Promise<RemoteHierarchyInspection>;
  buildActivationSteps(
    expected: ExpectedRemoteHierarchy,
  ): ProviderDispatchStep[];
  dispatchStep(
    token: string,
    step: ProviderDispatchStep,
    remoteIds?: ReadonlyMap<string, string>,
    context?: ProviderDispatchContext,
    signal?: AbortSignal,
  ): Promise<ProviderStepResult>;
  lookupStep(
    token: string,
    providerId: string,
    expected:
      | {
          kind: "campaign" | "ad_set" | "ad";
          accountId: string;
          campaignId: string;
          parentId?: string;
          expectedStatus: "PAUSED" | "ACTIVE";
        }
      | {
          kind: "ad_creative";
          accountId: string;
          campaignId: string;
          expectedCreative: ExpectedRemoteHierarchy["adSets"][number]["ads"][number]["creative"];
        },
  ): Promise<ProviderStepResult>;
}
