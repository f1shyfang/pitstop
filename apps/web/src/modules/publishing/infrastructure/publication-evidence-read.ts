import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { publicationEvidenceResponseSchema } from "../application/publication-evidence-view";
import { publicationCardinalityAnomaly } from "./publication-cardinality";

const cursorSchema = z.strictObject({
  workspaceId: z.uuid(),
  placementId: z.uuid(),
  operationId: z.uuid(),
  version: z.string(),
  revision: z.string().regex(/^[a-f0-9]{64}$/u),
  after: z.string().regex(/^[0-9]{1,20}$/u),
});
function conflict(): never {
  throw new IdentityError(
    "CONFLICT",
    "Public evidence changed. Refresh delivery details.",
  );
}
/** Only public display facts leave this read. Cursor is a scoped position, not
 * authorization. A changed complete ID set restarts pagination without loss. */
export async function projectPublicationEvidence(
  tx: AppTx,
  workspaceId: string,
  placementId: string,
  rawCursor?: string,
) {
  const [op] = await tx.execute(
    sql`SELECT o.id,o.protocol,o.version::text,r.state AS reservation_state FROM publishing_pilot_post_operations o JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id WHERE o.workspace_id=${workspaceId}::uuid AND o.placement_id=${placementId}::uuid ORDER BY o.placement_revision DESC LIMIT 1`,
  );
  if (!op || op.protocol !== "pilot_publishing_post_v2")
    throw new IdentityError(
      "NOT_FOUND",
      "TikTok public evidence is unavailable.",
    );
  let cursor: z.infer<typeof cursorSchema> | null = null;
  if (rawCursor)
    try {
      if (rawCursor.length > 2048) conflict();
      cursor = cursorSchema.parse(
        JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8")),
      );
      if (
        Buffer.from(JSON.stringify(cursor)).toString("base64url") !==
          rawCursor ||
        cursor.workspaceId !== workspaceId ||
        cursor.placementId !== placementId ||
        cursor.operationId !== op.id ||
        cursor.version !== op.version
      )
        conflict();
    } catch {
      conflict();
    }
  const [result] = await tx.execute(sql`WITH receipts AS (
    SELECT r.provider_receipt AS receipt FROM publishing_pilot_post_outcomes r WHERE r.workspace_id=${workspaceId}::uuid AND r.operation_id=${op.id}::uuid AND r.protocol='pilot_publishing_post_v2' AND (r.kind='public' OR (r.kind='unknown' AND r.reason='public_cardinality_unavailable'))
    UNION ALL
    SELECT e.redacted_evidence->'outcome'->'providerReceipt' FROM publishing_evidence_inbox e JOIN publishing_pilot_post_operations o ON o.workspace_id=e.workspace_id AND o.job_id=e.job_id AND o.id=${op.id}::uuid JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.job_fence=e.fence WHERE e.workspace_id=${workspaceId}::uuid AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=o.id::text AND (e.redacted_evidence->'outcome'->>'kind'='public' OR (e.redacted_evidence->'outcome'->>'kind'='unknown' AND e.redacted_evidence->'outcome'->>'reason'='public_cardinality_unavailable'))
  ), ids AS (
    SELECT DISTINCT v#>>'{}' AS id FROM receipts CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(receipt->'publicIds')='array' THEN receipt->'publicIds' ELSE '[]'::jsonb END) v WHERE receipt->>'protocol'='tiktok_direct_status_v1' AND jsonb_typeof(v)='string' AND v#>>'{}' ~ '^[0-9]{1,20}$'
  ), page AS (SELECT id FROM ids WHERE ${cursor?.after ?? null}::text IS NULL OR id COLLATE "C">${cursor?.after ?? null}::text COLLATE "C" ORDER BY id COLLATE "C" LIMIT 101)
  SELECT encode(digest(coalesce((SELECT string_agg(id,',' ORDER BY id COLLATE "C") FROM ids),''),'sha256'),'hex') AS revision,coalesce((SELECT jsonb_agg(id ORDER BY id COLLATE "C") FROM page),'[]'::jsonb) AS ids`);
  if (cursor?.revision && cursor.revision !== result?.revision) conflict();
  const all = z.array(z.string()).parse(result?.ids),
    hasMore = all.length > 100,
    publicIds = all.slice(0, 100);
  const page = {
    protocol: "tiktok_public_evidence_view_v1" as const,
    operationId: String(op.id),
    version: String(op.version),
    publicIds,
    cardinalityAttention: await publicationCardinalityAnomaly(
      tx,
      workspaceId,
      String(op.id),
    ),
    reservationState: op.reservation_state,
    hasMore,
  };
  const nextCursor = hasMore
    ? Buffer.from(
        JSON.stringify({
          workspaceId,
          placementId,
          operationId: op.id,
          version: op.version,
          revision: result?.revision,
          after: publicIds.at(-1),
        }),
      ).toString("base64url")
    : null;
  return publicationEvidenceResponseSchema.parse({ page, nextCursor });
}
export async function publicationEvidence(
  workspaceId: string,
  placementId: string,
  cursor?: string,
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    (tx) => projectPublicationEvidence(tx, workspaceId, placementId, cursor),
  );
}
