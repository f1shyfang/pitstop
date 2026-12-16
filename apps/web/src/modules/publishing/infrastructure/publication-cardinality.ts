import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { PublishingError } from "../domain/errors";
/** Immutable original observations latch a provider contract anomaly. A later
 * response omitting an ID cannot erase known public posts or reopen admission. */
export async function publicationCardinalityAnomaly(
  tx: AppTx,
  workspaceId: string,
  operationId?: string,
) {
  // Row JSON keeps legacy V1 prefixes compatible before the additive32 columns.
  // Count IDs per exact original; never merge unrelated operations in a workspace.
  const [row] = await tx.execute(sql` WITH originals AS (
  SELECT o.id,o.workspace_id,o.job_id,to_jsonb(o)->>'provider_operation_id' AS publish_id
  FROM publishing_pilot_post_operations o
  WHERE o.workspace_id=${workspaceId}::uuid AND o.protocol='pilot_publishing_post_v2' AND (${operationId ?? null}::uuid IS NULL OR o.id=${operationId ?? null}::uuid)
 ), observations AS (
  SELECT o.id AS operation_id,o.publish_id,r.kind,r.reason,to_jsonb(r)->'provider_receipt' AS receipt
  FROM originals o JOIN publishing_pilot_post_outcomes r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
  JOIN publishing_pilot_post_phases p ON p.workspace_id=r.workspace_id AND p.operation_id=o.id AND p.id=r.phase_id AND p.job_fence=r.job_fence
  WHERE to_jsonb(r)->>'protocol'='pilot_publishing_post_v2' AND to_jsonb(p)->>'protocol'='pilot_publishing_post_v2'
  UNION ALL
  SELECT o.id,o.publish_id,e.redacted_evidence->'outcome'->>'kind',e.redacted_evidence->'outcome'->>'reason',e.redacted_evidence->'outcome'->'providerReceipt'
  FROM originals o JOIN publishing_evidence_inbox e ON e.workspace_id=o.workspace_id AND e.job_id=o.job_id
  JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.operation_id=o.id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.job_fence=e.fence
  WHERE to_jsonb(p)->>'protocol'='pilot_publishing_post_v2' AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=o.id::text
 )
 SELECT EXISTS(SELECT 1 FROM observations WHERE kind='unknown' AND reason='public_cardinality_unavailable')
 OR EXISTS(
  SELECT operation_id FROM observations
  CROSS JOIN LATERAL jsonb_array_elements(CASE
   WHEN (kind='public' OR (kind='unknown' AND reason='public_cardinality_unavailable'))
    AND receipt->>'protocol'='tiktok_direct_status_v1' AND receipt->>'publishId'=publish_id
    AND receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_typeof(receipt->'publicIds')='array'
   THEN receipt->'publicIds' ELSE '[]'::jsonb END) ids(value)
  WHERE jsonb_typeof(value)='string' AND value#>>'{}' ~ '^[0-9]{1,20}$'
  GROUP BY operation_id HAVING count(DISTINCT value#>>'{}')>1
 ) AS present`);
  if (row?.present === true) return true;
  // Catalog detection keeps actual registered V1/V2-only databases usable.
  // Absence never enables V3: its admission/phase protocol is unavailable.
  const [schema] = await tx.execute(
    sql`SELECT to_regprocedure('publishing_post_v3_has_workspace_locator_anomaly(uuid)') IS NOT NULL AS installed`,
  );
  if (schema?.installed !== true) return false;
  const [instagram] = operationId
    ? await tx.execute(
        sql`SELECT publishing_post_v3_has_operation_locator_anomaly(${workspaceId}::uuid,${operationId}::uuid) AS present`,
      )
    : await tx.execute(
        sql`SELECT publishing_post_v3_has_workspace_locator_anomaly(${workspaceId}::uuid) AS present`,
      );
  return instagram?.present === true;
}
export async function assertPublicationCardinalityAvailable(
  tx: AppTx,
  workspaceId: string,
) {
  if (await publicationCardinalityAnomaly(tx, workspaceId))
    throw new PublishingError(
      "CONFLICT",
      "A prior delivery needs manual review before new posts can be confirmed or sent. Recorded evidence and usage are preserved.",
    );
}
