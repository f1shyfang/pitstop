import "server-only";
import { sql } from "drizzle-orm";
import { requireActor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { releasePublishingDistributionRetention } from "@/modules/creative/infrastructure/distribution-media";
import {
  createPublishingMediaPort,
  distributionDisclosurePolicy,
} from "@/modules/creative/infrastructure/publishing-media";
import {
  lockPlanningResearchPrefix,
  type PlanningResearchResolver,
} from "@/modules/planning/infrastructure/campaign-research";
import { createPlanningReviewReferences } from "@/modules/planning/infrastructure/campaign-review-references";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";
import {
  cancelSchedulingPlacement,
  createSchedulingService,
  expirePlacementReviews,
  type SchedulingAccount,
  type SchedulingCampaign,
} from "./application/scheduling";
import { listPlanningOrganicAccountsInTransaction } from "./composition";
import { PublishingError } from "./domain/errors";
import { PublishingRepository } from "./infrastructure/repository";
import type {
  PlacementCancelRequest,
  PlacementConfirmRequest,
  PlacementRescheduleReviewRequest,
  PlacementReviewRequest,
  SchedulingOptions,
} from "./scheduling-contracts";

async function accountsWithCapabilities(
  tx: AppTx,
  context: WorkspaceContext,
): Promise<SchedulingAccount[]> {
  const { projectAccountCapabilities } = await import("./composition");
  const rows = await new PublishingRepository(
    tx,
    context.workspaceId,
  ).listAccounts();
  const options = await listPlanningOrganicAccountsInTransaction(
    tx,
    context.actor,
    context.workspaceId,
  );
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider as SchedulingAccount["provider"],
    displayName: row.displayName,
    handle: row.handle,
    status: row.status as SchedulingAccount["status"],
    grantedScopes: row.grantedScopes,
    sourceVersion:
      options.items.find((item) => item.id === row.id)?.version ?? "",
    capabilities: projectAccountCapabilities(row),
  }));
}
async function campaign(
  tx: AppTx,
  context: WorkspaceContext,
  id: string,
  researchResolver?: PlanningResearchResolver,
): Promise<SchedulingCampaign> {
  await lockPlanningResearchPrefix(tx, context.workspaceId);
  const refs = createPlanningReviewReferences(
    context.actor,
    "approved",
    researchResolver,
  );
  await refs.prepareResearchReview(
    tx,
    { workspaceId: context.workspaceId, actorId: context.actor.userId },
    id,
  );
  const [row] = rowsFromExecution<{
    id: string;
    version: number;
    review_brief_id: string;
    label: string;
    state: string;
    accounts: Array<{ id: string }>;
  }>(
    await tx.execute(sql`
    SELECT c.id,c.version,c.state,c.review_brief_id,b.snapshot->'objective'->>'text' AS label,b.snapshot->'accounts' AS accounts
      FROM planning_campaigns c JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.campaign_id=c.id AND b.id=c.review_brief_id
     WHERE c.workspace_id=${context.workspaceId}::uuid AND c.id=${id}::uuid AND c.state='approved' AND c.archived_at IS NULL
     FOR SHARE OF c,b
  `),
  );
  if (!row)
    throw new PublishingError(
      "CONFLICT",
      "Choose a currently approved campaign from this workspace.",
    );
  if (
    (await refs.verifyApproval(
      tx,
      { workspaceId: context.workspaceId, actorId: context.actor.userId },
      id,
      row.review_brief_id,
    )) !== "allowed"
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved campaign references changed. Review and approve the campaign again.",
    );
  return {
    id: row.id,
    version: Number(row.version),
    briefId: row.review_brief_id,
    label: row.label,
    accountIds: row.accounts.map((account) => account.id),
  };
}
/** Same actual scheduling verifier, explicitly composed; default linked research stays unavailable. */
export function createPlanningSchedulingCampaignResolver(
  researchResolver?: PlanningResearchResolver,
) {
  return (tx: AppTx, context: WorkspaceContext, id: string) =>
    campaign(tx, context, id, researchResolver);
}
const billing = createBillingConsumerRuntime({});
async function requireEntitlement(tx: AppTx, context: WorkspaceContext) {
  try {
    return await billing.publishing.requireEntitlement(tx, {
      kind: "identity",
      actor: context.actor,
      workspaceId: context.workspaceId,
    });
  } catch (error) {
    if (error instanceof BillingError)
      throw new PublishingError(
        error.retryable ? "PROVIDER_UNAVAILABLE" : "FORBIDDEN",
        error.message,
      );
    throw error;
  }
}
function service() {
  const creative = createPublishingMediaPort();
  if (!creative)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Private Creative media storage is not configured for scheduling.",
    );
  return {
    creative,
    commands: createSchedulingService({
      creative,
      accounts: accountsWithCapabilities,
      campaign: createPlanningSchedulingCampaignResolver(),
      requireEntitlement,
    }),
  };
}
export async function placementSchedulingOptions(
  workspaceId: string,
  creativeVersionId: string,
): Promise<SchedulingOptions> {
  const actor = await requireActor();
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, context) => {
      await expirePlacementReviews(tx, workspaceId);
      const { creative } = service();
      const [variant] = rowsFromExecution<{ id: string }>(
        await tx.execute(
          sql`SELECT v.id FROM creative_variants v JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id WHERE v.workspace_id=${workspaceId}::uuid AND v.id=${creativeVersionId}::uuid AND c.archived_at IS NULL`,
        ),
      );
      if (!variant)
        throw new PublishingError("NOT_FOUND", "Creative variant not found.");
      const candidates = rowsFromExecution<{
        id: string;
        version: number;
        mime: string;
        byte_size: number;
        duration_ms: number | null;
      }>(
        await tx.execute(sql`
      SELECT m.id,m.version,m.mime,m.byte_size,m.duration_ms FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
       WHERE m.workspace_id=${workspaceId}::uuid AND j.input_snapshot->>'variantId'=${creativeVersionId} AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed' AND m.mime='video/mp4'
       ORDER BY m.created_at,m.id LIMIT 20
    `),
      );
      const media: SchedulingOptions["media"] = [];
      for (const row of candidates) {
        try {
          await creative.loadReadyVersion(
            tx,
            { kind: "user", actor, workspace: context },
            {
              creativeVersionId,
              assetId: row.id,
              assetVersion: String(row.version),
              requiredUsage: "publishing_video",
            },
          );
          media.push({
            id: row.id,
            assetVersion: String(row.version),
            mime: row.mime,
            byteSize: Number(row.byte_size),
            durationMs: row.duration_ms,
          });
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "DISTRIBUTION_MEDIA_UNAVAILABLE"
          )
            continue;
          throw error;
        }
      }
      const campaigns = rowsFromExecution<{
        id: string;
        version: number;
        briefId: string;
        label: string;
      }>(
        await tx.execute(sql`
      SELECT c.id,c.version,c.review_brief_id AS "briefId",b.snapshot->'objective'->>'text' AS label FROM planning_campaigns c JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.id=c.review_brief_id AND b.campaign_id=c.id WHERE c.workspace_id=${workspaceId}::uuid AND c.state='approved' AND c.archived_at IS NULL ORDER BY c.updated_at DESC,c.id LIMIT 100
    `),
      );
      return {
        workspaceId,
        creativeVersionId,
        accounts: await accountsWithCapabilities(tx, context),
        campaigns,
        media,
        mandatoryDisclosures: [...distributionDisclosurePolicy.mandatory],
      };
    },
  );
}
export async function reviewPlacement(
  workspaceId: string,
  input: PlacementReviewRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    service().commands.review(tx, context, input),
  );
}
export async function confirmPlacement(
  workspaceId: string,
  input: PlacementConfirmRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    service().commands.confirm(tx, context, input),
  );
}
export async function reviewPlacementReschedule(
  workspaceId: string,
  input: PlacementRescheduleReviewRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) => {
    if (process.env.PUBLISHING_RESCHEDULE_ENABLED !== "true")
      throw new PublishingError(
        "FORBIDDEN",
        "Placement rescheduling is not enabled for this workspace yet.",
      );
    return service().commands.reviewReschedule(tx, context, input);
  });
}
export async function cancelPlacement(
  workspaceId: string,
  input: PlacementCancelRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    cancelSchedulingPlacement(
      tx,
      context,
      input,
      releasePublishingDistributionRetention,
    ),
  );
}
