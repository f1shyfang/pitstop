import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { instagramEvidenceResponseSchema } from "../application/instagram-evidence-view";

const cursorSchema = z.strictObject({
  workspaceId: z.uuid(),
  placementId: z.uuid(),
  operationId: z.uuid(),
  version: z.string(),
  revision: z.string().regex(/^[a-f0-9]{64}$/u),
  after: z.string().regex(/^[1-9][0-9]{0,63}$/u),
});
const changed = () =>
  new IdentityError(
    "CONFLICT",
    "Original Instagram evidence changed. Refresh delivery details.",
  );
/** Read projection only. It never interprets acceptance IDs as public, exposes
 * a container/credential/session, changes history or settles an allowance. */
export async function projectInstagramEvidence(
  tx: AppTx,
  workspaceId: string,
  placementId: string,
  rawCursor?: string,
) {
  const [operation] = await tx.execute(
    sql`SELECT o.id,o.version::text,o.state,r.state AS reservation_state FROM publishing_pilot_post_operations o JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id WHERE o.workspace_id=${workspaceId}::uuid AND o.placement_id=${placementId}::uuid AND o.protocol='pilot_publishing_post_v3' ORDER BY o.placement_revision DESC LIMIT 1`,
  );
  if (!operation)
    throw new IdentityError(
      "NOT_FOUND",
      "Original Instagram evidence is unavailable.",
    );
  let cursor: z.infer<typeof cursorSchema> | undefined;
  if (rawCursor) {
    try {
      if (rawCursor.length > 2048) throw changed();
      cursor = cursorSchema.parse(
        JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8")),
      );
      if (
        Buffer.from(JSON.stringify(cursor)).toString("base64url") !==
          rawCursor ||
        cursor.workspaceId !== workspaceId ||
        cursor.placementId !== placementId ||
        cursor.operationId !== operation.id ||
        cursor.version !== operation.version
      )
        throw changed();
    } catch {
      throw changed();
    }
  }
  const [facts] = await tx.execute(
    sql`WITH original AS(SELECT publishing_post_v3_original_locator_ids(${workspaceId}::uuid,${String(operation.id)}::uuid) AS ids),ids AS(SELECT value AS id FROM original CROSS JOIN LATERAL jsonb_array_elements_text(ids->'mediaIds')),display AS(SELECT id,EXISTS(SELECT 1 FROM publishing_instagram_public_receipts r WHERE r.workspace_id=${workspaceId}::uuid AND r.operation_id=${String(operation.id)}::uuid AND r.original_media_id=ids.id AND r.matched_media_id=ids.id AND r.result_hash=publishing_instagram_public_receipt_hash(r)) AS public FROM ids),page AS(SELECT * FROM display WHERE ${cursor?.after ?? null}::text IS NULL OR id COLLATE "C">${cursor?.after ?? null}::text COLLATE "C" ORDER BY id COLLATE "C" LIMIT 101) SELECT encode(digest(convert_to(coalesce((SELECT string_agg(id||':'||public::text,',' ORDER BY id COLLATE "C") FROM display),'')||':'||(SELECT ids->>'marked' FROM original),'UTF8'),'sha256'),'hex') AS revision,coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'publicObserved',public) ORDER BY id COLLATE "C") FROM page),'[]'::jsonb) AS media,publishing_post_v3_has_operation_locator_anomaly(${workspaceId}::uuid,${String(operation.id)}::uuid) AS conflict,EXISTS(SELECT 1 FROM display WHERE public) AS observed`,
  );
  if (cursor && cursor.revision !== facts?.revision) throw changed();
  const rows = z
      .array(z.object({ id: z.string(), publicObserved: z.boolean() }))
      .parse(facts?.media),
    hasMore = rows.length > 100,
    media = rows.slice(0, 100);
  const nextCursor = hasMore
    ? Buffer.from(
        JSON.stringify({
          workspaceId,
          placementId,
          operationId: operation.id,
          version: operation.version,
          revision: facts?.revision,
          after: media.at(-1)?.id,
        }),
      ).toString("base64url")
    : null;
  return instagramEvidenceResponseSchema.parse({
    page: {
      protocol: "instagram_original_evidence_view_v1",
      operationId: operation.id,
      version: operation.version,
      evidenceRevision: facts?.revision,
      state:
        facts?.conflict === true
          ? "original_locator_conflict"
          : facts?.observed === true
            ? "public_observed"
            : "unconfirmed",
      reservationState: operation.reservation_state,
      media,
      hasMore,
    },
    nextCursor,
  });
}
export async function instagramOriginalEvidence(
  workspaceId: string,
  placementId: string,
  cursor?: string,
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    (tx) => projectInstagramEvidence(tx, workspaceId, placementId, cursor),
  );
}
