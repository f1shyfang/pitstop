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
  const [row] = await tx.execute(sql`SELECT
   EXISTS(SELECT 1 FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id WHERE o.workspace_id=${workspaceId}::uuid AND o.protocol='pilot_publishing_post_v2' AND r.kind='unknown' AND r.reason='public_cardinality_unavailable' AND (${operationId ?? null}::uuid IS NULL OR o.id=${operationId ?? null}::uuid))
   OR EXISTS(SELECT 1 FROM publishing_pilot_post_operations o JOIN publishing_evidence_inbox e ON e.workspace_id=o.workspace_id AND e.job_id=o.job_id WHERE o.workspace_id=${workspaceId}::uuid AND o.protocol='pilot_publishing_post_v2' AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=o.id::text AND e.redacted_evidence->'outcome'->>'kind'='unknown' AND e.redacted_evidence->'outcome'->>'reason'='public_cardinality_unavailable' AND (${operationId ?? null}::uuid IS NULL OR o.id=${operationId ?? null}::uuid)) AS present`);
  return row?.present === true;
}
export async function assertPublicationCardinalityAvailable(
  tx: AppTx,
  workspaceId: string,
) {
  if (await publicationCardinalityAnomaly(tx, workspaceId))
    throw new PublishingError(
      "CONFLICT",
      "TikTok reported multiple public posts for an original direct delivery. New confirmations and content dispatch are blocked while that delivery needs attention. Existing evidence and holds are preserved.",
    );
}
