import type { AppTx } from "@/lib/db";
import type { PublishingMode } from "../contracts";

export type CreativeReadyMedia = Readonly<{
  workspaceId: string;
  creativeVersionId: string;
  mediaId: string;
  sha256: string;
  byteLength: number;
  contentType: "video/mp4";
  sourceRevision: number;
  mandatoryDisclosures: readonly string[];
  disclosurePolicyRevision: number;
  executionApprovalId: string;
}>;

export type CreativePort = Readonly<{
  requireReadyMedia(
    tx: AppTx,
    input: { workspaceId: string; creativeVersionId: string; mediaId: string },
  ): Promise<CreativeReadyMedia>;
  retainForPlacement(
    tx: AppTx,
    input: {
      workspaceId: string;
      placementId: string;
      mediaId: string;
      creativeVersionId: string;
    },
  ): Promise<void>;
  releasePlacementRetention(
    tx: AppTx,
    input: { workspaceId: string; placementId: string },
  ): Promise<void>;
  readMediaRange(input: {
    workspaceId: string;
    mediaId: string;
    start: number;
    endExclusive: number;
  }): Promise<Uint8Array>;
}>;

export type PlanningPort = Readonly<{
  requireCampaign(
    tx: AppTx,
    input: { workspaceId: string; campaignId: string },
  ): Promise<{ id: string; revision: number }>;
}>;

export type BillingPort = Readonly<{
  checkCanConnect(
    tx: AppTx,
    workspaceId: string,
  ): Promise<{ allowed: boolean; reason: string | null }>;
  reserveConnection(
    tx: AppTx,
    input: { operationId: string; workspaceId: string; provider: string },
  ): Promise<{ reservationId: string }>;
  commitConnection(
    tx: AppTx,
    input: { operationId: string; reservationId: string; accountId: string },
  ): Promise<void>;
  releaseConnection(
    tx: AppTx,
    input: { operationId: string; reservationId: string; reason: string },
  ): Promise<void>;
  checkCanPublish(
    tx: AppTx,
    input: { workspaceId: string; accountId: string; mode: PublishingMode },
  ): Promise<{ allowed: boolean; reason: string | null }>;
  reserveDelivery(
    tx: AppTx,
    input: {
      operationId: string;
      workspaceId: string;
      placementId: string;
      mode: PublishingMode;
    },
  ): Promise<{ reservationId: string }>;
  captureDelivery(
    tx: AppTx,
    input: {
      operationId: string;
      reservationId: string;
      evidenceDigest: string;
    },
  ): Promise<void>;
  releaseDelivery(
    tx: AppTx,
    input: { operationId: string; reservationId: string; reason: string },
  ): Promise<void>;
}>;

export type KeyringPort = Readonly<{
  getKey(keyId: string): Promise<Uint8Array | null>;
}>;

export type ConnectionProtocolPort = Readonly<{
  buildAuthorizationUrl(input: {
    state: string;
    redirectUri: string;
    scopes: readonly string[];
  }): URL;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<{
    accessToken: string;
    refreshToken: string | null;
    expiresAt: string | null;
    scopes: readonly string[];
  }>;
  discoverAccounts(input: { accessToken: string }): Promise<
    readonly {
      providerSubject: string;
      displayName: string;
      handle: string | null;
      capabilities: Readonly<Record<string, boolean>>;
    }[]
  >;
  revoke(input: { token: string }): Promise<void>;
}>;

export type PublishingOwnerPorts = Readonly<{
  creative: CreativePort | null;
  planning: PlanningPort | null;
  billing: BillingPort | null;
  keyring: KeyringPort | null;
}>;
