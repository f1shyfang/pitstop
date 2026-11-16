import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { PlanningError } from "../domain/contracts";
import type { BriefSnapshot } from "../domain/model";
import type { CurrentBrandKitReference } from "./brand-snapshot";

export type CampaignReviewScope = {
  workspaceId: string;
  actorId: string;
};

export interface CampaignReviewRepository {
  replayCampaignApproval?(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    briefId: string;
    idempotencyKey: string;
  }): Promise<Record<string, unknown> | null>;
  replayCampaignReview(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    brandReference: CurrentBrandKitReference;
  }): Promise<{ campaign: Record<string, unknown>; briefId: string } | null>;
  submitCampaignReview(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    snapshot: BriefSnapshot;
    brandSnapshot: BrandConsumerSnapshotV2;
    brandReference: CurrentBrandKitReference;
  }): Promise<{ campaign: Record<string, unknown>; briefId: string }>;
  approveCampaign(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    briefId: string;
    idempotencyKey: string;
  }): Promise<Record<string, unknown>>;
}

/** These adapters must verify current Intelligence/Publishing state in the caller's AppTx. */
export interface CampaignReviewReferencePort<Tx> {
  createVerifiedSnapshot(
    tx: Tx,
    scope: CampaignReviewScope,
    campaignId: string,
  ): Promise<BriefSnapshot | null>;
  verifyApproval(
    tx: Tx,
    scope: CampaignReviewScope,
    campaignId: string,
    briefId: string,
  ): Promise<"allowed" | "denied" | "unavailable">;
  captureBrandSnapshot(
    tx: Tx,
    scope: CampaignReviewScope,
    reference: CurrentBrandKitReference,
    authorizedWorkspace: WorkspaceContext,
  ): Promise<BrandConsumerSnapshotV2>;
}

export function createCampaignReviewService<Tx>(
  references: CampaignReviewReferencePort<Tx>,
) {
  return {
    async submitReview(input: {
      tx: Tx;
      repository: CampaignReviewRepository;
      scope: CampaignReviewScope;
      campaignId: string;
      expectedVersion: number;
      idempotencyKey: string;
      brandRef: CurrentBrandKitReference;
      authorizedWorkspace: WorkspaceContext;
    }) {
      const replay = await input.repository.replayCampaignReview({
        workspaceId: input.scope.workspaceId,
        campaignId: input.campaignId,
        actorId: input.scope.actorId,
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey,
        brandReference: input.brandRef,
      });
      if (replay) return replay;

      const snapshot = await references.createVerifiedSnapshot(
        input.tx,
        input.scope,
        input.campaignId,
      );
      if (!snapshot)
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Current audience, angle, and Publishing account validation is unavailable. The campaign state was not changed.",
          503,
        );
      const brandSnapshot = await references.captureBrandSnapshot(
        input.tx,
        input.scope,
        input.brandRef,
        input.authorizedWorkspace,
      );
      if (brandSnapshot.workspaceId !== input.scope.workspaceId)
        throw new PlanningError(
          "NOT_FOUND",
          "Brand kit not found in this workspace.",
          404,
        );
      return input.repository.submitCampaignReview({
        workspaceId: input.scope.workspaceId,
        campaignId: input.campaignId,
        actorId: input.scope.actorId,
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey,
        snapshot,
        brandSnapshot,
        brandReference: input.brandRef,
      });
    },
    async approve(input: {
      tx: Tx;
      repository: CampaignReviewRepository;
      scope: CampaignReviewScope;
      campaignId: string;
      expectedVersion: number;
      briefId: string;
      idempotencyKey: string;
    }) {
      const replay = await input.repository.replayCampaignApproval?.({
        ...input.scope,
        campaignId: input.campaignId,
        expectedVersion: input.expectedVersion,
        briefId: input.briefId,
        idempotencyKey: input.idempotencyKey,
      });
      if (replay) return replay;
      const authorization = await references.verifyApproval(
        input.tx,
        input.scope,
        input.campaignId,
        input.briefId,
      );
      if (authorization === "unavailable")
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Publishing approval validation is unavailable. The campaign state was not changed.",
          503,
        );
      if (authorization === "denied")
        throw new PlanningError(
          "FORBIDDEN",
          "Publishing cannot approve this campaign in the current workspace.",
          403,
        );
      return input.repository.approveCampaign({
        workspaceId: input.scope.workspaceId,
        campaignId: input.campaignId,
        actorId: input.scope.actorId,
        expectedVersion: input.expectedVersion,
        briefId: input.briefId,
        idempotencyKey: input.idempotencyKey,
      });
    },
  };
}
