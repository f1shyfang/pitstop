import type { CampaignSnapshot, FieldIssue } from "./advertising";

export type ProviderAvailability =
  | { status: "available"; provider: "meta"; apiVersion: string }
  | { status: "unavailable"; provider: "meta"; reason: string };

export type ProviderDispatchStep = {
  ordinal: number;
  kind:
    | "campaign"
    | "ad_set"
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
  adSets: Array<{
    id: string;
    startsAt: string;
    endsAt: string;
    ads: Array<{ id: string; creativeId: string }>;
  }>;
  budgetMode: "daily" | "lifetime";
  amountMinor: string;
  currency: string;
  startsAt: string;
  endsAt: string;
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

export interface AdvertisingProvider {
  availability(): ProviderAvailability;
  preflight(snapshot: CampaignSnapshot): Promise<FieldIssue[]>;
  buildPausedSteps(snapshot: CampaignSnapshot): ProviderDispatchStep[];
  inspectPausedHierarchy(
    token: string,
    expected: ExpectedRemoteHierarchy,
  ): Promise<RemoteHierarchyInspection>;
  buildActivationSteps(
    expected: ExpectedRemoteHierarchy,
  ): ProviderDispatchStep[];
  dispatchStep(
    token: string,
    step: ProviderDispatchStep,
    remoteIds?: ReadonlyMap<string, string>,
  ): Promise<ProviderStepResult>;
  lookupStep(
    token: string,
    providerId: string,
    expected: {
      kind: "campaign" | "ad_set" | "ad_creative" | "ad";
      accountId: string;
      campaignId: string;
      parentId?: string;
    },
  ): Promise<ProviderStepResult>;
}
