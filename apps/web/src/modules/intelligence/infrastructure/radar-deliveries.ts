import { sql } from "drizzle-orm";

// Assign immutable positions before checking today's access. Withheld rows
// still occupy their original slots. A change on page 1 cannot shift, skip
// or duplicate a readable observation on page 2.
export function competitorDeliveryPage(
  workspaceId: string,
  jobId: string,
  page: number,
) {
  const offset = (page - 1) * 100;
  return sql`WITH ranked AS (
    SELECT d.*,row_number() OVER(ORDER BY d.child_ordinal,d.evidence_id,d.revision,d.delivery_id) AS position
      FROM intelligence_research_deliveries d
      WHERE d.workspace_id=${workspaceId}::uuid AND d.job_id=${jobId}::uuid
        AND d.target_type='competitor' AND d.usability_protocol='persisted-source-observation/v1'
  ), visible AS (
    SELECT d.position,r.evidence_id AS id,r.revision AS captured_revision,
      e.current_revision,r.excerpt,r.reference_url,r.captured_at,r.observed_at,
      r.source_class,c.id AS competitor_id,d.target_version,c.version AS current_target_version
      FROM ranked d
      JOIN intelligence_research_batches b
        ON b.workspace_id=d.workspace_id AND b.job_id=d.job_id AND b.id=d.batch_id
        AND (b.child_ordinal=d.child_ordinal OR b.child_ordinal IS NULL)
      JOIN intelligence_batch_observations bo
        ON bo.workspace_id=b.workspace_id AND bo.batch_id=b.id
        AND bo.target_type=d.target_type AND bo.target_id=d.target_id AND bo.target_version=d.target_version
        AND bo.competitor_id=d.target_id AND bo.evidence_id=d.evidence_id AND bo.revision=d.revision
      JOIN intelligence_competitors c
        ON c.workspace_id=bo.workspace_id AND c.id=bo.competitor_id AND c.version=bo.target_version AND c.archived_at IS NULL
      JOIN intelligence_evidence e
        ON e.workspace_id=bo.workspace_id AND e.id=bo.evidence_id AND e.current_revision=bo.revision
        AND e.redacted_at IS NULL AND e.origin='provider' AND e.kind='competitor_ad' AND e.provider='meta_ad_library'
      JOIN intelligence_evidence_revisions r
        ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=bo.revision
        AND r.origin='provider' AND r.source_class='competitor_ad'
        AND r.provider=e.provider AND r.provider_version=e.provider_version
      WHERE length(btrim(r.excerpt))>0 AND r.reference_url IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM intelligence_evidence_revisions old
        WHERE old.workspace_id=e.workspace_id AND old.evidence_id=e.id
          AND old.captured_at<=CURRENT_TIMESTAMP-interval '365 days')
  )
  SELECT (SELECT count(*)::int FROM ranked) AS delivered,
    count(*)::int AS readable,
    COALESCE(jsonb_agg(jsonb_build_object(
      'id',id,'kind','competitor_ad','captured_revision',captured_revision,
      'current_revision',current_revision,'sourceClass',source_class,
      'excerpt',excerpt,'reference_url',reference_url,'captured_at',captured_at,'observed_at',observed_at,
      'competitor_id',competitor_id,'target_version',target_version,'current_target_version',current_target_version,
      'stale',false
    ) ORDER BY position) FILTER (WHERE position>${offset} AND position<=${offset + 100}),'[]'::jsonb) AS observations
    FROM visible`;
}

// Read every unresolved hold, even after its last target has been archived.
// A live dispatch is still running. Only report uncertainty after its fence
// is no longer current, or its authorization or job lease has expired.
export function openCompetitorRefreshes(workspaceId: string) {
  return sql`SELECT j.id,j.state,(o.cancel_requested_at IS NOT NULL) AS "cancelRequested",
    o.planned_count AS "plannedCount", count(f.terminal_id)::int AS "completedCount",
    count(a.dispatch_id) FILTER (WHERE f.terminal_id IS NULL AND
      (a.execution_lease_until<=clock_timestamp() OR a.execution_fence IS DISTINCT FROM j.fencing_token
      OR (j.lease_until>clock_timestamp()) IS NOT TRUE))::int AS "unknownCount"
    FROM intelligence_pilot_research_operations o
    JOIN intelligence_research_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id AND j.accounting_protocol=o.protocol
    JOIN intelligence_research_children child ON child.workspace_id=o.workspace_id AND child.job_id=o.job_id
    LEFT JOIN intelligence_research_authorizations a ON a.workspace_id=child.workspace_id AND a.job_id=child.job_id AND a.child_ordinal=child.child_ordinal
    LEFT JOIN intelligence_research_finalities f ON f.workspace_id=child.workspace_id AND f.job_id=child.job_id AND f.child_ordinal=child.child_ordinal
    WHERE j.workspace_id=${workspaceId}::uuid AND j.type='competitor_ads'
      AND j.accounting_protocol='pilot_research_v1' AND o.final_revision_id IS NULL
    GROUP BY j.id,j.state,j.queued_at,o.cancel_requested_at,o.planned_count
    ORDER BY j.queued_at DESC,j.id DESC`;
}
