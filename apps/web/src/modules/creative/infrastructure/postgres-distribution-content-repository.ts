import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import type { CreativePort } from "@/modules/publishing/application/ports";
import { PublishingError } from "@/modules/publishing/domain/errors";
import {
  type DistributionRevisionInput,
  distributionRevisionRequestDigest,
  GENERATED_CONTENT_PROTOCOL,
  type GeneratedDistributionRevision,
} from "../application/distribution-content-revisions";
import { registerCreativeAuditActions } from "./audit";
import { distributionDisclosurePolicy } from "./distribution-disclosure-policy";
export type DistributionContentRow = {
  id: string;
  workspace_id: string;
  created_by: string;
  request_key: string;
  request_digest: string;
  protocol: string;
  provenance_tag: string;
  creative_version_id: string;
  media_id: string;
  media_version: number | string;
  annotation_revision_id: string;
  annotation_revision: number | string;
  caption: string;
  source_job_id: string;
  execution_approval_id: string;
  original_annotation_revision_id: string;
  original_source_revision: number | string;
  original_approval_digest: string;
  object_key: string;
  object_version: string;
  checksum_sha256: string;
  byte_size: number | string;
  content_type: string;
  mandatory_facts: unknown;
  mandatory_disclosures: unknown;
  policy_revision: number | string;
  content_digest: string;
};
export async function loadDistributionContentRevision(
  tx: AppTx,
  workspaceId: string,
  id: string,
): Promise<DistributionContentRow | null> {
  const [row] = await tx.execute(
    sql`SELECT * FROM creative_distribution_content_revisions WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid FOR SHARE`,
  );
  return (row as DistributionContentRow | undefined) ?? null;
}
export function projectDistributionContentRevision(
  row: DistributionContentRow,
): GeneratedDistributionRevision {
  if (
    row.protocol !== GENERATED_CONTENT_PROTOCOL ||
    row.provenance_tag !== "generated" ||
    Number(row.policy_revision) !== 1 ||
    !/^[a-f0-9]{64}$/.test(row.content_digest) ||
    JSON.stringify(row.mandatory_disclosures) !==
      JSON.stringify(distributionDisclosurePolicy.mandatory) ||
    !row.mandatory_facts ||
    typeof row.mandatory_facts !== "object" ||
    Array.isArray(row.mandatory_facts) ||
    Object.keys(row.mandatory_facts).sort().join(",") !==
      "generated,syntheticMedia" ||
    (row.mandatory_facts as Record<string, unknown>).generated !== true ||
    (row.mandatory_facts as Record<string, unknown>).syntheticMedia !== true
  )
    throw new PublishingError(
      "CONFLICT",
      "Distribution content policy is unavailable.",
    );
  return {
    id: row.id,
    contentDigest: row.content_digest,
    creativeVersionId: row.creative_version_id,
    mediaId: row.media_id,
    assetVersion: String(row.media_version),
    annotationRevisionId: row.annotation_revision_id,
    caption: row.caption,
    mandatoryFacts: { generated: true, syntheticMedia: true },
    mandatoryDisclosures: distributionDisclosurePolicy.mandatory,
    policyRevision: 1,
  };
}
export async function createDistributionContentRevision(
  tx: AppTx,
  context: WorkspaceContext,
  input: DistributionRevisionInput,
  creative: Pick<CreativePort, "loadReadyVersion">,
): Promise<GeneratedDistributionRevision> {
  const requestDigest = distributionRevisionRequestDigest(
    context.workspaceId,
    context.actor.userId,
    input,
  );
  const [existing] = await tx.execute(
    sql`SELECT * FROM creative_distribution_content_revisions WHERE workspace_id=${context.workspaceId}::uuid AND created_by=${context.actor.userId}::uuid AND request_key=${input.requestKey}::uuid FOR SHARE`,
  );
  if (existing) {
    const row = existing as DistributionContentRow;
    if (row.request_digest !== requestDigest)
      throw new PublishingError(
        "CONFLICT",
        "This revision key was already used for another content intent.",
      );
    return projectDistributionContentRevision(row);
  }
  const media = await creative.loadReadyVersion(
    tx,
    { kind: "user", actor: context.actor, workspace: context },
    {
      creativeVersionId: input.creativeVersionId,
      assetId: input.mediaId,
      assetVersion: input.assetVersion,
      requiredUsage: "publishing_video",
    },
  );
  if (
    media.workspaceId !== context.workspaceId ||
    media.creativeVersionId !== input.creativeVersionId ||
    media.mediaId !== input.mediaId ||
    media.assetVersion !== input.assetVersion ||
    media.disclosurePolicyRevision !== distributionDisclosurePolicy.revision ||
    JSON.stringify(media.mandatoryDisclosures) !==
      JSON.stringify(distributionDisclosurePolicy.mandatory)
  )
    throw new PublishingError(
      "CONFLICT",
      "The generated source policy changed.",
    );
  const [annotation] = await tx.execute(
    sql`SELECT id,revision,caption FROM creative_annotation_revisions WHERE workspace_id=${context.workspaceId}::uuid AND variant_id=${input.creativeVersionId}::uuid AND id=${input.annotationRevisionId}::uuid FOR SHARE`,
  );
  if (
    !annotation ||
    typeof annotation.caption !== "string" ||
    annotation.caption.length > 5000
  )
    throw new PublishingError(
      "CONFLICT",
      "The selected annotation does not belong to this generated source.",
    );
  const [source] = await tx.execute(
    sql`SELECT m.object_key,j.input_snapshot->>'annotationRevisionId' AS original_annotation_revision_id FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id WHERE m.workspace_id=${context.workspaceId}::uuid AND m.id=${input.mediaId}::uuid AND j.id=${media.provenance.sourceId}::uuid FOR SHARE OF m,j`,
  );
  if (
    !source ||
    typeof source.object_key !== "string" ||
    typeof source.original_annotation_revision_id !== "string"
  )
    throw new PublishingError(
      "CONFLICT",
      "The original generated source is unavailable.",
    );
  const id = randomUUID();
  registerCreativeAuditActions();
  const auditId = await appendAuditReturningId(tx, {
    workspaceId: context.workspaceId as WorkspaceId,
    actorUserId: context.actor.userId as UserId,
    actorKind: "user",
    action: "creative.distribution_revision.created",
    targetType: "distribution_revision",
    targetId: id,
    metadata: { protocol: GENERATED_CONTENT_PROTOCOL },
  });
  const [created] =
    await tx.execute(sql`INSERT INTO creative_distribution_content_revisions(id,workspace_id,created_by,request_key,request_digest,protocol,provenance_tag,creative_version_id,media_id,media_version,annotation_revision_id,annotation_revision,caption,source_job_id,execution_approval_id,original_annotation_revision_id,original_source_revision,original_approval_digest,object_key,object_version,checksum_sha256,byte_size,content_type,mandatory_facts,mandatory_disclosures,policy_revision,birth_audit_id)
    VALUES(${id}::uuid,${context.workspaceId}::uuid,${context.actor.userId}::uuid,${input.requestKey}::uuid,${requestDigest},${GENERATED_CONTENT_PROTOCOL},'generated',${input.creativeVersionId}::uuid,${input.mediaId}::uuid,${Number(input.assetVersion)},${input.annotationRevisionId}::uuid,${Number(annotation.revision)},${annotation.caption},${media.provenance.sourceId}::uuid,${media.executionApprovalId}::uuid,${source.original_annotation_revision_id}::uuid,${media.sourceRevision},${media.provenance.approvalDigest},${source.object_key},${media.immutableObjectVersion},${media.sha256},${media.byteLength},${media.contentType},' {"generated":true,"syntheticMedia":true}'::jsonb,${JSON.stringify(distributionDisclosurePolicy.mandatory)}::jsonb,${distributionDisclosurePolicy.revision},${auditId}::uuid) RETURNING *`);
  if (!created)
    throw new PublishingError(
      "CONFLICT",
      "Distribution content revision was not saved.",
    );
  return projectDistributionContentRevision(created as DistributionContentRow);
}
