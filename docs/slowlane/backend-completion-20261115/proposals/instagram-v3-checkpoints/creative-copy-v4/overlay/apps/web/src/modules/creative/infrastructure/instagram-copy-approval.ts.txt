import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { registerAuditActions } from "@/lib/audit";
import { type AppDb, getDb } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { CreativeTransaction } from "@/modules/creative/domain/contracts";
import {
  readBoundedJson,
  sharedIdentityErrorResponse,
} from "@/modules/creative/presentation/http-utils";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import { createInstagramCopyBudget } from "./instagram-copy-budget";
import { createInstagramCopyIdentity } from "./instagram-copy-identity";
import { loadInstagramCopyParentInTransaction } from "./instagram-copy-parent";

const uuid = z.string().uuid(),
  sha = z.string().regex(/^[a-f0-9]{64}$/);
const command = z
  .object({
    creativeVersionId: uuid,
    expectedVariantVersion: z.number().int().positive(),
    expectedAnnotationRevisionId: uuid,
    expectedAnnotationHeadVersion: z.number().int().positive(),
    expectedSourceVersion: sha,
    consent: z.literal("approve_instagram_derived_copy_v1"),
  })
  .strict();
registerAuditActions("creative", {
  "media.instagram_copy.approved": { targetType: "media", metadata: {} },
});
function denied(): never {
  throw new IdentityError(
    "CONFLICT",
    "The compatible copy or its annotation changed. View the new copy again.",
  );
}
function unavailable(): never {
  throw new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "The compatible copy approval is unavailable.",
  );
}
async function key(keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) unavailable();
  const keyring = publishingKeyringFromEnvironment(),
    bytes = await keyring?.getKey(keyId);
  if (bytes?.byteLength !== 32) unavailable();
  return bytes;
}
function response(data: unknown, status = 200) {
  return Response.json(
    { data },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}
function safeApproval(row: Record<string, unknown>) {
  return {
    approvalId: row.id,
    distributionProtocol: "creative_instagram_derived_v1",
    mediaId: row.media_id,
    assetVersion: String(row.media_version),
    creativeVersionId: row.creative_version_id,
    sourceVersion: row.source_version,
    annotationRevisionId: row.annotation_revision_id,
    mandatoryDisclosures: row.mandatory_disclosures,
  };
}
async function currentMaterial(
  tx: CreativeTransaction,
  workspaceId: string,
  mediaId: string,
  creativeVersionId: string,
) {
  if (!tx.appTx || !tx.workspaceContext) unavailable();
  const [parent] = await tx.unsafe<Record<string, unknown>>(
    `SELECT p.parent_provenance,p.parent_creative_version_id,p.source_media_id,p.source_media_version FROM creative_instagram_copy_preparations p JOIN creative_instagram_technical_receipts t ON t.workspace_id=p.workspace_id AND t.preparation_id=p.id WHERE p.workspace_id=$1 AND t.media_id=$2 AND p.source_kind='generated' AND p.parent_creative_version_id=$3 AND p.state='ready' FOR SHARE OF p,t`,
    [workspaceId, mediaId, creativeVersionId],
  );
  if (!parent) denied();
  const actual = await loadInstagramCopyParentInTransaction(
    tx.appTx,
    {
      kind: "user",
      actor: tx.workspaceContext.actor,
      workspace: tx.workspaceContext,
    },
    {
      creativeVersionId,
      assetId: String(parent.source_media_id),
      assetVersion: String(parent.source_media_version),
    },
  );
  if (canonicalJson(actual) !== canonicalJson(parent.parent_provenance))
    denied();
  const [row] = await tx.unsafe<{
    material: Record<string, unknown>;
    source_version: string;
    caption: string;
  }>(
    `SELECT creative_instagram_copy_material($1::uuid,$2::uuid,$3::uuid) AS material,encode(digest(creative_instagram_copy_material($1::uuid,$2::uuid,$3::uuid)::text,'sha256'),'hex') AS source_version,a.caption FROM creative_variants v JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id JOIN creative_annotation_heads h ON h.workspace_id=v.workspace_id AND h.variant_id=v.id JOIN creative_annotation_revisions a ON a.workspace_id=h.workspace_id AND a.variant_id=h.variant_id AND a.id=h.revision_id JOIN creative_media m ON m.workspace_id=v.workspace_id AND m.id=$2 WHERE v.workspace_id=$1 AND v.id=$3 AND v.lifecycle<>'archived' AND c.archived_at IS NULL FOR SHARE OF v,c,h,a,m`,
    [workspaceId, mediaId, creativeVersionId],
  );
  if (!row?.material || !row.source_version) denied();
  return row;
}
export function createInstagramCopyApprovalHandlers(db: AppDb) {
  async function run(request: Request) {
    const budget = createInstagramCopyBudget(request.signal, 15_000);
    try {
      const match = new URL(request.url).pathname.match(
        /^\/api\/workspaces\/([^/]+)\/creative\/media\/([^/]+)\/instagram-copy\/approval$/,
      );
      if (!match || !["GET", "POST"].includes(request.method))
        return new Response(null, {
          status: 404,
          headers: { "cache-control": "private, no-store" },
        });
      const workspaceId = uuid.parse(decodeURIComponent(match[1])),
        mediaId = uuid.parse(decodeURIComponent(match[2]));
      const identity = createInstagramCopyIdentity(db, workspaceId, budget);
      if (request.method === "GET") {
        const params = new URL(request.url).searchParams;
        if ([...params].length !== 1 || !params.has("creativeVersionId"))
          throw new z.ZodError([]);
        const creativeVersionId = uuid.parse(params.get("creativeVersionId"));
        return await identity.withWorkspaceRead(
          request,
          async (_principal, tx) => {
            const current = await currentMaterial(
                tx,
                workspaceId,
                mediaId,
                creativeVersionId,
              ),
              m = current.material;
            return response({
              distributionProtocol: "creative_instagram_derived_v1",
              creativeVersionId,
              variantVersion: m.variantVersion,
              annotationRevisionId: m.annotationRevisionId,
              annotationRevision: m.annotationRevision,
              annotationHeadVersion: m.annotationHeadVersion,
              caption: current.caption,
              sourceVersion: current.source_version,
              media: {
                id: mediaId,
                version: m.mediaVersion,
                mimeType: "video/mp4",
                bytes: m.byteSize,
                width: m.width,
                height: m.height,
                durationMs: m.durationMs,
              },
              technicalReceipt: {
                id: m.technicalReceiptId,
                digest: m.technicalDigest,
                policy: "creative-instagram-h264-copy-v1",
              },
              mandatoryDisclosures: m.mandatoryDisclosures,
              consent: "approve_instagram_derived_copy_v1",
            });
          },
        );
      }
      identity.guardMutation(request);
      const body = command.parse(await readBoundedJson(request, 2000)),
        requestKey = uuid.parse(request.headers.get("Idempotency-Key"));
      return await identity.withWorkspaceMutation(
        request,
        "member",
        async (principal, tx) => {
          const actor = tx.workspaceContext?.actor;
          if (!actor) unavailable();
          const [existing] = await tx.unsafe<Record<string, unknown>>(
            `SELECT * FROM creative_instagram_copy_approvals WHERE workspace_id=$1 AND actor_user_id=$2 AND request_key=$3 FOR SHARE`,
            [workspaceId, principal.actorId, requestKey],
          );
          const keyId = existing
              ? String(existing.session_key_id)
              : (process.env.PUBLISHING_KEYRING_ACTIVE_ID ?? ""),
            bytes = await key(keyId);
          budget.remaining();
          const sessionHash = createHmac("sha256", bytes)
            .update(
              canonicalJson({
                protocol: "creative-instagram-derived-approval-session-v1",
                workspaceId,
                actorId: actor.userId,
                sessionId: actor.sessionId,
              }),
            )
            .digest("hex");
          const requestDigest = createHmac("sha256", bytes)
            .update(
              canonicalJson({
                protocol: "creative-instagram-derived-approval-command-v1",
                workspaceId,
                mediaId,
                actorId: actor.userId,
                sessionHash,
                requestKey,
                body,
              }),
            )
            .digest("hex");
          if (existing) {
            if (
              existing.actor_session_hash !== sessionHash ||
              existing.request_digest !== requestDigest ||
              existing.media_id !== mediaId
            )
              throw new IdentityError(
                "CONFLICT",
                "The approval request belongs to a different command or session.",
              );
            return response(safeApproval(existing));
          }
          const current = await currentMaterial(
              tx,
              workspaceId,
              mediaId,
              body.creativeVersionId,
            ),
            m = current.material;
          if (
            current.source_version !== body.expectedSourceVersion ||
            m.variantVersion !== body.expectedVariantVersion ||
            m.annotationRevisionId !== body.expectedAnnotationRevisionId ||
            m.annotationHeadVersion !== body.expectedAnnotationHeadVersion
          )
            throw new IdentityError(
              "CONFLICT",
              "The compatible copy or its annotation changed. View the new copy again.",
              409,
              { copyApproval: "fresh_review_required" },
            );
          await tx.audit?.({
            action: "media.instagram_copy.approved",
            targetType: "media",
            targetId: mediaId,
          });
          const [audit] = await tx.unsafe<{ id: string }>(
            `SELECT id FROM identity_audit_events WHERE workspace_id=$1 AND actor_user_id=$2 AND action='creative.media.instagram_copy.approved' AND actor_kind='user' AND target_type='media' AND target_id=$3 ORDER BY created_at DESC,id DESC LIMIT 1`,
            [workspaceId, principal.actorId, mediaId],
          );
          if (!audit) unavailable();
          const [created] = await tx.unsafe<Record<string, unknown>>(
            `INSERT INTO creative_instagram_copy_approvals(workspace_id,protocol,preparation_id,media_id,media_version,technical_receipt_id,technical_digest,parent_provenance_digest,creative_version_id,variant_version,annotation_revision_id,annotation_revision,annotation_head_version,actor_user_id,actor_session_hash,session_key_id,request_key,request_digest,source_version,disclosure_policy_revision,mandatory_disclosures,audit_event_id) VALUES($1,'creative_instagram_derived_approval_v1',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21) RETURNING *`,
            [
              workspaceId,
              m.preparationId,
              mediaId,
              m.mediaVersion,
              m.technicalReceiptId,
              m.technicalDigest,
              m.parentProvenanceDigest,
              body.creativeVersionId,
              m.variantVersion,
              m.annotationRevisionId,
              m.annotationRevision,
              m.annotationHeadVersion,
              principal.actorId,
              sessionHash,
              keyId,
              requestKey,
              requestDigest,
              current.source_version,
              m.disclosurePolicyRevision,
              JSON.stringify(m.mandatoryDisclosures),
              audit.id,
            ],
          );
          if (!created) unavailable();
          return response(safeApproval(created), 201);
        },
      );
    } catch (error) {
      const known = sharedIdentityErrorResponse(error);
      if (known) return known;
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return Response.json(
          {
            error: {
              code: "INVALID_REQUEST",
              message: "View and approve the exact current compatible copy.",
            },
          },
          { status: 400, headers: { "cache-control": "private, no-store" } },
        );
      return Response.json(
        {
          error: {
            code: "PROVIDER_UNAVAILABLE",
            message: "The compatible copy approval is unavailable.",
          },
        },
        { status: 503, headers: { "cache-control": "private, no-store" } },
      );
    }
  }
  return { GET: run, POST: run };
}
export async function instagramCopyApproval(request: Request) {
  return createInstagramCopyApprovalHandlers(getDb())[
    request.method === "GET" ? "GET" : "POST"
  ](request);
}
