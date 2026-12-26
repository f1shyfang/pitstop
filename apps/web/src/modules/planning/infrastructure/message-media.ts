import "server-only";
import { createHash } from "node:crypto";
import { resolveCustomSourceAttachmentEvidence } from "@/modules/creative/infrastructure/custom-source-attachment-evidence";
import type { CurrentBrandKitReference } from "../application/brand-snapshot";
import { PlanningError } from "../domain/contracts";
import type { MessageMedia } from "../domain/message-media";
import type { PlanningSqlConnection } from "./postgres-repository";

// Preserve the original no-media digest, including key order. The existing
// request receipt pins versions alongside the ordered IDs in planning_message_media.
// No storage key, preview URL, media bytes or attachment ID goes into the prompt.
export function messageDigest(
  text: string,
  intent: string,
  datasetQuery: string | null,
  brandReference: CurrentBrandKitReference | null,
  media?: MessageMedia[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        text,
        intent,
        ...(datasetQuery === null ? {} : { datasetQuery }),
        brandReference,
        ...(media
          ? {
              media: media.map(({ mediaId, version, kind }) => ({
                mediaId,
                version,
                kind,
              })),
            }
          : {}),
      }),
    )
    .digest("hex");
}

export async function authorizeMessageMedia(
  db: PlanningSqlConnection,
  workspaceId: string,
  refs: MessageMedia[],
) {
  if (!db.appTx)
    throw new PlanningError(
      "DEPENDENCY_UNAVAILABLE",
      "Studio verification is unavailable.",
      503,
    );
  for (const ref of refs.toSorted((a, b) =>
    a.mediaId.localeCompare(b.mediaId),
  )) {
    const source = await resolveCustomSourceAttachmentEvidence(db.appTx, {
      workspaceId,
      ...ref,
    });
    if (!source)
      throw new PlanningError(
        "NOT_FOUND",
        "An attachment is no longer available. Choose it again in Studio.",
        404,
      );
  }
}

export async function attachMessagePreviews(
  db: PlanningSqlConnection,
  workspaceId: string,
  items: Array<Record<string, unknown>>,
) {
  const ids = items
    .filter((item) => item.role === "user")
    .map((item) => item.id);
  if (!ids.length) return items;
  const { rows } = await db.query<{
    message_id: string;
    media_id: string;
    input_hash: string;
    brand_revision: string | null;
    dataset_query: string | null;
  }>(
    `
 SELECT mm.message_id,mm.media_id,r.input_hash,
   COALESCE(r.input->>'brandRevision',r.brand_knowledge_revision::text) AS brand_revision,
   r.input->>'datasetQuery' AS dataset_query
 FROM planning_message_media mm
 JOIN planning_messages m ON m.workspace_id=mm.workspace_id AND m.id=mm.message_id
 JOIN planning_requests r ON r.workspace_id=m.workspace_id AND r.id=m.request_id
 WHERE mm.workspace_id=$1 AND mm.message_id IN (SELECT value::uuid FROM jsonb_array_elements_text($2::jsonb))
 ORDER BY mm.message_id,mm.position`,
    [workspaceId, JSON.stringify(ids)],
  );
  if (!rows.length) return items;
  const current = await db.query<MessageMedia>(
    `
 SELECT m.id AS "mediaId",m.version,CASE WHEN m.mime LIKE 'image/%' THEN 'image' ELSE 'video' END AS kind
 FROM creative_media m
 JOIN billing_pilot_grants g ON g.workspace_id=m.workspace_id AND g.state='active' AND g.revoked_at IS NULL
 WHERE m.workspace_id=$1 AND m.id IN (SELECT value::uuid FROM jsonb_array_elements_text($2::jsonb))
 AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed'
 AND m.context IN ('composer','library','custom') AND m.source_job_id IS NULL
 AND m.storage_version IS NOT NULL AND m.checksum_sha256 IS NOT NULL`,
    [workspaceId, JSON.stringify(rows.map((r) => r.media_id))],
  );
  const ready = new Map(current.rows.map((r) => [r.mediaId, r]));
  return items.map((item) => {
    const matches = rows.filter((r) => r.message_id === item.id);
    const first = matches[0];
    if (!first) return item;
    const refs = matches.flatMap((r) => ready.get(r.media_id) ?? []);
    const digest = messageDigest(
      String(item.text),
      String(item.intent),
      first.dataset_query,
      first.brand_revision === null
        ? null
        : {
            kind: "current",
            expectedKnowledgeRevision: Number(first.brand_revision),
          },
      refs,
    );
    // Fail closed on any missing or changed member. Never substitute a later upload.
    return refs.length === matches.length && digest === first.input_hash
      ? { ...item, media: refs }
      : { ...item, mediaUnavailable: true };
  });
}
