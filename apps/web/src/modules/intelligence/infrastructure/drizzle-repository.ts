import { type SQL, sql } from "drizzle-orm";
import type {
  CompetitorDto,
  CompetitorInput,
  IntelligenceTransaction,
} from "../application/commands";
import type {
  Receipt,
  ReceiptKey,
  ReceiptStore,
} from "../application/idempotency";
import { IntelligenceError, normalizeWebsite } from "../domain/errors";

/** Structural subset implemented by Identity's AppTx (Postgres.js/Drizzle). */
export type AppTxExecutor = {
  execute<T = unknown>(query: SQL): Promise<{ rows?: T[] } | T[]>;
};
async function rows<T>(tx: AppTxExecutor, query: SQL): Promise<T[]> {
  const result = await tx.execute<T>(query);
  return Array.isArray(result) ? result : (result.rows ?? []);
}

export class IntelligenceRepository
  implements IntelligenceTransaction, ReceiptStore<AppTxExecutor>
{
  constructor(
    private readonly sharedTransaction: <T>(
      workspaceId: string,
      run: (tx: AppTxExecutor) => Promise<T>,
    ) => Promise<T>,
  ) {}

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
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,archived_at FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL ORDER BY created_at,id`,
    );
    return found.map((r) => ({
      id: r.id,
      name: r.name,
      website: r.normalized_website,
      description: r.description,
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
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version,archived_at FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid`,
    );
    if (!r || r.archived_at) throw new IntelligenceError("not_found");
    return {
      id: r.id,
      name: r.name,
      website: r.normalized_website,
      description: r.description,
      version: r.version,
      archivedAt: null,
    };
  }

  async insertCompetitor(
    workspaceId: string,
    row: CompetitorDto,
    tx?: AppTxExecutor,
  ): Promise<void> {
    if (!tx) throw new Error("transaction_required");
    await tx.execute(
      sql`INSERT INTO intelligence_competitors(workspace_id,id,name,normalized_website,description,version) VALUES (${workspaceId}::uuid,${row.id}::uuid,${row.name},${row.website},${row.description},${row.version})`,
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
  ): Promise<CompetitorDto> {
    await this.lockWorkspace(workspaceId, tx);
    const [current] = await rows<{
      id: string;
      name: string;
      normalized_website: string | null;
      description: string;
      version: number;
    }>(
      tx,
      sql`SELECT id,name,normalized_website,description,version FROM intelligence_competitors WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND archived_at IS NULL FOR UPDATE`,
    );
    if (!current) throw new IntelligenceError("not_found");
    if (current.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    const name = patch.name?.normalize("NFKC").trim() ?? current.name;
    const website =
      patch.website === undefined ? current.normalized_website : patch.website;
    const description = patch.description?.trim() ?? current.description;
    if (!name || name.length > 160 || description.length > 4000)
      throw new IntelligenceError("validation", "invalid_competitor");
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
    }>(
      tx,
      sql`UPDATE intelligence_competitors SET name=${name},normalized_website=${website},description=${description},version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND version=${expectedVersion} RETURNING id,name,normalized_website,description,version`,
    );
    if (!saved) throw new IntelligenceError("conflict", "version_conflict");
    return {
      id: saved.id,
      name: saved.name,
      website: saved.normalized_website,
      description: saved.description,
      version: saved.version,
      archivedAt: null,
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
    await tx.execute(
      sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='inputs_changed',finished_at=now() WHERE workspace_id=${workspaceId}::uuid AND state IN ('queued','running') AND input_refs @> ${JSON.stringify([{ id }])}::jsonb`,
    );
    return { id: saved.id, version: saved.version, archived: true };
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

  /** Atomic ordered replacement, including case-insensitive rename swaps and archives. */
  async replaceAudiences(
    tx: AppTxExecutor,
    workspaceId: string,
    expectedSetVersion: number,
    rowsInput: Array<{
      id?: string;
      clientRowKey?: string;
      name: string;
      description?: string;
    }>,
  ) {
    await this.lockWorkspace(workspaceId, tx);
    if (rowsInput.length > 50)
      throw new IntelligenceError("validation", "audience_limit_exceeded");
    const canonical = rowsInput.map((row) => ({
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
      sql`SELECT id,name,normalized_name,description,position,version FROM intelligence_audiences WHERE workspace_id=${workspaceId}::uuid AND archived_at IS NULL ORDER BY position,id FOR UPDATE`,
    );
    const byId = new Map(current.map((r) => [r.id, r]));
    if (canonical.some((r) => r.id && !byId.has(r.id)))
      throw new IntelligenceError("not_found", "audience_not_found");
    // Temporarily archive all active names under this fence so swaps remain unique-safe.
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
    return { setVersion: updated.audience_set_version, items: result };
  }

  async listEvidence(tx: AppTxExecutor, workspaceId: string) {
    return rows<Record<string, unknown>>(
      tx,
      sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.created_at,r.excerpt,r.reference_url,r.captured_at,r.observed_at,r.provider,r.provider_version,r.external_id FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${workspaceId}::uuid AND e.redacted_at IS NULL ORDER BY r.captured_at DESC,e.id LIMIT 100`,
    );
  }

  async getEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    evidenceId: string,
  ) {
    const [row] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT e.id,e.kind,e.origin,e.current_revision,e.version,e.created_at,r.excerpt,r.reference_url,r.captured_at,r.observed_at,r.provider,r.provider_version,r.external_id FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${workspaceId}::uuid AND e.id=${evidenceId}::uuid AND e.redacted_at IS NULL`,
    );
    if (!row) throw new IntelligenceError("not_found");
    return { ...row, verified: row.origin === "provider" };
  }

  async createManualEvidence(
    tx: AppTxExecutor,
    workspaceId: string,
    input: {
      excerpt: string;
      referenceUrl?: string | null;
      observedAt?: string | null;
    },
  ) {
    await this.lockWorkspace(workspaceId, tx);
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
    const [evidence] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO intelligence_evidence(workspace_id,kind,origin) VALUES (${workspaceId}::uuid,'manual_customer','manual') RETURNING id`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,observed_at,origin) VALUES (${workspaceId}::uuid,${evidence.id}::uuid,1,${excerpt},${referenceUrl},${observedAt?.toISOString() ?? null},'manual')`,
    );
    return {
      id: evidence.id,
      kind: "manual_customer",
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
    input: {
      excerpt: string;
      referenceUrl?: string | null;
      observedAt?: string | null;
    },
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [head] = await rows<{
      id: string;
      origin: string;
      current_revision: number;
      version: number;
      redacted_at: Date | null;
    }>(
      tx,
      sql`SELECT id,origin,current_revision,version,redacted_at FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid FOR UPDATE`,
    );
    if (!head || head.redacted_at) throw new IntelligenceError("not_found");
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
    const nextRevision = head.current_revision + 1;
    const nextVersion = head.version + 1;
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,observed_at,origin) VALUES (${workspaceId}::uuid,${evidenceId}::uuid,${nextRevision},${excerpt},${referenceUrl},${observedAt?.toISOString() ?? null},'manual')`,
    );
    await tx.execute(
      sql`UPDATE intelligence_evidence SET current_revision=${nextRevision},version=${nextVersion} WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid`,
    );
    await tx.execute(
      sql`UPDATE intelligence_insights SET status='stale',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND status='accepted' AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid AND revision<>${nextRevision})`,
    );
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_type,evidence_id,destination) VALUES (${workspaceId}::uuid,${state.generation},'corrected',${evidenceId}::uuid,'planning')`,
    );
    return {
      id: evidenceId,
      revision: nextRevision,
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
    input: {
      kind: "customer" | "trend";
      title: string;
      body: string;
      sources: Array<{ evidenceId: string; revision: number }>;
    },
  ): Promise<Record<string, unknown>> {
    await this.lockWorkspace(workspaceId, tx);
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
    if (new Set(refs.map((r) => r.evidenceId)).size !== refs.length)
      throw new IntelligenceError("validation", "duplicate_insight_source");
    for (const ref of refs) {
      const [current] = await rows<{
        current_revision: number;
        redacted_at: Date | null;
      }>(
        tx,
        sql`SELECT current_revision,redacted_at FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${ref.evidenceId}::uuid FOR SHARE`,
      );
      if (
        !current ||
        current.redacted_at ||
        current.current_revision !== ref.revision
      )
        throw new IntelligenceError("conflict", "source_revision_changed");
    }
    const [insight] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO intelligence_insights(workspace_id,kind,title,body,derivation,status) VALUES (${workspaceId}::uuid,${input.kind},${title},${body},'manual','draft') RETURNING id`,
    );
    for (const ref of refs)
      await tx.execute(
        sql`INSERT INTO intelligence_insight_sources(workspace_id,insight_id,evidence_id,revision) VALUES (${workspaceId}::uuid,${insight.id}::uuid,${ref.evidenceId}::uuid,${ref.revision})`,
      );
    return {
      id: insight.id,
      kind: input.kind,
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
    const [row] = await rows<{ version: number; status: string }>(
      tx,
      sql`SELECT version,status FROM intelligence_insights WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid FOR UPDATE`,
    );
    if (!row) throw new IntelligenceError("not_found");
    if (row.version !== expectedVersion)
      throw new IntelligenceError("conflict", "version_conflict");
    if (!["draft", "stale"].includes(row.status))
      throw new IntelligenceError("conflict", "insight_not_acceptable");
    const [invalid] = await rows<{ evidence_id: string }>(
      tx,
      sql`SELECT s.evidence_id FROM intelligence_insight_sources s JOIN intelligence_evidence e ON e.workspace_id=s.workspace_id AND e.id=s.evidence_id WHERE s.workspace_id=${workspaceId}::uuid AND s.insight_id=${insightId}::uuid AND (e.redacted_at IS NOT NULL OR e.current_revision<>s.revision) LIMIT 1`,
    );
    const [count] = await rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid`,
    );
    if (invalid || count.n < 1)
      throw new IntelligenceError("conflict", "insight_sources_not_current");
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
    input: {
      title: string;
      body: string;
      sources: Array<{ evidenceId: string; revision: number }>;
    },
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [row] = await rows<{
      version: number;
      derivation: string;
      status: string;
    }>(
      tx,
      sql`SELECT version,derivation,status FROM intelligence_insights WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid FOR UPDATE`,
    );
    if (!row) throw new IntelligenceError("not_found");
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
    for (const ref of input.sources) {
      const [current] = await rows<{
        current_revision: number;
        redacted_at: Date | null;
      }>(
        tx,
        sql`SELECT current_revision,redacted_at FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${ref.evidenceId}::uuid FOR SHARE`,
      );
      if (
        !current ||
        current.redacted_at ||
        current.current_revision !== ref.revision
      )
        throw new IntelligenceError("conflict", "source_revision_changed");
    }
    const nextVersion = expectedVersion + 1;
    await tx.execute(
      sql`UPDATE intelligence_insights SET title=${title},body=${body},status='draft',version=${nextVersion},updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid`,
    );
    await tx.execute(
      sql`DELETE FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid`,
    );
    for (const ref of input.sources)
      await tx.execute(
        sql`INSERT INTO intelligence_insight_sources(workspace_id,insight_id,evidence_id,revision) VALUES (${workspaceId}::uuid,${insightId}::uuid,${ref.evidenceId}::uuid,${ref.revision})`,
      );
    return {
      id: insightId,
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
    const [row] = await rows<{ version: number }>(
      tx,
      sql`UPDATE intelligence_insights SET status='archived',version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid AND version=${expectedVersion} AND status<>'redacted' RETURNING version`,
    );
    if (!row) throw new IntelligenceError("conflict", "version_conflict");
    return { id: insightId, version: row.version, archived: true };
  }

  async listInsights(tx: AppTxExecutor, workspaceId: string) {
    return rows<Record<string, unknown>>(
      tx,
      sql`SELECT id,kind,title,body,derivation,status,version,created_at,updated_at FROM intelligence_insights WHERE workspace_id=${workspaceId}::uuid AND status NOT IN ('redacted','archived') ORDER BY created_at DESC,id LIMIT 100`,
    );
  }

  async getInsight(tx: AppTxExecutor, workspaceId: string, insightId: string) {
    const [insight] = await rows<Record<string, unknown>>(
      tx,
      sql`SELECT id,kind,title,body,derivation,status,version,created_at,updated_at FROM intelligence_insights WHERE workspace_id=${workspaceId}::uuid AND id=${insightId}::uuid AND status<>'redacted'`,
    );
    if (!insight) throw new IntelligenceError("not_found");
    const sources = await rows<{ evidence_id: string; revision: number }>(
      tx,
      sql`SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${insightId}::uuid ORDER BY evidence_id`,
    );
    return { ...insight, sources };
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
      sql`INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at) VALUES (${receipt.workspaceId}::uuid,${receipt.actorId}::uuid,${receipt.operation},${receipt.key},${receipt.digest},${receipt.state},${receipt.result ? JSON.stringify(receipt.result) : null}::jsonb,${receipt.expiresAt.toISOString()})`,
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
  ) {
    await this.lockWorkspace(workspaceId, tx);
    const [head] = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid FOR UPDATE`,
    );
    if (!head) throw new IntelligenceError("not_found");
    await tx.execute(
      sql`UPDATE intelligence_evidence_revisions SET excerpt=NULL,payload=NULL,reference_url=NULL,external_id=NULL,dedupe_digest=NULL WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid`,
    );
    await tx.execute(
      sql`UPDATE intelligence_evidence SET redacted_at=COALESCE(redacted_at,now()),provider=NULL,provider_version=NULL,external_id=NULL,identity_digest=NULL,version=version+1 WHERE workspace_id=${workspaceId}::uuid AND id=${evidenceId}::uuid`,
    );
    await tx.execute(
      sql`UPDATE intelligence_insights SET title='Redacted',body='',status='redacted',provider_metadata=NULL,version=version+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id IN (SELECT insight_id FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${evidenceId}::uuid)`,
    );
    await tx.execute(
      sql`UPDATE intelligence_mutation_receipts r SET input_digest=NULL,state='scrubbed',result=NULL FROM intelligence_receipt_sources s WHERE s.workspace_id=r.workspace_id AND s.actor_id=r.actor_id AND s.operation=r.operation AND s.key=r.key AND s.evidence_id=${evidenceId}::uuid AND r.workspace_id=${workspaceId}::uuid`,
    );
    const [state] = await rows<{ generation: number }>(
      tx,
      sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_type,evidence_id,destination) VALUES (${workspaceId}::uuid,${state.generation},'redacted',${evidenceId}::uuid,'planning')`,
    );
    await tx.execute(
      sql`UPDATE intelligence_research_jobs SET state='cancelled',safe_reason='source_redacted',finished_at=now() WHERE workspace_id=${workspaceId}::uuid AND state IN ('queued','running') AND input_refs @> ${JSON.stringify([{ id: evidenceId }])}::jsonb`,
    );
  }

  async raw(tx: AppTxExecutor, query: SQL) {
    return rows<Record<string, unknown>>(tx, query);
  }
}

export const intelligenceSql = { sql };
