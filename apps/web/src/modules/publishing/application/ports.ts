import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  ServiceCapability,
  ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import type { PublishingMode } from "../contracts";

export type PublishingOwnerContext =
  | Readonly<{
      kind: "user";
      actor: Actor;
      workspace: WorkspaceContext;
    }>
  | Readonly<{
      kind: "service";
      capability: ServiceCapability;
      workspace: ServiceWorkspaceContext;
      persistedJob: Readonly<{ jobId: string; fence: number }>;
    }>;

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
  assetVersion: string;
  immutableObjectVersion: string;
  provenance: Readonly<{
    sourceId: string;
    sourceRevision: number;
    approvalId: string;
    approvalDigest: string;
  }>;
}>;

export type CreativePort = Readonly<{
  loadReadyVersion(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: {
      creativeVersionId: string;
      assetId: string;
      assetVersion: string;
      requiredUsage: "publishing_video";
    },
  ): Promise<CreativeReadyMedia>;
  retain(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: {
      placementId: string;
      revision: number;
      assetId: string;
      assetVersion: string;
    },
  ): Promise<void>;
  release(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: {
      placementId: string;
      revision: number;
      assetId: string;
      assetVersion: string;
    },
  ): Promise<void>;
  openMediaRange(
    context: PublishingOwnerContext,
    input: {
      assetId: string;
      assetVersion: string;
      start: number;
      endExclusive: number;
    },
  ): Promise<
    Readonly<{
      bytes: Uint8Array;
      totalBytes: number;
      checksumSha256: string;
      contentType: "video/mp4";
    }>
  >;
}>;

export type PlanningPort = Readonly<{
  requireCampaign(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: { campaignId: string },
  ): Promise<{ id: string; revision: number }>;
}>;

export type BillingPort = Readonly<{
  requirePublishingEntitlementInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
  ): Promise<PublishingCapacityDecision>;
  reserveSocialConnectionInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    input: { connectionId: string; reservationKey: string },
  ): Promise<{
    allocationId: string;
    connectionId: string;
    state: "pending" | "live";
    replay: boolean;
  }>;
  confirmOwnerConnectionInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    evidence: OwnerConnectionCapacityEvidence,
  ): Promise<{ allocationId: string; state: string; replay: boolean }>;
  failOwnerConnectionInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    evidence: OwnerConnectionCapacityEvidence,
  ): Promise<{ allocationId: string; state: string; replay: boolean }>;
  releaseOwnerConnectionInTransaction(
    tx: AppTx,
    context: WorkspaceContext,
    evidence: OwnerConnectionCapacityEvidence,
  ): Promise<{ allocationId: string; state: string; replay: boolean }>;
}>;

export type OwnerConnectionCapacityEvidence = Readonly<{
  operationId: string;
  oauthOperationId: string;
  workspaceId: string;
  initiatorUserId: string;
  connectionId: string;
  reservationId: string;
  provider: string;
  providerResultId: string;
  connectionVersion: number;
}>;

export type PublishingCapacityDecision = Readonly<{
  decision: "allowed";
  capability: "publishing.publish";
  meter: "social_connections";
  cap: string;
  used: string;
}>;
export type SocialConnectionEvidence = Readonly<{
  connectionId: string;
  workspaceId: string;
  evidenceId: string;
  authority: string;
}>;

export type SocialConnectionEvidenceValidator = Readonly<{
  validate(
    tx: AppTx,
    evidence: SocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ): Promise<
    Readonly<{
      connectionId: string;
      workspaceId: string;
      action: "attached" | "definite_failure" | "deleted";
      provider: string | null;
    }>
  >;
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
  discoverAccounts(input: {
    accessToken: string;
    refreshToken: string | null;
    scopes: readonly string[];
    expiresAt: string | null;
  }): Promise<
    readonly {
      providerSubject: string;
      displayName: string;
      handle: string | null;
      capabilities: Readonly<Record<string, boolean>>;
      credential: Readonly<{
        accessToken: string;
        refreshToken: string | null;
        scopes: readonly string[];
        expiresAt: string | null;
      }>;
    }[]
  >;
  revoke(input: { token: string }): Promise<void>;
}>;

export type PublishingOwnerPorts = Readonly<{
  creative: CreativePort | null;
  planning: PlanningPort | null;
  billing: BillingPort | null;
  keyring: KeyringPort | null;
  performance: PerformanceAccountPort | null;
}>;

export type PerformanceAccountPort = Readonly<{
  resolve(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: { sourceId: string },
  ): Promise<Readonly<{
    sourceId: string;
    provider: string;
    externalAccountId: string;
    accessToken: string;
    apiVersion: string;
    reportingTimeZone: string;
  }> | null>;
}>;
