import { type SQL, sql } from "drizzle-orm";

// Match the existing purge and delivery contracts at the database's exact
// transaction clock. A new revision or status update never renews content.
export const evidenceContentDue = (workspace: SQL, id: SQL) => sql`EXISTS (
  SELECT 1 FROM intelligence_evidence_revisions retention_revision
  WHERE retention_revision.workspace_id=${workspace}
    AND retention_revision.evidence_id=${id}
    AND retention_revision.captured_at<=CURRENT_TIMESTAMP-interval '365 days'
)`;
export const insightContentDue = (workspace: SQL, id: SQL, createdAt: SQL) =>
  sql`(${createdAt}<=CURRENT_TIMESTAMP-interval '365 days' OR EXISTS (
    SELECT 1 FROM intelligence_insight_sources retention_source
    WHERE retention_source.workspace_id=${workspace} AND retention_source.insight_id=${id}
      AND ${evidenceContentDue(sql`retention_source.workspace_id`, sql`retention_source.evidence_id`)}
  ))`;

// Keep only content-free, already-authorized management facts. Never spread an
// expired row: future metadata columns must not accidentally become readable.
export function visibleEvidence(row: Record<string, unknown>) {
  if (row.expired !== true) {
    const { expired: _, ...current } = row;
    return current;
  }
  return {
    id: row.id,
    kind: row.kind,
    origin: row.origin,
    sourceClass: row.sourceClass,
    current_revision: row.current_revision,
    version: row.version,
    created_at: row.created_at,
    captured_at: row.captured_at,
    ...(row.cursorTime ? { cursorTime: row.cursorTime } : {}),
    expired: true,
    excerpt: "",
    reference_url: null,
    observed_at: null,
    provider: null,
    provider_version: null,
    external_id: null,
    windowStart: null,
    windowEnd: null,
    limitations: null,
  };
}
export function visibleInsight(row: Record<string, unknown>) {
  if (row.expired !== true) {
    const { expired: _, ...current } = row;
    return current;
  }
  return {
    id: row.id,
    kind: row.kind,
    derivation: row.derivation,
    status: row.status,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    expired: true,
    title: "Expired insight",
    body: "",
    sources: [],
    windowStart: null,
    windowEnd: null,
    limitations: null,
    method: null,
    sampleCount: null,
  };
}
