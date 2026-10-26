import "server-only";
import { PlanningError } from "../domain/contracts";
import type { BriefSnapshot } from "../domain/model";

export type CampaignReviewScope = {
  workspaceId: string;
  actorId: string;
};

export interface CampaignReviewRepository {
  submitCampaignReview(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    snapshot: BriefSnapshot;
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
    }) {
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
      return input.repository.submitCampaignReview({
        workspaceId: input.scope.workspaceId,
        campaignId: input.campaignId,
        actorId: input.scope.actorId,
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey,
        snapshot,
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
