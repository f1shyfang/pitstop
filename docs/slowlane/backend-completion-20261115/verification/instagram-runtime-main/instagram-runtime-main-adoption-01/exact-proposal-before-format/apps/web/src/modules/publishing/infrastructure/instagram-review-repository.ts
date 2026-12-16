import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { PlacementSnapshot } from "../contracts";
import { canonicalSnapshot } from "../domain/approval";
import type {
  InstagramOperatorUseManifest,
  InstagramReviewFacts,
} from "../application/instagram-review-contract";

registerAuditActions("publishing", {
  "instagram.review_prepared": {
    targetType: "instagram_review_request",
    metadata: { kind: { kind: "enum", values: ["create", "reschedule"] } },
  },
  "instagram.tag_attempted": {
    targetType: "instagram_hashtag_attempt",
    metadata: { origin: { kind: "enum", values: ["review", "phase"] } },
  },
  "instagram.hashtag_resolved": {
    targetType: "instagram_hashtag_resolution",
    metadata: {},
  },
  "instagram.reviewed": {
    targetType: "instagram_review_receipt",
    metadata: {},
  },
  "instagram.public_observed": {
    targetType: "instagram_public_receipt",
    metadata: {},
  },
});
export type InstagramReviewOriginal = Readonly<{
  id: string;
  workspace_id: string;
  request_key: string;
  actor_user_id: string;
  actor_session_hash: string;
  session_key_id: string;
  command_digest: string;
  scheduling_intent_digest: string;
  kind: "create" | "reschedule";
  placement_id: string | null;
  expected_placement_revision: number | null;
  account_id: string;
  account_revision: string;
  account_source_version: string;
  credential_id: string;
  credential_revision: string;
  credential_fingerprint: string;
  app_id: string;
  graph_version: string;
  facebook_user_id: string;
  page_id: string;
  professional_subject: string;
  campaign_id: string;
  campaign_version: number;
  campaign_brief_id: string;
  derived_approval_id: string;
  technical_receipt_id: string;
  technical_digest: string;
  material_digest: string;
  approved_hashtag: string;
  required_disclosures: string[];
  use_manifest_hash: string;
  contract_revision: string;
  request_hash: string;
  execution_state: "prepared" | "complete" | "abandoned";
  deadline_live: boolean;
  attempt_id: string;
  deadline_at_text: string;
}>;
export type InstagramReviewCredentialMetadata = Readonly<{
  accountId: string;
  accountRevision: string;
  credentialId: string;
  credentialRevision: string;
  credentialFingerprint: string;
  professionalAccountId: string;
  facebookUserId: string;
  pageId: string;
  appId: string;
  graphVersion: string;
  userExpiresAt: string;
}>;
export async function readInstagramReviewOriginal(
  tx: AppTx,
  workspaceId: string,
  requestKey: string,
): Promise<InstagramReviewOriginal | null> {
  const [row] =
    await tx.execute(sql`SELECT r.*,r.account_revision::text,r.credential_revision::text,r.deadline_at>clock_timestamp() AS deadline_live,
 to_char(r.deadline_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deadline_at_text,
 (SELECT a.id FROM publishing_instagram_hashtag_attempts a WHERE a.workspace_id=r.workspace_id AND a.review_request_id=r.id) AS attempt_id
 FROM publishing_instagram_review_requests r WHERE r.workspace_id=${workspaceId}::uuid AND r.request_key=${requestKey}::uuid FOR UPDATE OF r`);
  return row ? (row as unknown as InstagramReviewOriginal) : null;
}
export async function readInstagramSchedulingCommand(
  tx: AppTx,
  workspaceId: string,
  key: string,
) {
  const [row] = await tx.execute(
    sql`SELECT command_digest,response FROM publishing_commands WHERE workspace_id=${workspaceId}::uuid AND command_key=${key}::uuid`,
  );
  return row ?? null;
}
export async function prepareInstagramReviewOriginal(
  tx: AppTx,
  current: WorkspaceContext,
  input: {
    requestKey: string;
    kind: "create" | "reschedule";
    placementId?: string;
    expectedPlacementRevision?: number;
    commandDigest: string;
    schedulingIntentDigest: string;
    sessionHash: string;
    sessionKeyId: string;
    material: PlacementSnapshot;
    materialDigest: string;
    selectedHashtag: string;
    technical: { receiptId: string; technicalDigest: string };
    credential: InstagramReviewCredentialMetadata;
    use: { manifest: InstagramOperatorUseManifest; hash: string };
    deadlineAtMs: number;
  },
): Promise<InstagramReviewOriginal> {
  const sourceVersion = input.material.accountSourceVersion;
  if (
    !sourceVersion ||
    !input.material.campaignId ||
    !input.material.campaignVersion ||
    !input.material.campaignBriefId ||
    !input.material.assetVersion ||
    !input.material.immutableObjectVersion
  )
    throw new Error("instagram_actual_material_missing");
  const requestId = randomUUID(),
    attemptId = randomUUID(),
    credential = input.credential;
  const preparedAudit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "publishing.instagram.review_prepared",
    targetType: "instagram_review_request",
    targetId: requestId,
    metadata: { kind: input.kind },
  });
  const attemptAudit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "publishing.instagram.tag_attempted",
    targetType: "instagram_hashtag_attempt",
    targetId: attemptId,
    metadata: { origin: "review" },
  });
  await tx.execute(sql`INSERT INTO publishing_instagram_review_requests(id,workspace_id,request_key,protocol,actor_user_id,actor_session_hash,session_key_id,command_digest,scheduling_intent_digest,kind,placement_id,expected_placement_revision,account_id,account_revision,account_source_version,credential_id,credential_revision,credential_fingerprint,app_id,graph_version,product,facebook_user_id,page_id,professional_subject,campaign_id,campaign_version,campaign_brief_id,material_digest,approved_hashtag,required_disclosures,use_manifest_hash,contract_revision,started_at,deadline_at,max_gets,dispatch_generation,audit_id,request_hash,operator_use_manifest,material_canonical,media_id,media_version,media_object_version_digest,media_checksum_sha256,media_bytes,technical_receipt_id,technical_digest,derived_approval_id,creative_version_id,source_revision)
 VALUES(${requestId}::uuid,${current.workspaceId}::uuid,${input.requestKey}::uuid,'instagram_review_request_v1',${current.actor.userId}::uuid,${input.sessionHash},${input.sessionKeyId},${input.commandDigest},${input.schedulingIntentDigest},${input.kind},${input.placementId ?? null}::uuid,${input.expectedPlacementRevision ?? null},${credential.accountId}::uuid,${credential.accountRevision}::bigint,${input.material.accountSourceVersion},${credential.credentialId}::uuid,${credential.credentialRevision}::bigint,${credential.credentialFingerprint},${credential.appId},${credential.graphVersion},'instagram_facebook_login_page_linked',${credential.facebookUserId},${credential.pageId},${credential.professionalAccountId},${input.material.campaignId}::uuid,${input.material.campaignVersion},${input.material.campaignBriefId}::uuid,${input.materialDigest},${input.selectedHashtag},ARRAY['synthetic_media']::text[],${input.use.hash},${input.use.manifest.graphContractSha256},clock_timestamp(),${new Date(input.deadlineAtMs).toISOString()}::timestamptz,7,1,${preparedAudit}::uuid,${"0".repeat(64)},${JSON.stringify(input.use.manifest)}::jsonb,${canonicalSnapshot(input.material)},${input.material.mediaId}::uuid,${input.material.assetVersion}::integer,${createHash("sha256").update(input.material.immutableObjectVersion!).digest("hex")},${input.material.mediaSha256},${input.material.mediaBytes},${input.technical.receiptId}::uuid,${input.technical.technicalDigest},${input.material.executionApprovalId}::uuid,${input.material.creativeVersionId}::uuid,${input.material.sourceRevision})`);
  const [request] = await tx.execute(
    sql`SELECT request_hash FROM publishing_instagram_review_requests WHERE workspace_id=${current.workspaceId}::uuid AND id=${requestId}::uuid`,
  );
  if (!request) throw new Error("instagram_original_prepare_missing");
  // Last lock domain is the shared provider subject/app bucket. All tenant and
  // audit writes above precede it; no tenant lookup follows until COMMIT.
  await tx.execute(
    sql`INSERT INTO publishing_instagram_hashtag_buckets(id,product,app_id,professional_subject) VALUES(${randomUUID()}::uuid,'instagram_facebook_login_page_linked',${credential.appId},${credential.professionalAccountId}) ON CONFLICT(product,professional_subject) DO NOTHING`,
  );
  const [bucket] = await tx.execute(
    sql`SELECT id FROM publishing_instagram_hashtag_buckets WHERE product='instagram_facebook_login_page_linked' AND professional_subject=${credential.professionalAccountId} FOR UPDATE`,
  );
  if (!bucket) throw new Error("instagram_bucket_missing");
  const [original] =
    await tx.execute(sql`INSERT INTO publishing_instagram_hashtag_attempts(id,bucket_id,workspace_id,origin_kind,review_request_id,approved_hashtag,unresolved_query_hash,request_digest,credential_fingerprint,use_manifest_hash,prepared_at,original_deadline_at,count_until,audit_id,intent_hash)
 VALUES(${attemptId}::uuid,${String(bucket.id)}::uuid,${current.workspaceId}::uuid,'review',${requestId}::uuid,${input.selectedHashtag},encode(digest(convert_to(${input.selectedHashtag},'UTF8'),'sha256'),'hex'),${String(request.request_hash)},${credential.credentialFingerprint},${input.use.hash},clock_timestamp(),${new Date(input.deadlineAtMs).toISOString()}::timestamptz,${new Date(input.deadlineAtMs).toISOString()}::timestamptz+interval '168 hours',${attemptAudit}::uuid,${"0".repeat(64)}) RETURNING id`);
  if (!original) throw new Error("instagram_attempt_prepare_missing");
  // Return only the already-known immutable locator. The caller reloads actual
  // rows in a new bounded transaction AFTER acknowledged COMMIT.
  return Object.freeze({
    id: requestId,
    workspace_id: current.workspaceId,
    request_key: input.requestKey,
    actor_user_id: current.actor.userId,
    actor_session_hash: input.sessionHash,
    session_key_id: input.sessionKeyId,
    command_digest: input.commandDigest,
    scheduling_intent_digest: input.schedulingIntentDigest,
    kind: input.kind,
    placement_id: input.placementId ?? null,
    expected_placement_revision: input.expectedPlacementRevision ?? null,
    account_id: credential.accountId,
    account_revision: credential.accountRevision,
    account_source_version: sourceVersion,
    credential_id: credential.credentialId,
    credential_revision: credential.credentialRevision,
    credential_fingerprint: credential.credentialFingerprint,
    app_id: credential.appId,
    graph_version: credential.graphVersion,
    facebook_user_id: credential.facebookUserId,
    page_id: credential.pageId,
    professional_subject: credential.professionalAccountId,
    campaign_id: input.material.campaignId!,
    campaign_version: input.material.campaignVersion!,
    campaign_brief_id: input.material.campaignBriefId!,
    derived_approval_id: input.material.executionApprovalId!,
    technical_receipt_id: input.technical.receiptId,
    technical_digest: input.technical.technicalDigest,
    material_digest: input.materialDigest,
    approved_hashtag: input.selectedHashtag,
    required_disclosures: ["synthetic_media"],
    use_manifest_hash: input.use.hash,
    contract_revision: input.use.manifest.graphContractSha256,
    request_hash: String(request.request_hash),
    execution_state: "prepared",
    deadline_live: true,
    attempt_id: attemptId,
    deadline_at_text: new Date(input.deadlineAtMs).toISOString(),
  });
}
export async function writeInstagramReviewReceipt(
  tx: AppTx,
  current: WorkspaceContext,
  original: InstagramReviewOriginal,
  facts: InstagramReviewFacts,
  credential: InstagramReviewCredentialMetadata,
  quotaObservedAt: string,
) {
  const resolutionId = randomUUID(),
    receiptId = randomUUID();
  const resolutionAudit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "publishing.instagram.hashtag_resolved",
    targetType: "instagram_hashtag_resolution",
    targetId: resolutionId,
    metadata: {},
  });
  await tx.execute(sql`INSERT INTO publishing_instagram_hashtag_resolutions(id,workspace_id,attempt_id,protocol,approved_hashtag,hashtag_id,app_id,professional_subject,graph_version,observed_at,audit_id,result_hash)
 VALUES(${resolutionId}::uuid,${current.workspaceId}::uuid,${original.attempt_id}::uuid,'instagram_hashtag_resolution_v1',${original.approved_hashtag},${facts.hashtagId},${original.app_id},${original.professional_subject},'v27.0',clock_timestamp(),${resolutionAudit}::uuid,${"0".repeat(64)})`);
  const receiptAudit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "publishing.instagram.reviewed",
    targetType: "instagram_review_receipt",
    targetId: receiptId,
    metadata: {},
  });
  const [receipt] =
    await tx.execute(sql`WITH observed AS (SELECT clock_timestamp() AS at) INSERT INTO publishing_instagram_review_receipts(id,workspace_id,request_id,protocol,actor_user_id,actor_session_hash,session_key_id,account_id,account_revision,account_source_version,credential_id,credential_revision,credential_fingerprint,app_id,graph_version,facebook_user_id,page_id,professional_subject,page_tasks,granted_scopes,user_expires_at,campaign_id,campaign_version,campaign_brief_id,material_digest,approved_hashtag,hashtag_id,required_disclosures,tag_attempt_id,resolution_id,access_probe_hash,use_manifest_hash,contract_revision,observed_at,expires_at,audit_id,result_hash,quota_usage,quota_total,quota_duration,quota_observed_at,technical_receipt_id,technical_digest,derived_approval_id)
 SELECT ${receiptId}::uuid,r.workspace_id,r.id,'instagram_reels_review_v1',r.actor_user_id,r.actor_session_hash,r.session_key_id,r.account_id,r.account_revision,r.account_source_version,r.credential_id,r.credential_revision,r.credential_fingerprint,r.app_id,r.graph_version,r.facebook_user_id,r.page_id,r.professional_subject,ARRAY[${sql.join(
   facts.pageTasks.map((value) => sql`${value}`),
   sql`, `,
 )}]::text[],ARRAY[${sql.join(
   facts.grantedScopes.map((value) => sql`${value}`),
   sql`, `,
 )}]::text[],${credential.userExpiresAt}::timestamptz,r.campaign_id,r.campaign_version,r.campaign_brief_id,r.material_digest,r.approved_hashtag,${facts.hashtagId},r.required_disclosures,${original.attempt_id}::uuid,${resolutionId}::uuid,encode(digest(convert_to(jsonb_build_object('protocol','instagram_tag_access_v1','hashtagId',${facts.hashtagId}::text,'originalSubject',r.professional_subject,'appId',r.app_id,'version',r.graph_version)::text,'UTF8'),'sha256'),'hex'),r.use_manifest_hash,r.contract_revision,observed.at,observed.at+interval '5 minutes',${receiptAudit}::uuid,${"0".repeat(64)},${facts.quota.usage},${facts.quota.total},86400,${quotaObservedAt}::timestamptz,r.technical_receipt_id,r.technical_digest,r.derived_approval_id
 FROM publishing_instagram_review_requests r CROSS JOIN observed WHERE r.workspace_id=${current.workspaceId}::uuid AND r.id=${original.id}::uuid RETURNING id,result_hash,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at`);
  if (!receipt) throw new Error("instagram_review_receipt_missing");
  return {
    id: String(receipt.id),
    digest: String(receipt.result_hash),
    expiresAt: String(receipt.expires_at),
  };
}
