import type { CampaignSnapshot, FieldIssue } from "./advertising";

export type ProviderAvailability =
  | { status: "available"; provider: "meta"; apiVersion: string }
  | { status: "unavailable"; provider: "meta"; reason: string };

export type ProviderDispatchStep = {
  ordinal: number;
  kind: "campaign" | "ad_set" | "ad_creative" | "ad";
  method: "POST";
  path: string;
  body: Record<string, string>;
  providerKey: string;
  localId: string;
  parentLocalId?: string;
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
  dispatchStep(
    token: string,
    step: ProviderDispatchStep,
    remoteIds?: ReadonlyMap<string, string>,
  ): Promise<ProviderStepResult>;
  lookupStep(
    token: string,
    providerId: string,
    kind: ProviderDispatchStep["kind"],
  ): Promise<ProviderStepResult>;
}
