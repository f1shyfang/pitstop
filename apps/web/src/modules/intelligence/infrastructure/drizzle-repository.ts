import { createHmac, randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import {
  type AudienceRowInput,
  canonicalAudienceRows,
} from "../application/audience-set";
import type {
  CompetitorDto,
  CompetitorInput,
  IntelligenceTransaction,
} from "../application/commands";
import {
  CONTENT_RETENTION_BATCH_LIMIT,
  type ContentRetentionCounts,
  type ContentRetentionOptions,
  type ContentRetentionSummary,
  ORDINARY_RECEIPT_OPERATIONS,
  type OrdinaryReceiptRetentionOptions,
} from "../application/content-retention";
import type { IntelligenceErasurePort } from "../application/erasure";
import type {
  Receipt,
  ReceiptKey,
  ReceiptStore,
} from "../application/idempotency";
import {
  classification,
  hypothesisDetails,
  type ManualEvidenceContent,
  type ManualEvidenceCreate,
  type ManualInsightContent,
  type ManualPeriod,
  observationPeriod,
  type StoredObservation,
} from "../application/manual-observation";
import type {
  ResearchInputSnapshot,
  ResearchType,
} from "../application/research";
import { IntelligenceError, normalizeWebsite } from "../domain/errors";
import {
  evidenceContentDue,
  insightContentDue,
  visibleEvidence,
  visibleInsight,
} from "./content-retention-visibility";
import { createIntelligenceErasurePort } from "./erasure-repository";
import { observationColumns } from "./manual-observation-columns";
import type { ProviderResult } from "./providers/shared";
import {
  competitorDeliveryPage,
  openCompetitorRefreshes,
} from "./radar-deliveries";

/** Structural subset implemented by Identity's AppTx (Postgres.js/Drizzle). */
export type AppTxExecutor = {
  execute<T = unknown>(query: SQL): Promise<{ rows?: T[] } | T[]>;
};
async function rows<T>(tx: AppTxExecutor, query: SQL): Promise<T[]> {
  const result = await tx.execute<T>(query);
  return Array.isArray(result) ? result : (result.rows ?? []);
}

function requireDistinctInsightSources(
  sources: readonly { evidenceId: string }[],
) {
  if (
    new Set(sources.map((source) => source.evidenceId.toLowerCase())).size !==
    sources.length
  )
    throw new IntelligenceError("validation", "duplicate_insight_source");
}

// A historical citation may have a head but no classified, readable revision.
// Inspect the cited row in the same workspace under the caller's source locks.
async function requireInsightSources(
  tx: AppTxExecutor,
  workspaceId: string,
  sources: ManualInsightContent["sources"],
  columns: typeof observationColumns,
  accepting = false,
) {
  if (sources.length < 1 || sources.length > 100)
    throw new IntelligenceError("conflict", "insight_sources_not_current");
  requireDistinctInsightSources(sources);
  for (const ref of sources) {
    const [current] = await rows<{ id: string; expired: boolean }>(
      tx,
      sql`SELECT e.id,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired FROM intelligence_evidence e
        JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id
          AND r.evidence_id=e.id AND r.revision=e.current_revision
        WHERE e.workspace_id=${workspaceId}::uuid AND e.id=${ref.evidenceId}::uuid
          AND e.current_revision=${ref.revision} AND e.redacted_at IS NULL
          AND e.origin=r.origin AND r.excerpt ~ '[^[:space:]]' AND (
            (r.origin='manual' AND e.provider IS NULL AND e.provider_version IS NULL
              AND r.provider IS NULL AND r.provider_version IS NULL AND (
                (e.kind='manual_customer' AND r.source_class IN ('manual_review','manual_observation'))
                OR (e.kind='trend_source' AND r.source_class='manual_observation'
                  AND ${columns.trendSource})))
            OR (r.origin='provider' AND e.provider=r.provider AND e.provider_version=r.provider_version
              AND r.provider_version ~ '[^[:space:]]'
              AND ((r.provider='tavily' AND r.source_class='discovered_source' AND e.kind IN ('manual_customer','trend_source'))
                OR (r.provider='meta_ad_library' AND r.source_class='competitor_ad' AND e.kind='competitor_ad'))))
        FOR SHARE OF e,r`,
    );
    if (!current)
      throw new IntelligenceError(
        "conflict",
        accepting ? "insight_sources_not_current" : "source_revision_changed",
      );
    if (current.expired)
      throw new IntelligenceError("conflict", "content_retention_due");
  }
}

// Actual admission stores query text in top-level array objects. Opaque accepted
// commitments live separately and are never modified by terminal retention.
const expiredTerminalQuery = sql`j.accounting_protocol IN ('legacy','pilot_research_v1')
  AND j.state IN ('succeeded','partial','failed','cancelled')
  AND j.finished_at IS NOT NULL AND j.finished_at<=CURRENT_TIMESTAMP-interval '24 hours'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.input_refs)='array' THEN j.input_refs ELSE '[]'::jsonb END) r(value) WHERE jsonb_typeof(r.value)='object' AND r.value ? 'query')`;

// The list and item GETs share the same persisted admission and cancellation
// flags. Command receipts never include findings or the submitted query.
const researchJobColumns = sql`j.id, j.type, j.state, j.provider, j.queued_at,
  j.started_at, j.finished_at, j.safe_reason, j.billing_state,
  (o.job_id IS NOT NULL AND j.type IN ('customer_sources','trend_sources')) AS "pilotSource",
  (o.cancel_requested_at IS NOT NULL) AS "cancelRequested"`;
const researchJobTable = sql`intelligence_research_jobs j
  LEFT JOIN intelligence_pilot_research_operations o
    ON o.workspace_id=j.workspace_id AND o.job_id=j.id
    AND o.protocol=j.accounting_protocol AND j.accounting_protocol='pilot_research_v1'`;

export class IntelligenceRepository
  implements IntelligenceTransaction, ReceiptStore<AppTxExecutor>
{
  constructor(
    private readonly sharedTransaction: <T>(
      workspaceId: string,
      run: (tx: AppTxExecutor) => Promise<T>,
    ) => Promise<T>,
    private readonly erasure: IntelligenceErasurePort<AppTxExecutor> = createIntelligenceErasurePort(),
  ) {}

  protected get observations() {
    return observationColumns;
  }

  async requireContentAvailable(tx: AppTxExecutor, workspaceId: string) {
    await this.erasure.requireContentAvailable(tx, workspaceId);
  }

  private async requireManualContent(
    tx: AppTxExecutor,
    workspaceId: string,
    excerpt: string,
    referenceUrl: string | null,
    period: ReturnType<typeof observationPeriod>,
  ) {
    const blocked = await this.erasure.suppressedContentIndices(
      tx,
      workspaceId,
      [
        {
          provider: null,
          providerVersion: null,
          externalId: null,
          excerpt,
          referenceUrl,
          payload: null,
          ...period,
        },
      ],
    );
    if (blocked.has(0))
      throw new IntelligenceError("conflict", "evidence_erased");
  }

  async withWorkspaceFence<T>(
    workspaceId: string,
    fn: (tx: AppTxExecutor) => Promise<T>,
  ) {
    return this.sharedTransaction(workspaceId, async (tx) => {
      await this.lockWorkspace(workspaceId, tx);
      return fn(tx);
    });
  }

  async lockWorkspace(workspaceId: string, tx?: AppTxExecutor): Promise<void> {
    if (!tx) throw new Error("transaction_required");
    await tx.execute(
      sql`INSERT INTO intelligence_workspace_state(workspace_id) VALUES (${workspaceId}::uuid) ON CONFLICT DO NOTHING`,
    );
    await tx.execute(
      sql`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid FOR UPDATE`,
    );
  }

  async listCompetitors(
    workspaceId: string,
    tx?: AppTxExecutor,
  ): Promise<CompetitorDto[]> {
    if (!tx) throw new Error("transaction_required");
    const found = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
      archived_at: Date | null;
      meta_page_id: string | null;
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,archived_at,meta_page_id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL ORDER BY created_at,id`,
    );
    return found.map((r) => ({
      id: r.id,
      name: r.name,
      website: r.normalized_website,
      description: r.description,
      metaPageId: r.meta_page_id,
      version: r.version,
      archivedAt: r.archived_at?.toISOString() ?? null,
    }));
  }

  async getCompetitor(
    tx: AppTxExecutor,
    workspaceId: string,
    id: string,
  ): Promise<CompetitorDto> {
    const [r] = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
      archived_at: Date | null;
      meta_page_id: string | null;
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,archived_at,meta_page_id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid`,
    );
    if (!r || r.archived_at) throw new IntelligenceError("not_found");
    return {
      id: r.id,
      name: r.name,
      website: r.normalized_website,
      description: r.description,
      metaPageId: r.meta_page_id,
      version: r.version,
      archivedAt: null,
    };
  }

  /** Owner-capacity replay may need the retained row after an archive. */
  async getRetainedPilotCompetitor(
    tx: AppTxExecutor,
    workspaceId: string,
    id: string,
  ): Promise<CompetitorDto> {
    const [r] = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
      archived_at: Date | null;
      meta_page_id: string | null;
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,archived_at,meta_page_id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid`,
    );
    if (!r) throw new IntelligenceError("not_found");
    return {
      id: r.id,
      name: r.name,
      website: r.normalized_website,
      description: r.description,
      metaPageId: r.meta_page_id,
      version: r.version,
      archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : null,
    };
  }

  /** Permanent pilot preflight must see committed and scrubbed rows past ordinary expiry. */
  async findPilotOwnerReceiptRegardlessOfExpiry(
    tx: AppTxExecutor,
    key: ReceiptKey,
  ): Promise<Receipt | null> {
    const [row] = await rows<{
      workspace_id: string;
      actor_id: string;
      operation: string;
      key: string;
      input_digest: string | null;
      state: "committed" | "scrubbed";
      result: Record<string, unknown> | null;
      expires_at: Date;
    }>(
      tx,
      sql`SELECT workspace_id,actor_id,operation,key,input_digest,state,result,expires_at FROM intelligence_mutation_receipts WHERE workspace_id=${key.workspaceId}::uuid AND actor_id=${key.actorId}::uuid AND operation=${key.operation} AND key=${key.key} FOR UPDATE`,
    );
    if (!row) return null;
    return {
      workspaceId: row.workspace_id,
      actorId: row.actor_id,
      operation: row.operation,
      key: row.key,
      digest: row.input_digest,
      state: row.state,
      result: row.result,
      expiresAt: row.expires_at,
    };
  }

  async insertCompetitor(
    workspaceId: string,
    row: CompetitorDto,
    tx?: AppTxExecutor,
  ): Promise<void> {
    if (!tx) throw new Error("transaction_required");
    await tx.execute(
      sql`INSERT INTO intelligence_competitors(workspace_id,id,name,normalized_website,description,meta_page_id,version) VALUES (${workspaceId}::uuid,${row.id}::uuid,${row.name},${row.website},${row.description},${row.metaPageId ?? null},${row.version})`,
    );
  }

  async createCompetitor(
    workspaceId: string,
    create: (tx: AppTxExecutor) => Promise<CompetitorDto>,
  ) {
    return this.withWorkspaceFence(workspaceId, create);
  }

  async patchCompetitor(
    tx: AppTxExecutor,
    workspaceId: string,
    id: string,
    expectedVersion: number,
    patch: Partial<CompetitorInput>,
  ): Promise<
    CompetitorDto & {
      cancelledResearchJobIds: string[];
      cancellationRequestedJobIds: string[];
    }
  > {
    await this.lockWorkspace(workspaceId, tx);
    const [current] = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
      meta_page_id: string | null;
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,meta_page_id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND archived_at IS NULL FOR UPDATE`,
    );
    if (!current) throw new IntelligenceError("not_found");
    if (current.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    const name = patch.name?.normalize("NFKC").trim() ?? current.name;
    const website =
      patch.website === undefined ? current.normalized_website : patch.website;
    const description = patch.description?.trim() ?? current.description;
    const metaPageId =
      patch.metaPageId === undefined
        ? current.meta_page_id
        : patch.metaPageId?.trim() || null;
    if (!name || name.length > 160 || description.length > 4000)
      throw new IntelligenceError("validation", "invalid_competitor");
    if (metaPageId && !/^\d{1,32}$/u.test(metaPageId))
      throw new IntelligenceError("validation", "invalid_meta_page_id");
    if (website) {
      const [duplicate] = await rows<{ id: string }>(
        tx,
        sql`SELECT id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND normalized_website=${website} AND archived_at IS NULL AND id<>${id}::uuid LIMIT 1`,
      );
      if (duplicate)
        throw new IntelligenceError("conflict", "duplicate_website");
    }
    const [saved] = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
      meta_page_id: string | null;
    }>(
      tx,
      sql`UPDATE intelligence_competitors SET name=${name},normalized_website=${website},description=${description},meta_page_id=${metaPageId},version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND version=${expectedVersion} RETURNING id,name,normalized_website,description,meta_page_id,version`,
    );
    if (!saved) throw new IntelligenceError("conflict", "version_conflict");
    const cancellations = await this.cancelResearchJobsForCompetitor(
      tx,
      workspaceId,
      id,
    );
    return {
      id: saved.id,
      name: saved.name,
      website: saved.normalized_website,
      description: saved.description,
      metaPageId: saved.meta_page_id,
      version: saved.version,
      archivedAt: null,
      ...cancellations,
    };
  }

  async archiveCompetitor(
    tx: AppTxExecutor,
    workspaceId: string,
    id: string,
    expectedVersion: number,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [saved] = await rows<{ id: string; version: number }>(
      tx,
      sql`UPDATE intelligence_competitors SET archived_at=now(),version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND version=${expectedVersion} AND archived_at IS NULL RETURNING id,version`,
    );
    if (!saved) throw new IntelligenceError("conflict", "version_conflict");
    const cancellations = await this.cancelResearchJobsForCompetitor(
      tx,
      workspaceId,
      id,
    );
    return {
      id: saved.id,
      version: saved.version,
      archived: true,
      ...cancellations,
    };
  }

  private async cancelResearchJobsForCompetitor(
    tx: AppTxExecutor,
    workspaceId: string,
    competitorId: string,
  ) {
    const cancelled = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='inputs_changed',finished_at=now(),lease_until=NULL,fencing_token=NULL,billing_state=CASE WHEN billing_state='reserved' THEN 'unknown' ELSE billing_state END WHERE workspace_id=${workspaceId}::uuid AND accounting_protocol='legacy' AND state IN ('queued','running') AND input_refs @> ${JSON.stringify([{ id: competitorId }])}::jsonb RETURNING id`,
    );
    // Pilot keeps the original reservation and dispatch fences until the worker
    // can account for each child. Scrubbed input_refs cannot hide a planned target.
    const requested = await rows<{ job_id: string }>(
      tx,
      sql`
      UPDATE intelligence_pilot_research_operations o
        SET cancel_requested_at=clock_timestamp()
        FROM intelligence_research_children c
        WHERE o.workspace_id=${workspaceId}::uuid
          AND c.workspace_id=o.workspace_id AND c.job_id=o.job_id
          AND c.target_kind='competitor' AND c.competitor_id=${competitorId}::uuid
          AND o.final_revision_id IS NULL AND o.cancel_requested_at IS NULL
        RETURNING o.job_id
    `,
    );
    return {
      cancelledResearchJobIds: cancelled.map((row) => row.id),
      cancellationRequestedJobIds: requested.map((row) => row.job_id),
    };
  }

  async listAudiences(tx: AppTxExecutor, workspaceId: string) {
    const [state] = await rows<{ audience_set_version: number }>(
      tx,
      sql`SELECT audience_set_version FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid`,
    );
    const items = await rows<{
      id: string;
      name: string;
      description: string;
      position: number;
      version: number;
    }>(
      tx,
      sql`SELECT id,name,description,position,version FROM intelligence_audiences WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL ORDER BY position,id`,
    );
    return { setVersion: state?.audience_set_version ?? 1, items };
  }

  async getAudience(
    tx: AppTxExecutor,
    workspaceId: string,
    audienceId: string,
  ) {
    const snapshot = await this.listAudiences(tx, workspaceId);
    const id = audienceId.toLowerCase();
    const item = snapshot.items.find((row) => row.id === id);
    if (!item) throw new IntelligenceError("not_found", "audience_not_found");
    return { setVersion: snapshot.setVersion, item };
  }

  /** Atomic ordered replacement, including case-insensitive rename swaps and archives. */
  async replaceAudiences(
    tx: AppTxExecutor,
    workspaceId: string,
    expectedSetVersion: number,
    rowsInput: AudienceRowInput[],
  ) {
    if (rowsInput.length > 50)
      throw new IntelligenceError("validation", "audience_limit_exceeded");
    const canonical = canonicalAudienceRows(rowsInput).map((row) => ({
      ...row,
      name: row.name.normalize("NFKC").trim(),
      normalizedName: row.name.normalize("NFKC").trim().toLowerCase(),
    }));
    if (
      canonical.some(
        (r) =>
          !r.name || r.name.length > 160 || (r.description?.length ?? 0) > 4000,
      )
    )
      throw new IntelligenceError("validation", "invalid_audience");
    if (
      new Set(canonical.map((r) => r.normalizedName)).size !== canonical.length
    )
      throw new IntelligenceError("conflict", "duplicate_audience_name");
    await this.lockWorkspace(workspaceId, tx);
    const [state] = await rows<{ audience_set_version: number }>(
      tx,
      sql`SELECT audience_set_version FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid FOR UPDATE`,
    );
    const currentVersion = state?.audience_set_version ?? 1;
    if (currentVersion !== expectedSetVersion)
      throw new IntelligenceError("conflict", "audience_set_conflict");
    const current = await rows<{
      id: string;
      name: string;
      normalized_name: string;
      description: string;
      position: number;
      version: number;
    }>(
      tx,
      sql`SELECT id,name,normalized_name,description,position,version FROM intelligence_audiences WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL ORDER BY id FOR UPDATE`,
    );
    const byId = new Map(current.map((r) => [r.id, r]));
    if (canonical.some((r) => r.id && !byId.has(r.id)))
      throw new IntelligenceError("not_found", "audience_not_found");
    await tx.execute(
      sql`UPDATE intelligence_audiences SET archived_at=now() WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL`,
    );
    const result: Array<{
      id: string;
      name: string;
      description: string;
      position: number;
      version: number;
    }> = [];
    for (const [position, row] of canonical.entries()) {
      const prior = row.id ? byId.get(row.id) : undefined;
      if (prior) {
        const changed =
          prior.name !== row.name ||
          prior.description !== (row.description ?? prior.description) ||
          prior.position !== position;
        const version = prior.version + (changed ? 1 : 0);
        await tx.execute(
          sql`UPDATE intelligence_audiences SET name=${row.name},normalized_name=${row.normalizedName},description=${row.description ?? prior.description},position=${position},version=${version},updated_at=now(),archived_at=NULL WHERE workspace_id=${workspaceId}::uuid AND id=${prior.id}::uuid`,
        );
        result.push({
          id: prior.id,
          name: row.name,
          description: row.description ?? prior.description,
          position,
          version,
        });
      } else {
        const [created] = await rows<{ id: string; version: number }>(
          tx,
          sql`INSERT INTO intelligence_audiences(workspace_id,name,normalized_name,description,position,archived_at) VALUES (${workspaceId}::uuid,${row.name},${row.normalizedName},${row.description ?? ""},${position},NULL) RETURNING id,version`,
        );
        result.push({
          id: created.id,
          name: row.name,
          description: row.description ?? "",
          position,
          version: created.version,
        });
      }
    }
    const [updated] = await rows<{ audience_set_version: number }>(
      tx,
      sql`UPDATE intelligence_workspace_state SET audience_set_version=audience_set_version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING audience_set_version`,
    );
    const affected = current
      .filter(
        (prior) =>
          !result.some(
            (item) => item.id === prior.id && item.version === prior.version,
          ),
      )
      .map((item) => item.id)
      .sort();
    let generation: number | undefined;
    for (const id of affected)
      generation = await this.invalidateProducer(
        tx,
        workspaceId,
        "audience",
        id,
        generation,
      );
    return { setVersion: updated.audience_set_version, items: result };
  }

  private async lockInsightSources(
    tx: AppTxExecutor,
    workspaceId: string,
    insightId: string,
    additional: Array<{ evidenceId: string; revision: number }> = [],
  ) {
    const existing = await rows<{ evidence_id: string; revision: number }>(
      tx,
      sql`SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid ORDER BY evidence_id,revision`,
    );
    const ids = [
      ...new Set([
        ...existing.map((row) => row.evidence_id),
        ...additional.map((row) => row.evidenceId),
      ]),
    ].sort();
    for (const id of ids) {
      await tx.execute(
        sql`SELECT id FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid FOR SHARE`,
      );
      await tx.execute(
        sql`SELECT revision FROM intelligence_evidence_revisions WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${id}::uuid ORDER BY revision FOR SHARE`,
      );
    }
    return existing.map((row) => ({
      evidenceId: row.evidence_id,
      revision: row.revision,
    }));
  }

  private async invalidateProducer(
    tx: AppTxExecutor,
    workspaceId: string,
    target: "insight" | "audience",
    id: string,
    generation?: number,
  ) {
    const current =
      generation ??
      (
        await rows<{ generation: number }>(
          tx,
          sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
        )
      )[0].generation;
    const locator = target === "insight" ? sql`insight_id` : sql`audience_id`;
    await tx.execute(
      sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND ${locator}=${id}::uuid ORDER BY id FOR UPDATE`,
    );
    await tx.execute(
      sql`UPDATE intelligence_audience_opportunities SET status='stale',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND ${locator}=${id}::uuid AND status='active'`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,${locator},destination) VALUES (${workspaceId}::uuid,${current},'research_use_v1','invalidated',${id}::uuid,'planning')`,
    );
    return current;
  }

  private async invalidateEvidenceOpportunities(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
    redacted = false,
  ) {
    await tx.execute(
      sql`SELECT id FROM intelligence_insights WHERE workspace_id=${workspaceId}::uuid AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid) ORDER BY id FOR UPDATE`,
    );
    await tx.execute(
      sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND insight_id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid) ORDER BY id FOR UPDATE`,
    );
    await tx.execute(
      sql`UPDATE intelligence_audience_opportunities SET status=${redacted ? "archived" : "stale"},version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND status${redacted ? sql`<>'archived'` : sql`='active'`} AND insight_id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid)`,
    );
  }

  async listEvidence(tx: AppTxExecutor, workspaceId: string) {
    return (
      await rows<Record<string, unknown>>(
        tx,
        sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.created_at,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired,r.source_class AS "sourceClass",r.excerpt,r.reference_url,r.captured_at,r.observed_at,r.provider,r.provider_version,r.external_id,${this.observations.evidencePeriod} FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${workspaceId}::uuid AND e.redacted_at IS NULL ORDER BY r.captured_at DESC,e.id LIMIT 100`,
      )
    ).map(visibleEvidence);
  }

  async listManualEvidenceHistory(
    tx: AppTxExecutor,
    workspaceId: string,
    query: {
      limit: number;
      cursor: { t: string; id: string } | null;
      trend?: true;
    },
  ) {
    const before = query.cursor
      ? sql`AND (e.created_at,e.id) < (${query.cursor.t}::timestamptz,${query.cursor.id}::uuid)`
      : sql``;
    return (
      await rows<Record<string, unknown> & { id: string; cursorTime: string }>(
        tx,
        sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.created_at,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired,
      to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime",
      r.source_class AS "sourceClass",r.excerpt,r.reference_url,r.captured_at,r.observed_at,r.provider,r.provider_version,r.external_id,${this.observations.evidencePeriod}
      FROM intelligence_evidence e JOIN intelligence_evidence_revisions r
      ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision
      WHERE e.workspace_id=${workspaceId}::uuid AND ${query.trend ? sql`e.kind='trend_source'` : sql`e.kind='manual_customer'`} AND e.origin='manual' AND e.redacted_at IS NULL
      ${before} ORDER BY e.created_at DESC,e.id DESC LIMIT ${query.limit + 1}`,
      )
    ).map((row) => ({
      ...visibleEvidence(row),
      id: row.id,
      cursorTime: row.cursorTime,
    }));
  }

  async getEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
  ) {
    const [row] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.created_at,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired,r.source_class AS "sourceClass",r.excerpt,r.reference_url,r.captured_at,r.observed_at,r.provider,r.provider_version,r.external_id,${this.observations.evidencePeriod} FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${workspaceId}::uuid AND e.id=${evidenceId}::uuid AND e.redacted_at IS NULL`,
    );
    if (!row) throw new IntelligenceError("not_found");
    // Provider origin records provenance, not independent verification of content.
    return { ...visibleEvidence(row), verified: false };
  }

  async createManualEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    input: ManualEvidenceCreate,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const { kind, sourceClass } = classification(input);
    const period = observationPeriod(input, kind === "trend_source");
    const excerpt = input.excerpt.trim();
    if (!excerpt || excerpt.length > 10_000)
      throw new IntelligenceError("validation", "invalid_evidence_excerpt");
    const referenceUrl = normalizeWebsite(input.referenceUrl);
    const observedAt = input.observedAt ? new Date(input.observedAt) : null;
    if (
      observedAt &&
      (!Number.isFinite(observedAt.getTime()) ||
        observedAt.getTime() > Date.now() + 5 * 60_000)
    )
      throw new IntelligenceError("validation", "invalid_observed_at");
    await this.requireManualContent(
      tx,
      workspaceId,
      excerpt,
      referenceUrl,
      period,
    );
    const [evidence] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO intelligence_evidence(workspace_id,kind,origin) VALUES (${workspaceId}::uuid,${kind},'manual') RETURNING id`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,observed_at,origin,source_class${this.observations.revisionNames}) VALUES (${workspaceId}::uuid,${evidence.id}::uuid,1,${excerpt},${referenceUrl},${observedAt?.toISOString() ?? null},'manual',${sourceClass}${this.observations.revisionValues(period)})`,
    );
    return {
      id: evidence.id,
      kind,
      sourceClass,
      ...period,
      origin: "manual",
      revision: 1,
      version: 1,
      excerpt,
      referenceUrl,
      observedAt: observedAt?.toISOString() ?? null,
      verified: false,
    };
  }

  async correctManualEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
    expectedVersion: number,
    input: ManualEvidenceContent,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [head] = await rows<
      ManualPeriod & {
        id: string;
        origin: string;
        current_revision: number;
        version: number;
        redacted_at: Date | null;
        expired: boolean;
        kind: string;
        source_class: string | null;
        revision_origin: string;
        provider: string | null;
        provider_version: string | null;
      }
    >(
      tx,
      sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.redacted_at,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired,r.source_class,r.origin AS revision_origin,r.provider,r.provider_version,${this.observations.evidencePeriod} FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${workspaceId}::uuid AND e.id=${evidenceId}::uuid FOR UPDATE OF e,r`,
    );
    if (!head || head.redacted_at) throw new IntelligenceError("not_found");
    if (head.expired)
      throw new IntelligenceError("conflict", "content_retention_due");
    if (head.origin !== "manual")
      throw new IntelligenceError(
        "conflict",
        "provider_evidence_is_append_only",
      );
    if (head.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    const excerpt = input.excerpt.trim();
    if (!excerpt || excerpt.length > 10_000)
      throw new IntelligenceError("validation", "invalid_evidence_excerpt");
    const referenceUrl = normalizeWebsite(input.referenceUrl);
    const observedAt = input.observedAt ? new Date(input.observedAt) : null;
    if (
      observedAt &&
      (!Number.isFinite(observedAt.getTime()) ||
        observedAt.getTime() > Date.now() + 5 * 60_000)
    )
      throw new IntelligenceError("validation", "invalid_observed_at");
    if (
      head.revision_origin !== "manual" ||
      head.provider !== null ||
      head.provider_version !== null ||
      !(
        (head.kind === "manual_customer" &&
          (head.source_class === "manual_review" ||
            head.source_class === "manual_observation")) ||
        (head.kind === "trend_source" &&
          head.source_class === "manual_observation")
      )
    )
      throw new IntelligenceError("conflict", "evidence_source_class_unknown");
    const period = observationPeriod(input, head.kind === "trend_source", head);
    await this.requireManualContent(
      tx,
      workspaceId,
      excerpt,
      referenceUrl,
      period,
    );
    const nextRevision = head.current_revision + 1;
    const nextVersion = head.version + 1;
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,observed_at,origin,source_class${this.observations.revisionNames}) VALUES (${workspaceId}::uuid,${evidenceId}::uuid,${nextRevision},${excerpt},${referenceUrl},${observedAt?.toISOString() ?? null},'manual',${head.source_class}${this.observations.revisionValues(period)})`,
    );
    await tx.execute(
      sql`UPDATE intelligence_evidence SET current_revision=${nextRevision},version=${nextVersion} WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid`,
    );
    await this.invalidateEvidenceOpportunities(tx, workspaceId, evidenceId);
    await tx.execute(
      sql`UPDATE intelligence_insights SET status='stale',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND (status='accepted' OR (kind='trend' AND status='draft')) AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid AND revision<>${nextRevision})`,
    );
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination) VALUES (${workspaceId}::uuid,${state.generation},'research_use_v1','corrected',${evidenceId}::uuid,'planning')`,
    );
    return {
      id: evidenceId,
      revision: nextRevision,
      kind: head.kind,
      ...period,
      sourceClass: head.source_class,
      version: nextVersion,
      excerpt,
      referenceUrl,
      observedAt: observedAt?.toISOString() ?? null,
      origin: "manual",
      verified: false,
    };
  }

  async createManualInsight(
    tx: AppTxExecutor,
    workspaceId: string,
    input: ManualInsightContent & { kind: "customer" | "trend" },
  ): Promise<Record<string, unknown>> {
    await this.lockWorkspace(workspaceId, tx);
    const details = hypothesisDetails(input, input.kind);
    const title = input.title.trim();
    const body = input.body.trim();
    if (
      !title ||
      title.length > 200 ||
      !body ||
      body.length > 10_000 ||
      input.sources.length < 1 ||
      input.sources.length > 100
    )
      throw new IntelligenceError("validation", "invalid_insight");
    const refs = [...input.sources].sort((a, b) =>
      a.evidenceId.localeCompare(b.evidenceId),
    );
    await requireInsightSources(tx, workspaceId, refs, this.observations);
    const [insight] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO intelligence_insights(workspace_id,kind,title,body,derivation,status${this.observations.insightNames}) VALUES (${workspaceId}::uuid,${input.kind},${title},${body},'manual','draft'${this.observations.insightValues(details)}) RETURNING id`,
    );
    for (const ref of refs)
      await tx.execute(
        sql`INSERT INTO intelligence_insight_sources(workspace_id,insight_id,evidence_id,revision) VALUES (${workspaceId}::uuid,${insight.id}::uuid,${ref.evidenceId}::uuid,${ref.revision})`,
      );
    return {
      id: insight.id,
      kind: input.kind,
      ...details,
      title,
      body,
      derivation: "manual",
      status: "draft",
      version: 1,
      sources: refs,
    };
  }

  async acceptInsight(
    tx: AppTxExecutor,
    workspaceId: string,
    insightId: string,
    expectedVersion: number,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const refs = await this.lockInsightSources(tx, workspaceId, insightId);
    const [row] = await rows<
      ManualPeriod & {
        version: number;
        status: string;
        kind: string;
        expired: boolean;
      }
    >(
      tx,
      sql`SELECT version,status,kind,${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired,${this.observations.insightDetails} FROM intelligence_insights i WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid FOR UPDATE`,
    );
    if (!row) throw new IntelligenceError("not_found");
    if (row.expired)
      throw new IntelligenceError("conflict", "content_retention_due");
    if (row.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    if (!["draft", "stale"].includes(row.status))
      throw new IntelligenceError("conflict", "insight_not_acceptable");
    observationPeriod(row, row.kind === "trend");
    await requireInsightSources(tx, workspaceId, refs, this.observations, true);
    const [saved] = await rows<{ version: number }>(
      tx,
      sql`UPDATE intelligence_insights SET status='accepted',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid RETURNING version`,
    );
    return { id: insightId, status: "accepted", version: saved.version };
  }

  async updateManualInsight(
    tx: AppTxExecutor,
    workspaceId: string,
    insightId: string,
    expectedVersion: number,
    input: ManualInsightContent,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    await this.lockInsightSources(tx, workspaceId, insightId, input.sources);
    const [row] = await rows<
      StoredObservation & {
        version: number;
        kind: string;
        derivation: string;
        expired: boolean;
        status: string;
      }
    >(
      tx,
      sql`SELECT version,kind,derivation,status,${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired,${this.observations.insightDetails} FROM intelligence_insights i WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid FOR UPDATE`,
    );
    if (!row) throw new IntelligenceError("not_found");
    if (row.expired)
      throw new IntelligenceError("conflict", "content_retention_due");
    if (row.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    if (
      row.derivation !== "manual" ||
      ["redacted", "archived"].includes(row.status)
    )
      throw new IntelligenceError("conflict", "insight_not_editable");
    const title = input.title.trim(),
      body = input.body.trim();
    if (
      !title ||
      title.length > 200 ||
      !body ||
      body.length > 10_000 ||
      input.sources.length < 1 ||
      input.sources.length > 100
    )
      throw new IntelligenceError("validation", "invalid_insight");
    const details = hypothesisDetails(input, row.kind, row);
    await requireInsightSources(
      tx,
      workspaceId,
      input.sources,
      this.observations,
    );
    const nextVersion = expectedVersion + 1;
    await tx.execute(
      sql`UPDATE intelligence_insights SET title=${title},body=${body},${this.observations.editInsight(details)}status='draft',version=${nextVersion},updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid`,
    );
    await tx.execute(
      sql`DELETE FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid`,
    );
    for (const ref of input.sources)
      await tx.execute(
        sql`INSERT INTO intelligence_insight_sources(workspace_id,insight_id,evidence_id,revision) VALUES (${workspaceId}::uuid,${insightId}::uuid,${ref.evidenceId}::uuid,${ref.revision})`,
      );
    await this.invalidateProducer(tx, workspaceId, "insight", insightId);
    return {
      id: insightId,
      kind: row.kind,
      ...details,
      title,
      body,
      status: "draft",
      version: nextVersion,
      sources: input.sources,
    };
  }

  async archiveInsight(
    tx: AppTxExecutor,
    workspaceId: string,
    insightId: string,
    expectedVersion: number,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    await this.lockInsightSources(tx, workspaceId, insightId);
    const [row] = await rows<{ version: number }>(
      tx,
      sql`UPDATE intelligence_insights SET status='archived',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid AND version=${expectedVersion} AND status<>'redacted' RETURNING version`,
    );
    if (!row) throw new IntelligenceError("conflict", "version_conflict");
    await this.invalidateProducer(tx, workspaceId, "insight", insightId);
    return { id: insightId, version: row.version, archived: true };
  }

  async listInsights(tx: AppTxExecutor, workspaceId: string) {
    return (
      await rows<Record<string, unknown>>(
        tx,
        sql`SELECT id,kind,title,body,derivation,status,version,created_at,updated_at,${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired,${this.observations.insightDetails} FROM intelligence_insights i WHERE workspace_id=${workspaceId}::uuid AND status NOT IN ('redacted','archived') ORDER BY created_at DESC,id LIMIT 100`,
      )
    ).map(visibleInsight);
  }

  async listInsightHistory(
    tx: AppTxExecutor,
    workspaceId: string,
    query: {
      kind: "customer" | "trend";
      limit: number;
      cursor: { t: string; id: string } | null;
    },
  ) {
    const before = query.cursor
      ? sql`AND (i.created_at,i.id)<(${query.cursor.t}::timestamptz,${query.cursor.id}::uuid)`
      : sql``;
    const found = await rows<
      Record<string, unknown> & { id: string; cursorTime: string }
    >(
      tx,
      sql`SELECT i.id,i.kind,i.title,i.body,i.derivation,i.status,i.version,i.created_at,i.updated_at,
      to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime",
      ${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired,${this.observations.insightDetails}
      FROM intelligence_insights i WHERE i.workspace_id=${workspaceId}::uuid AND i.kind=${query.kind}
      AND i.status NOT IN ('redacted','archived') ${before}
      ORDER BY i.created_at DESC,i.id DESC LIMIT ${query.limit + 1}`,
    );
    return found.map((row) => ({
      ...visibleInsight(row),
      id: row.id,
      cursorTime: row.cursorTime,
    }));
  }

  async researchCompetitorInputs(
    tx: AppTxExecutor,
    workspaceId: string,
    ids: string[],
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const found = await rows<{
      id: string;
      version: number;
      meta_page_id: string | null;
    }>(
      tx,
      sql`SELECT id,version,meta_page_id FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL AND id=ANY(ARRAY[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]) ORDER BY id FOR UPDATE`,
    );
    if (found.length !== ids.length) throw new IntelligenceError("not_found");
    if (found.some((row) => !row.meta_page_id))
      throw new IntelligenceError("unavailable", "meta_page_mapping_missing");
    return found;
  }

  async activeResearchJob(
    tx: AppTxExecutor,
    workspaceId: string,
    type: ResearchType,
    scopeHash: string,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [job] = await rows<{
      accounting_protocol: string;
      id: string;
      state: string;
      provider: string;
      input_refs: Array<{ id?: string; version?: number }>;
      generation: number;
      config_revision: string;
      expired: boolean;
    }>(
      tx,
      sql`SELECT accounting_protocol,id,state,provider,input_refs,generation,config_revision,((state='queued' AND queued_at<=now()-interval '5 minutes') OR (state='running' AND lease_until<=now())) AS expired FROM intelligence_research_jobs WHERE workspace_id=${workspaceId}::uuid AND type=${type} AND scope_hash=${scopeHash} AND state IN ('queued','running') FOR UPDATE`,
    );
    if (job && job.accounting_protocol !== "legacy")
      throw new IntelligenceError(
        "conflict",
        "research_accounting_protocol_conflict",
      );
    if (job?.expired) {
      await this.reconcileExpiredResearchJob(tx, workspaceId, job.id);
      return null;
    }
    return job ?? null;
  }

  async reusableActiveResearchJob(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      type: ResearchType;
      scopeHash: string;
      snapshots: ResearchInputSnapshot[];
      generation: number;
      configRevision: string;
      query?: string;
    },
  ) {
    const existing = await this.activeResearchJob(
      tx,
      input.workspaceId,
      input.type,
      input.scopeHash,
    );
    if (!existing) return null;
    const expected = input.snapshots
      .map(({ id, version }) => ({ id, version }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const actual = existing.input_refs
      .filter((item) => item.id && item.version)
      .map((item) => ({
        id: item.id as string,
        version: item.version as number,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const actualQuery = existing.input_refs.find(
      (item) => "query" in item,
    )?.query;
    return existing.generation === input.generation &&
      existing.config_revision === input.configRevision &&
      JSON.stringify(actual) === JSON.stringify(expected) &&
      actualQuery === input.query?.trim()
      ? existing
      : null;
  }

  async queueResearchJob(
    tx: AppTxExecutor,
    input: {
      id: string;
      workspaceId: string;
      requestedBy: string;
      type: ResearchType;
      provider: string;
      configRevision: string;
      scopeHash: string;
      snapshots: ResearchInputSnapshot[];
      generation: number;
      reservationId: string;
      query?: string;
    },
  ) {
    await this.lockWorkspace(input.workspaceId, tx);
    const existing = await this.activeResearchJob(
      tx,
      input.workspaceId,
      input.type,
      input.scopeHash,
    );
    if (existing) {
      const existingSnapshots = existing.input_refs
        .filter((item) => item.id && item.version)
        .map((item) => ({
          id: item.id as string,
          version: item.version as number,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const inputSnapshots = input.snapshots
        .map(({ id, version }) => ({ id, version }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const same =
        existing.generation === input.generation &&
        existing.config_revision === input.configRevision &&
        JSON.stringify(existingSnapshots) === JSON.stringify(inputSnapshots) &&
        existing.input_refs.find((item) => "query" in item)?.query ===
          input.query?.trim();
      if (same)
        return { id: existing.id, state: existing.state, deduplicated: true };
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='inputs_changed',finished_at=now(),lease_until=NULL,fencing_token=NULL,billing_state=CASE WHEN billing_state='reserved' THEN 'unknown' ELSE billing_state END WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${existing.id}::uuid AND state IN ('queued','running')`,
      );
    }
    const refs = input.query
      ? [...input.snapshots, { query: input.query.trim() }]
      : input.snapshots;
    await tx.execute(
      sql`INSERT INTO intelligence_research_jobs(workspace_id,id,requested_by,type,scope_hash,input_refs,provider,config_revision,state,generation,billing_state,billing_reference) VALUES (${input.workspaceId}::uuid,${input.id}::uuid,${input.requestedBy}::uuid,${input.type},${input.scopeHash},${JSON.stringify(refs)}::jsonb,${input.provider},${input.configRevision},'queued',${input.generation},'reserved',${input.reservationId})`,
    );
    const sorted = [...input.snapshots].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    for (const [position, snapshot] of sorted.entries()) {
      const targetType =
        input.type === "competitor_ads" ? "competitor" : "source";
      if (targetType === "competitor")
        await tx.execute(
          sql`INSERT INTO intelligence_research_job_inputs(workspace_id,job_id,position,target_type,competitor_id,target_version) VALUES (${input.workspaceId}::uuid,${input.id}::uuid,${position},'competitor',${snapshot.id}::uuid,${snapshot.version})`,
        );
    }
    return { id: input.id, state: "queued", deduplicated: false };
  }

  async researchStatus(tx: AppTxExecutor, workspaceId: string, jobId: string) {
    const [job] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT id,type,state,provider,queued_at,started_at,finished_at,safe_reason,provider_request_id,billing_state FROM intelligence_research_jobs WHERE workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid`,
    );
    if (!job) throw new IntelligenceError("not_found");
    return job;
  }

  async readResearchJob(tx: AppTxExecutor, workspaceId: string, jobId: string) {
    // A delivery records what the job produced. Only show its original
    // revision while it remains current, retained and readable. Take the job,
    // delivery counts and excerpts from the same snapshot.
    const [job] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT selected.*,
        CASE WHEN selected."pilotSource" THEN (
          SELECT jsonb_build_object(
            'deliveredCount', count(*),
            'unavailableCount', count(*) - count(r.evidence_id),
            'findings', COALESCE(jsonb_agg(jsonb_build_object(
              'evidenceId', r.evidence_id, 'revision', r.revision, 'excerpt', r.excerpt,
              'referenceUrl', r.reference_url, 'capturedAt', r.captured_at,
              'provider', r.provider, 'providerVersion', r.provider_version,
              'sourceClass', r.source_class
            ) ORDER BY d.delivered_at,d.delivery_id) FILTER (WHERE r.evidence_id IS NOT NULL),'[]'::jsonb)
          )
          FROM intelligence_research_deliveries d
          LEFT JOIN intelligence_research_batches b
            ON b.workspace_id=d.workspace_id AND b.job_id=d.job_id AND b.id=d.batch_id
          LEFT JOIN intelligence_batch_observations bo
            ON bo.workspace_id=b.workspace_id AND bo.batch_id=b.id
            AND bo.target_type=d.target_type AND bo.target_id=d.target_id AND bo.target_version=d.target_version
            AND bo.evidence_id=d.evidence_id AND bo.revision=d.revision
          LEFT JOIN intelligence_evidence e
            ON e.workspace_id=bo.workspace_id AND e.id=bo.evidence_id AND e.current_revision=bo.revision
            AND e.redacted_at IS NULL AND e.origin='provider'
            AND e.provider='tavily' AND e.provider_version='search'
            AND NOT EXISTS (SELECT 1 FROM intelligence_evidence_revisions old
              WHERE old.workspace_id=e.workspace_id AND old.evidence_id=e.id
              AND old.captured_at<=CURRENT_TIMESTAMP-interval '365 days')
          LEFT JOIN intelligence_evidence_revisions r
            ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision
            AND r.origin='provider' AND r.source_class='discovered_source'
            AND r.provider=e.provider AND r.provider_version=e.provider_version
            AND length(r.excerpt)>0 AND r.reference_url IS NOT NULL
            AND selected.state IN ('succeeded','partial') AND selected.billing_state='settled'
          WHERE d.workspace_id=${workspaceId}::uuid AND d.job_id=selected.id
            AND d.target_type='source' AND d.target_id=d.job_id AND d.target_version=1
            AND d.usability_protocol='persisted-source-observation/v1'
        ) END AS "sourceResults"
      FROM (
        SELECT ${researchJobColumns}, j.provider_request_id FROM ${researchJobTable}
        WHERE j.workspace_id=${workspaceId}::uuid AND j.id=${jobId}::uuid
      ) selected`,
    );
    if (!job) throw new IntelligenceError("not_found");
    if (!job.pilotSource) delete job.sourceResults;
    return job;
  }

  async currentGeneration(tx: AppTxExecutor, workspaceId: string) {
    await this.lockWorkspace(workspaceId, tx);
    const [row] = await rows<{ generation: number }>(
      tx,
      sql`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid`,
    );
    return row?.generation ?? 1;
  }

  async listResearchJobs(tx: AppTxExecutor, workspaceId: string) {
    return rows<Record<string, unknown>>(
      tx,
      sql`SELECT ${researchJobColumns} FROM ${researchJobTable}
        WHERE j.workspace_id=${workspaceId}::uuid ORDER BY j.queued_at DESC,j.id DESC LIMIT 50`,
    );
  }

  async runnableResearchJobs(tx: AppTxExecutor, limit: number) {
    return rows<{
      workspace_id: string;
      id: string;
      requested_by: string;
      type: ResearchType;
    }>(
      tx,
      sql`SELECT workspace_id,id,requested_by,type FROM intelligence_research_jobs WHERE accounting_protocol='legacy' AND state='queued' AND queued_at>now()-interval '5 minutes' ORDER BY queued_at,id LIMIT ${limit}`,
    );
  }

  async expiredOrdinaryReceiptCount(tx: AppTxExecutor): Promise<number> {
    const [result] = await rows<{ count: number }>(
      tx,
      sql`SELECT count(*)::int AS count FROM intelligence_mutation_receipts WHERE expires_at<=CURRENT_TIMESTAMP AND operation IN (${sql.join(
        ORDINARY_RECEIPT_OPERATIONS.map((operation) => sql`${operation}`),
        sql`,`,
      )})`,
    );
    return result?.count ?? 0;
  }

  async clearExpiredOrdinaryReceipts(
    tx: AppTxExecutor,
    options: OrdinaryReceiptRetentionOptions,
  ): Promise<number> {
    if (!options.shouldContinue()) return 0;
    const allowed = sql`operation IN (${sql.join(
      ORDINARY_RECEIPT_OPERATIONS.map((operation) => sql`${operation}`),
      sql`,`,
    )})`;
    const workspaces = await rows<{ id: string }>(
      tx,
      sql`SELECT w.id FROM identity_workspaces w WHERE EXISTS(SELECT 1 FROM intelligence_mutation_receipts r WHERE r.workspace_id=w.id AND r.expires_at<=CURRENT_TIMESTAMP AND ${allowed}) ORDER BY (SELECT min(r.expires_at) FROM intelligence_mutation_receipts r WHERE r.workspace_id=w.id AND r.expires_at<=CURRENT_TIMESTAMP AND ${allowed}),w.id LIMIT 10 FOR UPDATE OF w SKIP LOCKED`,
    );
    let cleared = 0;
    for (const workspace of workspaces) {
      if (cleared >= 10 || !options.shouldContinue()) break;
      const state = await rows<{ workspace_id: string }>(
        tx,
        sql`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${workspace.id}::uuid FOR UPDATE SKIP LOCKED`,
      );
      if (!state.length || !options.shouldContinue()) continue;
      const receipts = await rows<{
        actor_id: string;
        operation: string;
        key: string;
      }>(
        tx,
        sql`SELECT actor_id,operation,key FROM intelligence_mutation_receipts WHERE workspace_id=${workspace.id}::uuid AND expires_at<=CURRENT_TIMESTAMP AND ${allowed} ORDER BY expires_at,actor_id,operation,key LIMIT ${10 - cleared} FOR UPDATE SKIP LOCKED`,
      );
      for (const receipt of receipts) {
        if (!options.shouldContinue()) break;
        // Keep source graph cleanup before this exact composite-key child/parent removal.
        await tx.execute(
          sql`DELETE FROM intelligence_receipt_sources WHERE workspace_id=${workspace.id}::uuid AND actor_id=${receipt.actor_id}::uuid AND operation=${receipt.operation} AND key=${receipt.key}`,
        );
        const deleted = await rows<{ key: string }>(
          tx,
          sql`DELETE FROM intelligence_mutation_receipts WHERE workspace_id=${workspace.id}::uuid AND actor_id=${receipt.actor_id}::uuid AND operation=${receipt.operation} AND key=${receipt.key} AND expires_at<=CURRENT_TIMESTAMP AND ${allowed} RETURNING key`,
        );
        if (deleted.length) {
          await options.onCleared(workspace.id);
          cleared++;
        }
        if (!options.shouldContinue()) break;
      }
    }
    return cleared;
  }

  async expiredRetainedContentSummary(
    tx: AppTxExecutor,
  ): Promise<ContentRetentionSummary> {
    const [summary] = await rows<ContentRetentionSummary>(
      tx,
      sql`SELECT
      (SELECT count(*)::int FROM intelligence_evidence e WHERE e.redacted_at IS NULL AND EXISTS(SELECT 1 FROM intelligence_evidence_revisions r WHERE r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.captured_at<=CURRENT_TIMESTAMP-interval '365 days')) AS "expiredEvidencePending",
      (SELECT count(*)::int FROM intelligence_insights i WHERE i.status<>'redacted' AND i.created_at<=CURRENT_TIMESTAMP-interval '365 days') AS "expiredInsightsPending"`,
    );
    return summary ?? { expiredEvidencePending: 0, expiredInsightsPending: 0 };
  }

  async expireRetainedContent(
    tx: AppTxExecutor,
    options: ContentRetentionOptions,
  ): Promise<ContentRetentionCounts> {
    const result: ContentRetentionCounts = {
      evidenceExpired: 0,
      insightsExpired: 0,
    };
    if (!options.shouldContinue()) return result;
    const canExpireEvidence = options.canExpireEvidence !== false;
    const workspaces = await rows<{ id: string }>(
      tx,
      sql`SELECT w.id FROM identity_workspaces w WHERE
      (${canExpireEvidence} AND EXISTS(SELECT 1 FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id WHERE e.workspace_id=w.id AND e.redacted_at IS NULL AND r.captured_at<=CURRENT_TIMESTAMP-interval '365 days')) OR
      EXISTS(SELECT 1 FROM intelligence_insights i WHERE i.workspace_id=w.id AND i.status<>'redacted' AND i.created_at<=CURRENT_TIMESTAMP-interval '365 days')
      ORDER BY LEAST(
        (SELECT min(r.captured_at) FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id WHERE e.workspace_id=w.id AND e.redacted_at IS NULL AND r.captured_at<=CURRENT_TIMESTAMP-interval '365 days'),
        (SELECT min(i.created_at) FROM intelligence_insights i WHERE i.workspace_id=w.id AND i.status<>'redacted' AND i.created_at<=CURRENT_TIMESTAMP-interval '365 days')
      ),w.id LIMIT ${CONTENT_RETENTION_BATCH_LIMIT} FOR UPDATE OF w SKIP LOCKED`,
    );
    for (const workspace of workspaces) {
      let remaining =
        CONTENT_RETENTION_BATCH_LIMIT -
        result.evidenceExpired -
        result.insightsExpired;
      if (remaining <= 0 || !options.shouldContinue()) break;
      const state = await rows<{ workspace_id: string }>(
        tx,
        sql`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${workspace.id}::uuid FOR UPDATE SKIP LOCKED`,
      );
      if (!state.length || !options.shouldContinue()) continue;
      const candidates = await rows<{
        kind: "evidence" | "insight";
        id: string;
      }>(
        tx,
        sql`SELECT kind,id FROM (
        SELECT 'evidence'::text AS kind,e.id,min(r.captured_at) AS born FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id
          WHERE ${canExpireEvidence} AND e.workspace_id=${workspace.id}::uuid AND e.redacted_at IS NULL GROUP BY e.id HAVING min(r.captured_at)<=CURRENT_TIMESTAMP-interval '365 days'
        UNION ALL SELECT 'insight'::text,i.id,i.created_at FROM intelligence_insights i WHERE i.workspace_id=${workspace.id}::uuid AND i.status<>'redacted' AND i.created_at<=CURRENT_TIMESTAMP-interval '365 days'
      ) candidates ORDER BY born,kind,id LIMIT ${remaining}`,
      );
      for (const candidate of candidates) {
        remaining =
          CONTENT_RETENTION_BATCH_LIMIT -
          result.evidenceExpired -
          result.insightsExpired;
        if (remaining <= 0 || !options.shouldContinue()) break;
        if (candidate.kind === "evidence") {
          const [head] = await rows<{ version: number }>(
            tx,
            sql`SELECT e.version FROM intelligence_evidence e WHERE e.workspace_id=${workspace.id}::uuid AND e.id=${candidate.id}::uuid AND e.redacted_at IS NULL AND EXISTS(SELECT 1 FROM intelligence_evidence_revisions r WHERE r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.captured_at<=CURRENT_TIMESTAMP-interval '365 days') FOR UPDATE OF e SKIP LOCKED`,
          );
          if (!head || !options.shouldContinue()) continue;
          await this.scrubEvidence(
            tx,
            workspace.id,
            candidate.id,
            Number(head.version),
          );
          await options.onExpired(workspace.id, candidate.id, "evidence");
          result.evidenceExpired++;
        } else {
          // Match the owning source-before-insight order before taking its row lock.
          await this.lockInsightSources(tx, workspace.id, candidate.id);
          if (!options.shouldContinue()) break;
          const [insight] = await rows<{ version: number }>(
            tx,
            sql`SELECT version FROM intelligence_insights WHERE workspace_id=${workspace.id}::uuid AND id=${candidate.id}::uuid AND status<>'redacted' AND created_at<=CURRENT_TIMESTAMP-interval '365 days' FOR UPDATE SKIP LOCKED`,
          );
          if (!insight || !options.shouldContinue()) continue;
          await tx.execute(
            sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${workspace.id}::uuid AND insight_id=${candidate.id}::uuid ORDER BY id FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE intelligence_audience_opportunities SET status='archived',version=version+1,updated_at=now() WHERE workspace_id=${workspace.id}::uuid AND insight_id=${candidate.id}::uuid AND status<>'archived'`,
          );
          await tx.execute(
            sql`UPDATE intelligence_insights SET title='Redacted',body='',${this.observations.clearInsight}provider_metadata=NULL,status='redacted',version=version+1,updated_at=now() WHERE workspace_id=${workspace.id}::uuid AND id=${candidate.id}::uuid AND version=${Number(insight.version)} AND status<>'redacted' AND created_at<=CURRENT_TIMESTAMP-interval '365 days'`,
          );
          await tx.execute(sql`UPDATE intelligence_mutation_receipts r SET input_digest=NULL,state='scrubbed',result=NULL
            WHERE r.workspace_id=${workspace.id}::uuid AND r.operation IN ('insight.create','insight.edit','insight.accept','insight.archive') AND
            (r.result->>'id'=${candidate.id} OR EXISTS(SELECT 1 FROM intelligence_receipt_sources s WHERE s.workspace_id=r.workspace_id AND s.actor_id=r.actor_id AND s.operation=r.operation AND s.key=r.key AND s.insight_id=${candidate.id}::uuid))`);
          const [state] = await rows<{ generation: number }>(
            tx,
            sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspace.id}::uuid RETURNING generation`,
          );
          await tx.execute(
            sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,insight_id,destination) VALUES(${workspace.id}::uuid,${state.generation},'research_use_v1','redacted',${candidate.id}::uuid,'planning')`,
          );
          await options.onExpired(workspace.id, candidate.id, "insight");
          result.insightsExpired++;
        }
        if (!options.shouldContinue()) break;
      }
    }
    return result;
  }

  async expiredTerminalQueryCount(tx: AppTxExecutor) {
    const [row] = await rows<{ count: number }>(
      tx,
      sql`SELECT count(*)::int AS count FROM intelligence_research_jobs j WHERE ${expiredTerminalQuery}`,
    );
    return row?.count ?? 0;
  }

  /** Internal maintenance only; caller owns capability, deadline and same-AppTx audit. */
  async clearExpiredTerminalQueries(
    tx: AppTxExecutor,
    options: {
      shouldContinue(): boolean;
      onCleared(workspaceId: string, jobId: string): Promise<void>;
    },
  ) {
    if (!options.shouldContinue()) return 0;
    // Lock the producer prefix before jobs. A busy oldest workspace must not
    // consume the page or block unrelated retained cleanup.
    const workspaces = await rows<{ id: string }>(
      tx,
      sql`SELECT w.id FROM identity_workspaces w
      WHERE EXISTS(SELECT 1 FROM intelligence_research_jobs j WHERE j.workspace_id=w.id AND ${expiredTerminalQuery})
      ORDER BY (SELECT min(j.finished_at) FROM intelligence_research_jobs j WHERE j.workspace_id=w.id AND ${expiredTerminalQuery}),w.id
      LIMIT 10 FOR UPDATE OF w SKIP LOCKED`,
    );
    let cleared = 0;
    for (const workspace of workspaces) {
      if (cleared >= 10 || !options.shouldContinue()) break;
      const state = await rows<{ workspace_id: string }>(
        tx,
        sql`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${workspace.id}::uuid FOR UPDATE SKIP LOCKED`,
      );
      if (!state.length) continue;
      if (!options.shouldContinue()) break;
      const jobs = await rows<{ id: string }>(
        tx,
        sql`SELECT j.id FROM intelligence_research_jobs j
        WHERE j.workspace_id=${workspace.id}::uuid AND ${expiredTerminalQuery}
        ORDER BY j.finished_at,j.id LIMIT ${10 - cleared} FOR UPDATE OF j SKIP LOCKED`,
      );
      for (const job of jobs) {
        if (!options.shouldContinue()) break;
        const updated = await rows<{ id: string }>(
          tx,
          sql`UPDATE intelligence_research_jobs j SET input_refs=
          CASE WHEN j.accounting_protocol='pilot_research_v1' THEN '[]'::jsonb ELSE
            (SELECT coalesce(jsonb_agg(cleaned ORDER BY ordinal) FILTER(WHERE NOT(original ? 'query' AND cleaned='{}'::jsonb)),'[]'::jsonb)
             FROM (SELECT r.value AS original,r.ordinal,
               CASE WHEN jsonb_typeof(r.value)='object' THEN r.value-'query' ELSE r.value END AS cleaned
               FROM jsonb_array_elements(j.input_refs) WITH ORDINALITY r(value,ordinal)) refs)
          END
          WHERE j.workspace_id=${workspace.id}::uuid AND j.id=${job.id}::uuid AND ${expiredTerminalQuery} RETURNING j.id`,
        );
        if (updated.length) {
          await options.onCleared(workspace.id, job.id);
          cleared++;
        }
      }
    }
    return cleared;
  }

  async pendingInvalidationCount(tx: AppTxExecutor) {
    const [row] = await rows<{ count: number }>(
      tx,
      sql`SELECT count(*)::int AS count FROM intelligence_invalidation_outbox WHERE acknowledged_at IS NULL`,
    );
    return row?.count ?? 0;
  }

  async pendingInvalidationSummary(tx: AppTxExecutor) {
    const [row] = await rows<{
      pending: number;
      due: number;
      overdue: number;
      oldestPendingAgeSeconds: number | null;
    }>(
      tx,
      sql`SELECT count(*)::int AS pending,
      count(*) FILTER (WHERE destination='planning' AND next_attempt_at<=CURRENT_TIMESTAMP)::int AS due,
      count(*) FILTER (WHERE created_at<=CURRENT_TIMESTAMP-interval '24 hours')::int AS overdue,
      floor(GREATEST(0,extract(epoch FROM CURRENT_TIMESTAMP-min(created_at))))::double precision AS "oldestPendingAgeSeconds"
      FROM intelligence_invalidation_outbox WHERE acknowledged_at IS NULL`,
    );
    return {
      pending: row?.pending ?? 0,
      due: row?.due ?? 0,
      overdue: row?.overdue ?? 0,
      oldestPendingAgeSeconds: row?.pending
        ? row.oldestPendingAgeSeconds
        : null,
    };
  }

  /** Current pending destinations across the retained evidence/derived-source graph. */
  async pendingEvidenceInvalidationDestinations(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
  ) {
    const result = await rows<{ destination: string }>(
      tx,
      sql`SELECT DISTINCT o.destination
      FROM intelligence_invalidation_outbox o
      WHERE o.workspace_id=${workspaceId}::uuid AND o.acknowledged_at IS NULL AND (
        o.evidence_id=${evidenceId}::uuid OR
        o.insight_id IN (SELECT s.insight_id FROM intelligence_insight_sources s WHERE s.workspace_id=o.workspace_id AND s.evidence_id=${evidenceId}::uuid) OR
        o.opportunity_id IN (SELECT a.id FROM intelligence_audience_opportunities a JOIN intelligence_insight_sources s ON s.workspace_id=a.workspace_id AND s.insight_id=a.insight_id WHERE a.workspace_id=o.workspace_id AND s.evidence_id=${evidenceId}::uuid)
      ) ORDER BY o.destination`,
    );
    return result.map((row) => row.destination);
  }

  async pendingInvalidations(tx: AppTxExecutor, limit: number) {
    return rows<{
      id: string;
      workspace_id: string;
      owner_user_id: string;
      generation: number;
      event_type: "corrected" | "redacted";
      evidence_id: string | null;
      insight_id: string | null;
      destination: string;
    }>(
      tx,
      sql`SELECT o.id,o.workspace_id,w.owner_user_id,o.generation,o.event_type,o.evidence_id,o.insight_id,o.destination FROM intelligence_invalidation_outbox o JOIN identity_workspaces w ON w.id=o.workspace_id WHERE o.acknowledged_at IS NULL AND o.destination='planning' AND o.next_attempt_at<=CURRENT_TIMESTAMP ORDER BY o.next_attempt_at,o.attempts,o.created_at,o.id LIMIT ${limit}`,
    );
  }

  /** Failed delivery has already rolled back; preserve the event for a fair retry. */
  async recordPlanningInvalidationFailure(
    tx: AppTxExecutor,
    workspaceId: string,
    eventId: string,
  ) {
    // Match the coordinator/0044 trigger prefix before locking the event row.
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`,
    );
    await tx.execute(
      sql`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid FOR UPDATE`,
    );
    await tx.execute(
      sql`UPDATE intelligence_invalidation_outbox SET attempts=CASE WHEN attempts<2147483647 THEN attempts+1 ELSE attempts END,next_attempt_at=CURRENT_TIMESTAMP+LEAST(interval '1 hour',interval '5 seconds'*power(2::double precision,LEAST(GREATEST(attempts,0),10))),safe_error='planning_invalidation_delivery_failed' WHERE workspace_id=${workspaceId}::uuid AND id=${eventId}::uuid AND destination='planning' AND acknowledged_at IS NULL`,
    );
  }

  async acknowledgeInvalidation(
    tx: AppTxExecutor,
    workspaceId: string,
    eventId: string,
    receipt: { receiptId: string; appliedGeneration: number },
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [row] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_invalidation_outbox SET acknowledged_at=now(),consumer_receipt_id=${receipt.receiptId},consumer_generation=${receipt.appliedGeneration},attempts=attempts+1,safe_error=NULL WHERE workspace_id=${workspaceId}::uuid AND id=${eventId}::uuid AND acknowledged_at IS NULL AND generation<=${receipt.appliedGeneration} RETURNING id`,
    );
    return Boolean(row);
  }

  async expiredResearchJobs(tx: AppTxExecutor, limit: number) {
    return rows<{
      workspace_id: string;
      id: string;
      requested_by: string;
      provider: string;
      type: string;
      billing_reference: string | null;
      attempt: number;
      fencing_token: string | null;
      state: string;
    }>(
      tx,
      sql`SELECT workspace_id,id,requested_by,provider,type,billing_reference,attempt,fencing_token,state FROM intelligence_research_jobs WHERE accounting_protocol='legacy' AND ((state='queued' AND queued_at<=now()-interval '5 minutes') OR (state='running' AND lease_until<=clock_timestamp())) ORDER BY queued_at,id LIMIT ${limit}`,
    );
  }

  async lockResearchTerminalExecution(
    tx: AppTxExecutor,
    input: { workspaceId: string; jobId: string },
  ) {
    const [workspace] = await rows<{ owner_user_id: string }>(
      tx,
      sql`SELECT owner_user_id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
    );
    if (!workspace) return null;
    await this.lockWorkspace(input.workspaceId, tx);
    const [job] = await rows<{
      id: string;
      workspace_id: string;
      requested_by: string;
      provider: string;
      type: string;
      billing_reference: string | null;
      attempt: number;
      fencing_token: string | null;
      lease_until: Date | null;
      state: string;
      config_revision: string;
    }>(
      tx,
      sql`SELECT id,workspace_id,requested_by,provider,type,billing_reference,attempt,fencing_token,lease_until,state,config_revision FROM intelligence_research_jobs WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid FOR UPDATE`,
    );
    return job ? { ...job, owner_user_id: workspace.owner_user_id } : null;
  }

  async cancelRevokedResearchExecution(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      requestedBy: string;
      provider: string;
      type: string;
      reservationId: string;
      attempt: number;
      fencingToken: string;
      beforeWrite: () => void;
    },
  ) {
    input.beforeWrite();
    const [row] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='initiator_revoked',finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state='unknown' WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND requested_by=${input.requestedBy}::uuid AND provider=${input.provider} AND type=${input.type} AND billing_reference=${input.reservationId} AND attempt=${input.attempt} AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() RETURNING id`,
    );
    return Boolean(row);
  }

  async failClaimedResearchExecution(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      requestedBy: string;
      provider: string;
      type: string;
      reservationId: string;
      attempt: number;
      fencingToken: string;
      reason: string;
      beforeWrite: () => void;
    },
  ) {
    input.beforeWrite();
    const [row] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='failed',finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state='unknown',safe_reason=${input.reason.slice(0, 64)} WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND requested_by=${input.requestedBy}::uuid AND provider=${input.provider} AND type=${input.type} AND billing_reference=${input.reservationId} AND attempt=${input.attempt} AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() RETURNING id`,
    );
    return Boolean(row);
  }

  async expireClaimedResearchExecution(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      requestedBy: string;
      provider: string;
      type: string;
      reservationId: string;
      attempt: number;
      fencingToken: string;
      beforeWrite: () => void;
    },
  ) {
    input.beforeWrite();
    const [row] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='failed',finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state='unknown',safe_reason='interrupted' WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND requested_by=${input.requestedBy}::uuid AND provider=${input.provider} AND type=${input.type} AND billing_reference=${input.reservationId} AND attempt=${input.attempt} AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until<=clock_timestamp() RETURNING id`,
    );
    return Boolean(row);
  }

  async reconcileExpiredResearchJob(
    tx: AppTxExecutor,
    workspaceId: string,
    jobId: string,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [row] = await rows<{ id: string; state: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='failed',finished_at=now(),fencing_token=NULL,lease_until=NULL,billing_state=CASE WHEN billing_state IN ('reserved','unknown') THEN 'unknown' ELSE billing_state END,safe_reason=CASE WHEN state='queued' THEN 'queue_expired' ELSE 'interrupted' END WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND ((state='queued' AND queued_at<=now()-interval '5 minutes') OR (state='running' AND lease_until<=now())) RETURNING id,state`,
    );
    return Boolean(row);
  }

  async claimResearchJob(
    tx: AppTxExecutor,
    workspaceId: string,
    jobId: string,
    currentConfigRevision?: string,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [job] = await rows<{
      id: string;
      requested_by: string;
      type: string;
      provider: string;
      input_refs: Array<{ id?: string; version?: number; query?: string }>;
      generation: number;
      config_revision: string;
      state: string;
      billing_reference: string | null;
    }>(
      tx,
      sql`SELECT id,requested_by,type,provider,input_refs,generation,config_revision,state,billing_reference FROM intelligence_research_jobs WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid FOR UPDATE`,
    );
    if (job?.state !== "queued" || !job?.billing_reference) return null;
    await this.requireContentAvailable(tx, workspaceId);
    if (
      currentConfigRevision !== undefined &&
      job.config_revision !== currentConfigRevision
    ) {
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='config_changed',finished_at=now(),fencing_token=NULL,lease_until=NULL WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND state='queued'`,
      );
      return null;
    }
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid`,
    );
    if (job.generation !== state?.generation) {
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='inputs_invalidated',finished_at=now() WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND state='queued'`,
      );
      return null;
    }
    const snapshots = job.input_refs.filter(
      (item) => item.id && item.version,
    ) as Array<{ id: string; version: number }>;
    let competitors: Array<{
      id: string;
      version: number;
      meta_page_id: string | null;
    }> = [];
    if (job.type === "competitor_ads") {
      competitors = await this.researchCompetitorInputs(
        tx,
        workspaceId,
        snapshots.map((row) => row.id),
      );
      if (
        competitors.some(
          (row) =>
            snapshots.find((snapshot) => snapshot.id === row.id)?.version !==
            row.version,
        )
      ) {
        await tx.execute(
          sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='inputs_changed',finished_at=now() WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND state='queued'`,
        );
        return null;
      }
    }
    const token = randomUUID();
    const [claimed] = await rows<{ fencing_token: string; attempt: number }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='running',attempt=1,fencing_token=${token}::uuid,lease_until=clock_timestamp()+interval '90 seconds',started_at=clock_timestamp() WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND state='queued' AND billing_state='reserved' RETURNING fencing_token,attempt`,
    );
    if (!claimed) return null;
    return {
      ...job,
      reservationId: job.billing_reference,
      fencingToken: claimed.fencing_token,
      attempt: claimed.attempt,
      snapshots,
      competitors,
      query: job.input_refs.find((row) => row.query)?.query,
    };
  }

  async finishResearchJob(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      type: string;
      fencingToken: string;
      results: Array<{
        result: ProviderResult;
        target?: {
          id: string;
          version: number;
        };
      }>;
      digestSecret: string;
      billingState?: "settled" | "unknown";
      currentConfigRevision?: string;
      requestedBy?: string;
      provider?: string;
      reservationId?: string;
      attempt?: number;
      beforeWrite?: () => void;
    },
  ) {
    await this.lockWorkspace(input.workspaceId, tx);
    const [job] = await rows<{
      id: string;
      generation: number;
      state: string;
      input_refs: Array<{ id?: string; version?: number; query?: string }>;
      config_revision: string;
      type: string;
      provider: string;
    }>(
      tx,
      sql`SELECT id,type,provider,generation,state,input_refs,config_revision FROM intelligence_research_jobs WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND (${input.requestedBy ?? null}::uuid IS NULL OR requested_by=${input.requestedBy ?? null}::uuid) AND (${input.provider ?? null}::text IS NULL OR provider=${input.provider ?? null}) AND (${input.reservationId ?? null}::text IS NULL OR billing_reference=${input.reservationId ?? null}) AND (${input.attempt ?? null}::int IS NULL OR attempt=${input.attempt ?? null}) AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() FOR UPDATE`,
    );
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${input.workspaceId}::uuid`,
    );
    if (!job) return { committed: false, inserted: 0 };
    let validTargets = true;
    if (input.type === "competitor_ads") {
      const snapshots = job.input_refs.filter(
        (ref) => ref.id && ref.version,
      ) as Array<{ id: string; version: number }>;
      const active = await rows<{ id: string; version: number }>(
        tx,
        sql`SELECT id,version FROM intelligence_competitors WHERE workspace_id=${input.workspaceId}::uuid AND archived_at IS NULL AND id=ANY(ARRAY[${sql.join(
          snapshots.map((ref) => sql`${ref.id}::uuid`),
          sql`, `,
        )}]::uuid[]) ORDER BY id`,
      );
      const expected = [...snapshots].sort((a, b) => a.id.localeCompare(b.id));
      validTargets =
        active.length === expected.length &&
        active.every(
          (target, index) =>
            target.id === expected[index]?.id &&
            target.version === expected[index]?.version,
        );
    }
    const validConfig =
      input.currentConfigRevision === undefined ||
      job.config_revision === input.currentConfigRevision;
    if (job.generation !== state?.generation || !validTargets || !validConfig) {
      input.beforeWrite?.();
      const [cancelled] = await rows<{ id: string }>(
        tx,
        sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason=${!validConfig ? "config_changed" : "inputs_changed"},finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state='unknown' WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND (${input.requestedBy ?? null}::uuid IS NULL OR requested_by=${input.requestedBy ?? null}::uuid) AND (${input.provider ?? null}::text IS NULL OR provider=${input.provider ?? null}) AND (${input.reservationId ?? null}::text IS NULL OR billing_reference=${input.reservationId ?? null}) AND (${input.attempt ?? null}::int IS NULL OR attempt=${input.attempt ?? null}) AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() RETURNING id`,
      );
      if (!cancelled) return { committed: false, inserted: 0 };
      return { committed: false, inserted: 0, cancelled: true };
    }
    if (job.type !== input.type)
      throw new IntelligenceError(
        "conflict",
        "research_provider_provenance_mismatch",
      );
    const { inserted, observations, partial, truncated, requestId } =
      await this.persistResearchObservations(tx, {
        ...input,
        provider: job.provider,
      });
    const finishedState: "partial" | "succeeded" = partial
      ? "partial"
      : "succeeded";
    input.beforeWrite?.();
    const [finished] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state=${finishedState},finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state=${input.billingState ?? "unknown"},provider_request_id=${requestId},safe_reason=${partial ? (truncated ? "observation_limit" : "provider_partial") : null} WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND (${input.requestedBy ?? null}::uuid IS NULL OR requested_by=${input.requestedBy ?? null}::uuid) AND (${input.provider ?? null}::text IS NULL OR provider=${input.provider ?? null}) AND (${input.reservationId ?? null}::text IS NULL OR billing_reference=${input.reservationId ?? null}) AND (${input.attempt ?? null}::int IS NULL OR attempt=${input.attempt ?? null}) AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() RETURNING id`,
    );
    if (!finished) throw new Error("research_terminal_fence_lost");
    return { committed: true, inserted, observations, outcome: finishedState };
  }

  /** Fact persistence only. Caller owns current authority and the ordered transaction;
   * this never finalizes a job or settles accounting. Legacy and pilot share dedup. */
  async persistResearchObservations(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      type: string;
      provider: string;
      results: Array<{
        result: ProviderResult;
        target?: { id: string; version: number };
      }>;
      pilotChildOrdinal?: number;
      digestSecret: string;
      beforeWrite?: () => void;
    },
  ) {
    const sourceClass =
      (input.type === "customer_sources" || input.type === "trend_sources") &&
      input.provider === "tavily"
        ? "discovered_source"
        : input.type === "competitor_ads" &&
            input.provider === "meta_ad_library"
          ? "competitor_ad"
          : null;
    if (
      !sourceClass ||
      (input.pilotChildOrdinal !== undefined &&
        (sourceClass !== "competitor_ad" ||
          !Number.isInteger(input.pilotChildOrdinal) ||
          input.pilotChildOrdinal < 0 ||
          input.pilotChildOrdinal >= 10 ||
          input.results.length !== 1 ||
          !input.results[0].target)) ||
      input.results.some((entry) => entry.result.provider !== input.provider)
    ) {
      throw new IntelligenceError(
        "conflict",
        "research_provider_provenance_mismatch",
      );
    }
    const candidates = input.results.flatMap((entry) =>
      entry.result.observations.map((item) => ({ ...entry, item })),
    );
    const truncated = candidates.length > 100;
    const observed = candidates.slice(0, 100);
    const suppressed = await this.erasure.suppressedContentIndices(
      tx,
      input.workspaceId,
      observed.map(({ item, result }) => ({
        provider: result.provider,
        providerVersion: result.version,
        externalId: item.externalId ?? null,
        excerpt: item.excerpt.slice(0, 10000),
        referenceUrl: item.url,
        payload: item.sourceMetadata ?? null,
      })),
    );
    // Retain the provider count, including unusable ads. Missing copy must
    // never erase a previous usable revision or produce a delivery.
    const bounded = observed.filter(
      ({ item }, index) =>
        !suppressed.has(index) &&
        (input.pilotChildOrdinal === undefined ||
          item.excerpt.trim().length > 0),
    );
    const partial =
      truncated ||
      input.results.some((entry) => entry.result.outcome === "partial");
    const requestId =
      input.results
        .map((entry) => entry.result.requestId)
        .filter(Boolean)
        .join(",")
        .slice(0, 256) || null;
    // Discover existing producer identities under the already-held Intelligence
    // fence, then lock all shared source rows before any dependent insight.
    const existingSourceIds = new Set<string>();
    for (const { item, result } of bounded) {
      const digest = item.externalId
        ? null
        : createHmac("sha256", input.digestSecret)
            .update(item.url)
            .digest("hex");
      const found = await rows<{ id: string }>(
        tx,
        item.externalId
          ? sql`SELECT id FROM intelligence_evidence WHERE workspace_id=${input.workspaceId}::uuid AND provider=${result.provider} AND provider_version=${result.version} AND external_id=${item.externalId}`
          : sql`SELECT id FROM intelligence_evidence WHERE workspace_id=${input.workspaceId}::uuid AND provider=${result.provider} AND provider_version=${result.version} AND identity_digest=${digest}`,
      );
      for (const row of found) existingSourceIds.add(row.id);
    }
    const sortedSourceIds = [...existingSourceIds].sort();
    for (const id of sortedSourceIds) {
      await tx.execute(
        sql`SELECT id FROM intelligence_evidence WHERE workspace_id=${input.workspaceId}::uuid AND id=${id}::uuid FOR UPDATE`,
      );
      await tx.execute(
        sql`SELECT revision FROM intelligence_evidence_revisions WHERE workspace_id=${input.workspaceId}::uuid AND evidence_id=${id}::uuid ORDER BY revision FOR UPDATE`,
      );
    }
    if (sortedSourceIds.length) {
      await tx.execute(
        sql`SELECT id FROM intelligence_insights WHERE workspace_id=${input.workspaceId}::uuid AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${input.workspaceId}::uuid AND evidence_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(sortedSourceIds)}::jsonb))) ORDER BY id FOR UPDATE`,
      );
      await tx.execute(
        sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${input.workspaceId}::uuid AND insight_id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${input.workspaceId}::uuid AND evidence_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(sortedSourceIds)}::jsonb))) ORDER BY id FOR UPDATE`,
      );
    }
    input.beforeWrite?.();
    const [batch] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO intelligence_research_batches(workspace_id,job_id,${input.pilotChildOrdinal === undefined ? sql`` : sql`child_ordinal,`}outcome,returned_count,inserted_count,incomplete_reason) VALUES (${input.workspaceId}::uuid,${input.jobId}::uuid,${input.pilotChildOrdinal === undefined ? sql`` : sql`${input.pilotChildOrdinal},`}${partial ? "partial" : "succeeded"},${observed.length},0,${partial ? (truncated ? "observation_limit" : "provider_partial") : null}) RETURNING id`,
    );
    let inserted = 0;
    let observations = 0;
    const associatedEvidenceIds = new Set<string>();
    for (const entry of bounded) {
      const item = entry.item;
      const target = entry.target ?? { id: input.jobId, version: 1 };
      const excerpt = item.excerpt.slice(0, 10_000);
      const identityDigest = item.externalId
        ? null
        : createHmac("sha256", input.digestSecret)
            .update(item.url)
            .digest("hex");
      const evidenceKind =
        input.type === "competitor_ads"
          ? "competitor_ad"
          : input.type === "customer_sources"
            ? "manual_customer"
            : "trend_source";
      const [created] = await rows<{ id: string; current_revision: number }>(
        tx,
        sql`INSERT INTO intelligence_evidence(workspace_id,kind,origin,provider,provider_version,external_id,identity_digest) VALUES (${input.workspaceId}::uuid,${evidenceKind},'provider',${entry.result.provider},${entry.result.version},${item.externalId ?? null},${identityDigest}) ON CONFLICT DO NOTHING RETURNING id,current_revision`,
      );
      let evidence = created;
      const isNew = Boolean(created);
      let revision = 1;
      if (!evidence) {
        const [prior] = await rows<{
          id: string;
          current_revision: number;
          redacted_at: Date | null;
          kind: string;
          origin: string;
        }>(
          tx,
          item.externalId
            ? sql`SELECT id,kind,origin,current_revision,redacted_at FROM intelligence_evidence WHERE workspace_id=${input.workspaceId}::uuid AND provider=${entry.result.provider} AND provider_version=${entry.result.version} AND external_id=${item.externalId}`
            : sql`SELECT id,kind,origin,current_revision,redacted_at FROM intelligence_evidence WHERE workspace_id=${input.workspaceId}::uuid AND provider=${entry.result.provider} AND provider_version=${entry.result.version} AND identity_digest=${identityDigest}`,
        );
        if (
          !prior ||
          prior.redacted_at ||
          prior.origin !== "provider" ||
          !(sourceClass === "discovered_source"
            ? ["manual_customer", "trend_source"].includes(prior.kind)
            : prior.kind === "competitor_ad")
        )
          continue;
        evidence = prior;
        revision = prior.current_revision;
      }
      const metadata = item.sourceMetadata
        ? JSON.stringify(item.sourceMetadata)
        : null;
      const observedAt =
        item.observedAt &&
        Number.isFinite(new Date(item.observedAt).getTime()) &&
        new Date(item.observedAt).getTime() <= Date.now() + 5 * 60_000
          ? new Date(item.observedAt).toISOString()
          : null;
      if (isNew) {
        await tx.execute(
          sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,payload,reference_url,observed_at,origin,provider,provider_version,external_id,dedupe_digest,source_class) VALUES (${input.workspaceId}::uuid,${evidence.id}::uuid,1,${excerpt},${metadata}::jsonb,${item.url},${observedAt},'provider',${entry.result.provider},${entry.result.version},${item.externalId ?? null},${identityDigest},${sourceClass})`,
        );
        inserted++;
      } else {
        const [previous] = await rows<{
          excerpt: string | null;
          reference_url: string | null;
          observed_at: Date | null;
          payload: unknown;
          source_class: string | null;
          origin: string;
          provider: string | null;
          provider_version: string | null;
        }>(
          tx,
          sql`SELECT excerpt,reference_url,observed_at,payload,source_class,origin,provider,provider_version FROM intelligence_evidence_revisions WHERE workspace_id=${input.workspaceId}::uuid AND evidence_id=${evidence.id}::uuid AND revision=${evidence.current_revision}`,
        );
        if (
          !previous ||
          previous.source_class !== sourceClass ||
          previous.origin !== "provider" ||
          previous.provider !== input.provider ||
          previous.provider_version !== entry.result.version
        )
          continue;
        const previousPayload = previous?.payload
          ? JSON.stringify(previous.payload)
          : null;
        const changed =
          Boolean(previous) &&
          (previous.excerpt !== excerpt ||
            previous.reference_url !== item.url ||
            (previous.observed_at?.toISOString() ?? null) !== observedAt ||
            previousPayload !== metadata);
        if (changed) {
          revision = evidence.current_revision + 1;
          await tx.execute(
            sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,payload,reference_url,observed_at,origin,provider,provider_version,external_id,dedupe_digest,source_class) VALUES (${input.workspaceId}::uuid,${evidence.id}::uuid,${revision},${excerpt},${metadata}::jsonb,${item.url},${observedAt},'provider',${entry.result.provider},${entry.result.version},${item.externalId ?? null},${identityDigest},${sourceClass})`,
          );
          await tx.execute(
            sql`UPDATE intelligence_evidence SET current_revision=${revision},version=version+1 WHERE workspace_id=${input.workspaceId}::uuid AND id=${evidence.id}::uuid`,
          );
          await this.invalidateEvidenceOpportunities(
            tx,
            input.workspaceId,
            evidence.id,
          );
          await tx.execute(
            sql`UPDATE intelligence_insights SET status='stale',version=version+1,updated_at=now() WHERE workspace_id=${input.workspaceId}::uuid AND (status='accepted' OR (kind='trend' AND status='draft')) AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${input.workspaceId}::uuid AND evidence_id=${evidence.id}::uuid AND revision<>${revision})`,
          );
          const [generation] = await rows<{ generation: number }>(
            tx,
            sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${input.workspaceId}::uuid RETURNING generation`,
          );
          await tx.execute(
            sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination${input.pilotChildOrdinal === undefined ? sql`` : sql`,research_batch_id`}) VALUES (${input.workspaceId}::uuid,${generation.generation},'research_use_v1','corrected',${evidence.id}::uuid,'planning'${input.pilotChildOrdinal === undefined ? sql`` : sql`,${batch.id}::uuid`})`,
          );
        }
      }
      const isCompetitor = input.type === "competitor_ads";
      const targetType = isCompetitor ? "competitor" : "source";
      await tx.execute(
        sql`INSERT INTO intelligence_batch_observations(workspace_id,batch_id,evidence_id,revision,target_type,target_id,competitor_id,target_version) VALUES (${input.workspaceId}::uuid,${batch.id}::uuid,${evidence.id}::uuid,${revision},${targetType},${target.id}::uuid,${isCompetitor ? target.id : null}::uuid,${target.version}) ON CONFLICT DO NOTHING`,
      );
      associatedEvidenceIds.add(evidence.id);
      observations++;
    }
    if (associatedEvidenceIds.size)
      await associateResearchReceiptSources(
        tx,
        input.workspaceId,
        input.jobId,
        [...associatedEvidenceIds],
      );
    await tx.execute(
      sql`UPDATE intelligence_research_batches SET inserted_count=${inserted} WHERE workspace_id=${input.workspaceId}::uuid AND id=${batch.id}::uuid`,
    );
    return {
      inserted,
      observations,
      partial,
      truncated,
      requestId,
      batchId: batch.id,
    };
  }

  async failResearchJob(
    tx: AppTxExecutor,
    input: {
      workspaceId: string;
      jobId: string;
      fencingToken: string;
      reason: string;
      billingState?: "settled" | "released" | "unknown";
      requestedBy?: string;
      provider?: string;
      reservationId?: string;
      attempt?: number;
      beforeWrite?: () => void;
    },
  ) {
    await this.lockWorkspace(input.workspaceId, tx);
    input.beforeWrite?.();
    const [row] = await rows<{ id: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='failed',finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state=${input.billingState ?? "unknown"},safe_reason=${input.reason.slice(0, 64)} WHERE accounting_protocol='legacy' AND workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid AND (${input.requestedBy ?? null}::uuid IS NULL OR requested_by=${input.requestedBy ?? null}::uuid) AND (${input.provider ?? null}::text IS NULL OR provider=${input.provider ?? null}) AND (${input.reservationId ?? null}::text IS NULL OR billing_reference=${input.reservationId ?? null}) AND (${input.attempt ?? null}::int IS NULL OR attempt=${input.attempt ?? null}) AND fencing_token=${input.fencingToken}::uuid AND state='running' AND lease_until>clock_timestamp() RETURNING id`,
    );
    return Boolean(row);
  }

  async cancelResearchJob(
    tx: AppTxExecutor,
    workspaceId: string,
    jobId: string,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [protocol] = await rows<{ accounting_protocol: string }>(
      tx,
      sql`SELECT accounting_protocol FROM intelligence_research_jobs WHERE workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid FOR UPDATE`,
    );
    if (protocol && protocol.accounting_protocol !== "legacy")
      throw new IntelligenceError(
        "unavailable",
        "pilot_research_cancel_unavailable",
      );

    const [job] = await rows<{ id: string; state: string }>(
      tx,
      sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='user_cancelled',finished_at=now(),fencing_token=NULL,lease_until=NULL,billing_state=CASE WHEN billing_state='reserved' THEN 'unknown' ELSE billing_state END WHERE accounting_protocol='legacy' AND workspace_id=${workspaceId}::uuid AND id=${jobId}::uuid AND state IN ('queued','running') RETURNING id,state`,
    );
    if (job) return { id: job.id, state: job.state };
    return this.researchStatus(tx, workspaceId, jobId);
  }

  async radarSnapshot(
    tx: AppTxExecutor,
    workspaceId: string,
    metaAvailable: boolean,
    continuation?: { jobId: string; page: number },
  ) {
    const generation = await this.currentGeneration(tx, workspaceId);
    const competitors = await this.listCompetitors(workspaceId, tx);
    const openRefreshes = await rows<{
      id: string;
      state: string;
      cancelRequested: boolean;
      plannedCount: number;
      completedCount: number;
      unknownCount: number;
    }>(tx, openCompetitorRefreshes(workspaceId));
    const [newest] = await rows<{
      id: string;
      state: string;
      safe_reason: string | null;
      finished_at: Date | null;
      cancelRequested: boolean;
    }>(
      tx,
      sql`SELECT j.id,j.state,j.safe_reason,j.finished_at,(o.cancel_requested_at IS NOT NULL) AS "cancelRequested"
      FROM ${researchJobTable} WHERE j.workspace_id=${workspaceId}::uuid AND j.type='competitor_ads'
      ORDER BY j.queued_at DESC,j.id DESC LIMIT 1`,
    );
    const pending = openRefreshes.find((job) => job.id === newest?.id);
    // Prefer the most recently requested completed family. A slow older
    // refresh must not hide a newer one, or make its page cursor valid again.
    const [result] = await rows<{
      id: string;
      outcome: "partial" | "succeeded" | "cancelled";
      accounting_protocol: string;
      received_at: Date;
      returned_count: number;
    }>(
      tx,
      sql`SELECT j.id,j.state AS outcome,j.accounting_protocol,
        coalesce(j.finished_at,max(b.received_at)) AS received_at,sum(b.returned_count)::int AS returned_count
      FROM intelligence_research_batches b
      JOIN intelligence_research_jobs j ON j.workspace_id=b.workspace_id AND j.id=b.job_id
      WHERE b.workspace_id=${workspaceId}::uuid AND j.type='competitor_ads'
        AND ((j.accounting_protocol='legacy' AND j.state IN ('succeeded','partial'))
          OR (j.accounting_protocol='pilot_research_v1' AND j.billing_state='settled'
            AND EXISTS (SELECT 1 FROM intelligence_pilot_research_operations o
              JOIN intelligence_research_aggregates a ON a.workspace_id=o.workspace_id AND a.job_id=o.job_id
                AND a.revision_id=o.final_revision_id
              WHERE o.workspace_id=j.workspace_id AND o.job_id=j.id
                AND (j.state IN ('succeeded','partial') OR (j.state='cancelled' AND a.decision='capture')))))
      GROUP BY j.workspace_id,j.id,j.queued_at,j.finished_at,j.state,j.accounting_protocol
      ORDER BY j.queued_at DESC,j.id DESC LIMIT 1`,
    );
    if (continuation && continuation.jobId !== result?.id)
      throw new IntelligenceError("conflict", "radar_result_changed");
    const page = continuation?.page ?? 1;
    let observations: Array<Record<string, unknown>> = [];
    let deliveredCount = 0,
      unavailableCount = 0;
    if (result?.accounting_protocol === "pilot_research_v1") {
      const [proof] = await rows<{
        delivered: number;
        readable: number;
        observations: Array<Record<string, unknown>>;
      }>(tx, competitorDeliveryPage(workspaceId, result.id, page));
      if (!proof)
        throw new IntelligenceError("unavailable", "radar_results_unavailable");
      deliveredCount = proof.delivered;
      unavailableCount = proof.delivered - proof.readable;
      observations = proof.observations;
    } else if (result) {
      // Legacy batches have no delivery ledger and retain the original
      // single-batch projection. Their historical source class is captured.
      observations = await rows<Record<string, unknown>>(
        tx,
        sql`SELECT bo.evidence_id AS id,e.kind,r.revision AS captured_revision,
          e.current_revision,r.source_class AS "sourceClass",r.excerpt,r.reference_url,r.observed_at,r.captured_at,
          bo.target_id AS competitor_id,bo.target_version,c.version AS current_target_version,
          (bo.target_version<>c.version OR r.revision<>e.current_revision) AS stale
        FROM intelligence_batch_observations bo
        JOIN intelligence_research_batches b ON b.workspace_id=bo.workspace_id AND b.id=bo.batch_id
        JOIN intelligence_evidence e ON e.workspace_id=bo.workspace_id AND e.id=bo.evidence_id
        JOIN intelligence_evidence_revisions r ON r.workspace_id=bo.workspace_id AND r.evidence_id=bo.evidence_id AND r.revision=bo.revision
        JOIN intelligence_competitors c ON c.workspace_id=bo.workspace_id AND c.id=bo.target_id
        WHERE bo.workspace_id=${workspaceId}::uuid AND b.job_id=${result.id}::uuid AND bo.target_type='competitor'
          AND e.redacted_at IS NULL AND c.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM intelligence_evidence_revisions old
            WHERE old.workspace_id=e.workspace_id AND old.evidence_id=e.id AND old.captured_at<=CURRENT_TIMESTAMP-interval '365 days')
        ORDER BY bo.captured_at DESC,bo.evidence_id,bo.revision LIMIT 100`,
      );
      deliveredCount = observations.length;
    }
    const pageCount = Math.max(1, Math.ceil(deliveredCount / 100));
    if (!Number.isInteger(page) || page < 1 || page > pageCount)
      throw new IntelligenceError("validation", "invalid_radar_page");
    let status: string;
    if (pending?.unknownCount) status = "outcome_unknown";
    else if (pending?.cancelRequested) status = "cancellation_requested";
    else if (newest?.state === "queued" || newest?.state === "running")
      status = newest.state;
    else if (newest?.state === "cancelled" && result?.id === newest.id)
      status = "cancelled_partial";
    else if (newest?.state === "failed" || newest?.state === "cancelled")
      status = result ? `${newest.state}_previous_results` : newest.state;
    else if (!competitors.length && !openRefreshes.length)
      status = "no_competitors";
    else if (
      result &&
      deliveredCount > 0 &&
      unavailableCount === deliveredCount
    )
      status = "results_unavailable";
    else if (result?.outcome === "partial") status = "partial";
    else if (result && result.returned_count === 0 && deliveredCount === 0)
      status = "zero_results";
    else if (result)
      status = deliveredCount > 0 ? "observations" : "results_unavailable";
    else
      status = metaAvailable ? "never_researched" : "configuration_unavailable";
    return {
      generation,
      status,
      activeCompetitorCount: competitors.length,
      newestRefresh: newest
        ? {
            id: newest.id,
            state: newest.state,
            reason: newest.safe_reason,
            finishedAt: timestampIso(newest.finished_at),
            cancelRequested: newest.cancelRequested,
            unresolved: Boolean(pending),
            unknownCount: pending?.unknownCount ?? 0,
          }
        : null,
      lastSuccessfulAt: result ? timestampIso(result.received_at) : null,
      resultJobId: result?.id ?? null,
      resultState:
        result?.outcome === "cancelled" ? "partial" : (result?.outcome ?? null),
      resultCancelled: result?.outcome === "cancelled",
      openRefreshes,
      deliveredCount,
      unavailableCount,
      page,
      pageCount,
      observations,
    };
  }

  async getInsight(tx: AppTxExecutor, workspaceId: string, insightId: string) {
    const [insight] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT id,kind,title,body,derivation,status,version,created_at,updated_at,${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired,${this.observations.insightDetails} FROM intelligence_insights i WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid AND status<>'redacted'`,
    );
    if (!insight) throw new IntelligenceError("not_found");
    if (insight.expired === true) return visibleInsight(insight);
    const sources = await rows<{ evidence_id: string; revision: number }>(
      tx,
      sql`SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid ORDER BY evidence_id`,
    );
    return { ...visibleInsight(insight), sources };
  }

  async lockReceiptScope(tx: AppTxExecutor, key: ReceiptKey) {
    await this.lockWorkspace(key.workspaceId, tx);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${key.actorId}:${key.operation}:${key.key}`},0))`,
    );
  }
  async findReceipt(
    tx: AppTxExecutor,
    key: ReceiptKey,
    now: Date,
  ): Promise<Receipt | null> {
    const [r] = await rows<{
      input_digest: string | null;
      state: "committed" | "scrubbed";
      result: Record<string, unknown> | null;
      expires_at: Date;
    }>(
      tx,
      sql`SELECT input_digest,state,result,expires_at FROM intelligence_mutation_receipts WHERE workspace_id=${key.workspaceId}::uuid AND actor_id=${key.actorId}::uuid AND operation=${key.operation} AND key=${key.key} AND expires_at>${now.toISOString()} FOR UPDATE`,
    );
    return r
      ? {
          ...key,
          digest: r.input_digest,
          state: r.state,
          result: r.result,
          expiresAt: r.expires_at,
        }
      : null;
  }
  async saveReceipt(tx: AppTxExecutor, receipt: Receipt) {
    await tx.execute(
      sql`DELETE FROM intelligence_receipt_sources WHERE workspace_id=${receipt.workspaceId}::uuid AND actor_id=${receipt.actorId}::uuid AND operation=${receipt.operation} AND key=${receipt.key}`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at) VALUES (${receipt.workspaceId}::uuid,${receipt.actorId}::uuid,${receipt.operation},${receipt.key},${receipt.digest},${receipt.state},${receipt.result ? JSON.stringify(receipt.result) : null}::jsonb,${receipt.expiresAt.toISOString()}) ON CONFLICT (workspace_id,actor_id,operation,key) DO UPDATE SET input_digest=EXCLUDED.input_digest,state=EXCLUDED.state,result=EXCLUDED.result,expires_at=EXCLUDED.expires_at WHERE intelligence_mutation_receipts.expires_at<=now()`,
    );
  }
  async saveReceiptSources(
    tx: AppTxExecutor,
    key: ReceiptKey,
    evidenceIds: string[],
  ) {
    for (const evidenceId of [...new Set(evidenceIds)])
      await tx.execute(
        sql`INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id) VALUES (${key.workspaceId}::uuid,${key.actorId}::uuid,${key.operation},${key.key},${evidenceId}::uuid) ON CONFLICT DO NOTHING`,
      );
  }
  async scrubEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
    expectedVersion: number,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [head] = await rows<{
      id: string;
      version: number;
      redacted_at: unknown;
    }>(
      tx,
      sql`SELECT id,version,redacted_at FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid FOR UPDATE`,
    );
    if (!head || head.redacted_at) throw new IntelligenceError("not_found");
    if (Number(head.version) !== expectedVersion)
      throw new IntelligenceError("conflict", "evidence_version_conflict");
    await this.erasure.recordEvidenceErasure(tx, workspaceId, {
      evidenceId,
      expectedVersion,
    });
    await tx.execute(
      sql`SELECT revision FROM intelligence_evidence_revisions WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid ORDER BY revision FOR UPDATE`,
    );
    const associatedJobs = await rows<{
      id: string;
      accounting_protocol: string;
      state: string;
    }>(
      tx,
      sql`SELECT j.id,j.accounting_protocol,j.state FROM intelligence_research_jobs j WHERE j.workspace_id=${workspaceId}::uuid AND (
      j.input_refs @> ${JSON.stringify([{ id: evidenceId }])}::jsonb OR
      EXISTS(SELECT 1 FROM intelligence_research_job_inputs i WHERE i.workspace_id=j.workspace_id AND i.job_id=j.id AND i.source_evidence_id=${evidenceId}::uuid) OR
      EXISTS(SELECT 1 FROM intelligence_research_batches b JOIN intelligence_batch_observations bo ON bo.workspace_id=b.workspace_id AND bo.batch_id=b.id WHERE b.workspace_id=j.workspace_id AND b.job_id=j.id AND bo.evidence_id=${evidenceId}::uuid) OR
      EXISTS(SELECT 1 FROM intelligence_research_deliveries d WHERE d.workspace_id=j.workspace_id AND d.job_id=j.id AND d.evidence_id=${evidenceId}::uuid) OR
      EXISTS(SELECT 1 FROM intelligence_mutation_receipts r JOIN intelligence_receipt_sources rs ON rs.workspace_id=r.workspace_id AND rs.actor_id=r.actor_id AND rs.operation=r.operation AND rs.key=r.key WHERE r.workspace_id=j.workspace_id AND r.operation='research.create' AND r.result->>'id'=j.id::text AND rs.evidence_id=${evidenceId}::uuid)
    ) ORDER BY j.id FOR UPDATE OF j`,
    );
    for (const job of associatedJobs) {
      await tx.execute(sql`UPDATE intelligence_research_jobs j SET input_refs=CASE WHEN j.accounting_protocol='pilot_research_v1' THEN '[]'::jsonb ELSE
        (SELECT coalesce(jsonb_agg(cleaned ORDER BY ordinal) FILTER(WHERE NOT(original ? 'query' AND cleaned='{}'::jsonb)),'[]'::jsonb)
          FROM (SELECT r.value AS original,r.ordinal,CASE WHEN jsonb_typeof(r.value)='object' THEN r.value-'query' ELSE r.value END AS cleaned
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.input_refs)='array' THEN j.input_refs ELSE '[]'::jsonb END) WITH ORDINALITY r(value,ordinal)) refs) END
        WHERE j.workspace_id=${workspaceId}::uuid AND j.id=${job.id}::uuid`);
      if (
        job.accounting_protocol === "pilot_research_v1" &&
        ["queued", "running"].includes(job.state)
      )
        await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET cancel_requested_at=coalesce(cancel_requested_at,clock_timestamp()) WHERE workspace_id=${workspaceId}::uuid AND job_id=${job.id}::uuid AND final_revision_id IS NULL`,
        );
      else if (
        job.accounting_protocol === "legacy" &&
        ["queued", "running"].includes(job.state)
      )
        await tx.execute(
          sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='source_redacted',finished_at=now(),lease_until=NULL,fencing_token=NULL,billing_state=CASE WHEN billing_state='reserved' THEN 'unknown' ELSE billing_state END WHERE workspace_id=${workspaceId}::uuid AND id=${job.id}::uuid`,
        );
    }
    await tx.execute(
      sql`UPDATE intelligence_evidence_revisions SET excerpt=NULL,payload=NULL,reference_url=NULL,observed_at=NULL,${this.observations.clearEvidence}external_id=NULL,dedupe_digest=NULL WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid`,
    );
    const [redacted] = await rows<{ version: number }>(
      tx,
      sql`UPDATE intelligence_evidence SET redacted_at=now(),provider=NULL,provider_version=NULL,external_id=NULL,identity_digest=NULL,version=version+1 WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid AND version=${expectedVersion} AND redacted_at IS NULL RETURNING version`,
    );
    if (!redacted)
      throw new IntelligenceError("conflict", "evidence_version_conflict");
    await this.invalidateEvidenceOpportunities(
      tx,
      workspaceId,
      evidenceId,
      true,
    );
    await tx.execute(
      sql`UPDATE intelligence_insights SET title='Redacted',body='',${this.observations.clearInsight}status='redacted',provider_metadata=NULL,version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid)`,
    );
    // A later edit can replace all citations. The original create and the
    // accept/archive commands then have no source edge to the erased record.
    // Scrub the full receipt history of each actually redacted insight too.
    await tx.execute(sql`UPDATE intelligence_mutation_receipts r
      SET input_digest=NULL,state='scrubbed',result=NULL
      WHERE r.workspace_id=${workspaceId}::uuid AND (
        EXISTS(SELECT 1 FROM intelligence_receipt_sources s
          WHERE s.workspace_id=r.workspace_id AND s.actor_id=r.actor_id
            AND s.operation=r.operation AND s.key=r.key AND s.evidence_id=${evidenceId}::uuid)
        OR (r.operation IN ('insight.create','insight.edit','insight.accept','insight.archive')
          AND EXISTS(SELECT 1 FROM intelligence_insight_sources s
            WHERE s.workspace_id=r.workspace_id AND s.evidence_id=${evidenceId}::uuid
              AND s.insight_id::text=r.result->>'id')))`);
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination) VALUES (${workspaceId}::uuid,${state.generation},'research_use_v1','redacted',${evidenceId}::uuid,'planning')`,
    );
    return { version: Number(redacted.version) };
  }

  async raw(tx: AppTxExecutor, query: SQL) {
    return rows<Record<string, unknown>>(tx, query);
  }
}

async function associateResearchReceiptSources(
  tx: AppTxExecutor,
  workspaceId: string,
  jobId: string,
  evidenceIds: string[],
) {
  for (const evidenceId of evidenceIds)
    await tx.execute(
      sql`INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id) SELECT r.workspace_id,r.actor_id,r.operation,r.key,${evidenceId}::uuid FROM intelligence_mutation_receipts r WHERE r.workspace_id=${workspaceId}::uuid AND r.operation='research.create' AND r.state='committed' AND r.result->>'id'=${jobId} ON CONFLICT DO NOTHING`,
    );
}

function timestampIso(value: Date | string | null) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export const intelligenceSql = { sql };
