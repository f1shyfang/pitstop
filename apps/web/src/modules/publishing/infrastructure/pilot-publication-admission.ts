import { PublishingError } from "../domain/errors";
import { approvedTikTokContext } from "./tiktok-publication-context";
import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createPilotPublishingPostFactory } from "@/modules/billing/infrastructure/pilot-publishing-post-runtime";
import type { PlacementSnapshot } from "../contracts";
import { assertYouTubeSnapshot } from "./providers/youtube-publication";

registerAuditActions("publishing", {
  "post.confirmed": {
    targetType: "publication_job",
    metadata: { revision: { kind: "integer", min: 1, max: 2147483647 } },
  },
  "post.observed": {
    targetType: "publication_outcome",
    metadata: {
      kind: {
        kind: "enum",
        values: [
          "creator",
          "processing",
          "session",
          "progress",
          "video",
          "public",
          "unknown",
          "nonsubmitted",
          "cancelled",
          "unsent",
          "prerequisites",
          "container",
          "container_status",
          "media",
        ],
      },
    },
  },
  "post.adopted": { targetType: "publication_operation", metadata: {} },
});
export async function hasPilotPostGrant(tx: AppTx, workspaceId: string) {
  const rows = await tx.execute(
    sql`SELECT id FROM billing_pilot_grants WHERE workspace_id=${workspaceId}::uuid`,
  );
  return rows.length === 1;
}
export async function admitConfirmedPilotPost(
  tx: AppTx,
  current: WorkspaceContext,
  input: {
    jobId: string;
    placementId: string;
    revision: number;
    snapshotDigest: string;
    snapshot: PlacementSnapshot;
  },
) {
  if (!(await hasPilotPostGrant(tx, current.workspaceId))) {
    if (input.snapshot.mode === "instagram_reels")
      throw new PublishingError(
        "PROVIDER_UNAVAILABLE",
        "This Instagram publication path requires the original pilot post grant.",
      );
    return; // genuine existing paid facade remains separate for its retained modes
  }
  const tiktok =
    input.snapshot.mode === "tiktok_direct"
      ? approvedTikTokContext(input.snapshot)
      : null;
  let instagram: string | null = null;
  if (input.snapshot.mode === "instagram_reels") {
    const {
      instagramReviewReceiptIdForSnapshot,
      assertInstagramReviewStillApproved,
    } = await import("./instagram-review-factory");
    instagram = instagramReviewReceiptIdForSnapshot(input.snapshot);
    await assertInstagramReviewStillApproved(tx, current, input.snapshot);
  } else if (!tiktok) assertYouTubeSnapshot(input.snapshot);
  serviceCapabilityForCli("publishing.jobs.run");
  const audit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "publishing.post.confirmed",
    targetType: "publication_job",
    targetId: input.jobId,
    metadata: { revision: input.revision },
  });
  const factory = createPilotPublishingPostFactory(),
    operationId = randomUUID();
  await factory.withAdmissionInTransaction(tx, current, async (scope) => {
    const prepared = await scope.prepareInTransaction(tx, current, {
      operationId,
      jobId: input.jobId,
      placementId: input.placementId,
      revision: input.revision,
      snapshotDigest: input.snapshotDigest,
      auditId: audit,
    });
    if (instagram) {
      await tx.execute(sql`INSERT INTO publishing_pilot_post_operations(id,workspace_id,protocol,provider,instagram_review_id,placement_id,placement_revision,job_id,initiator_user_id,account_id,account_revision,provider_subject,credential_id,snapshot_digest,grant_id,reservation_id,intent_hash,policy_hash,audit_id)
       SELECT ${operationId}::uuid,${current.workspaceId}::uuid,${prepared.protocol},'instagram',${instagram}::uuid,${input.placementId}::uuid,${input.revision},${input.jobId}::uuid,${current.actor.userId}::uuid,a.id,a.revision,a.provider_subject,a.credential_id,${input.snapshotDigest},${prepared.grantId}::uuid,${prepared.reservationId}::uuid,${prepared.intentHash},${prepared.policyHash},${audit}::uuid FROM publishing_accounts a WHERE a.workspace_id=${current.workspaceId}::uuid AND a.id=${input.snapshot.accountId}::uuid AND a.provider='instagram' AND a.status='connected'`);
    } else if (tiktok) {
      await tx.execute(sql`INSERT INTO publishing_pilot_post_operations(id,workspace_id,protocol,provider,creator_receipt_id,placement_id,placement_revision,job_id,initiator_user_id,account_id,account_revision,provider_subject,credential_id,snapshot_digest,grant_id,reservation_id,intent_hash,policy_hash,audit_id)
       SELECT ${operationId}::uuid,${current.workspaceId}::uuid,${prepared.protocol},'tiktok',${tiktok.creatorReceiptId}::uuid,${input.placementId}::uuid,${input.revision},${input.jobId}::uuid,${current.actor.userId}::uuid,a.id,a.revision,a.provider_subject,a.credential_id,${input.snapshotDigest},${prepared.grantId}::uuid,${prepared.reservationId}::uuid,${prepared.intentHash},${prepared.policyHash},${audit}::uuid FROM publishing_accounts a WHERE a.workspace_id=${current.workspaceId}::uuid AND a.id=${input.snapshot.accountId}::uuid AND a.provider='tiktok' AND a.status='connected'`);
    } else {
      await tx.execute(sql`INSERT INTO publishing_pilot_post_operations(id,workspace_id,placement_id,placement_revision,job_id,initiator_user_id,account_id,account_revision,provider_subject,credential_id,snapshot_digest,grant_id,reservation_id,intent_hash,policy_hash,audit_id)
   SELECT ${operationId}::uuid,${current.workspaceId}::uuid,${input.placementId}::uuid,${input.revision},${input.jobId}::uuid,${current.actor.userId}::uuid,a.id,a.revision,a.provider_subject,a.credential_id,${input.snapshotDigest},${prepared.grantId}::uuid,${prepared.reservationId}::uuid,${prepared.intentHash},${prepared.policyHash},${audit}::uuid
   FROM publishing_accounts a WHERE a.workspace_id=${current.workspaceId}::uuid AND a.id=${input.snapshot.accountId}::uuid AND a.provider='youtube' AND a.status='connected'`);
    }
    await scope.commitInTransaction(tx, current, prepared);
  });
}
