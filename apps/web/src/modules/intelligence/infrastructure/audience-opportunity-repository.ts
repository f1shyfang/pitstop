import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import type {
  OpportunityReference,
  OpportunityRepository,
} from "../application/audience-opportunities";
import { IntelligenceError } from "../domain/errors";
import {
  evidenceContentDue,
  insightContentDue,
} from "./content-retention-visibility";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

async function rows<T>(tx: AppTxExecutor, query: SQL): Promise<T[]> {
  const result = await tx.execute<T>(query);
  return Array.isArray(result) ? result : (result.rows ?? []);
}
type Row = {
  id: string;
  version: number;
  status: OpportunityReference["status"];
  audience_id: string;
  audience_version: number;
  insight_id: string;
  insight_version: number;
};
function dto(row: Row): OpportunityReference {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    audienceId: row.audience_id,
    audienceVersion: row.audience_version,
    insightId: row.insight_id,
    insightVersion: row.insight_version,
  };
}
export function createOpportunityRepository(
  base: IntelligenceRepository,
): OpportunityRepository {
  return {
    lockWorkspace: (workspaceId, tx) => base.lockWorkspace(workspaceId, tx),
    async requireDestinationDrained(tx, workspaceId) {
      const pending = await rows(
        tx,
        sql`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${workspaceId}::uuid AND destination='planning' AND acknowledged_at IS NULL LIMIT 1`,
      );
      if (pending.length)
        throw new IntelligenceError(
          "unavailable",
          "planning_invalidation_pending",
        );
    },
    async resolveProducers(tx, workspaceId, input) {
      const refs = await rows<{ evidence_id: string; revision: number }>(
        tx,
        sql`SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=${workspaceId}::uuid AND insight_id=${input.insightId}::uuid ORDER BY evidence_id,revision`,
      );
      if (!refs.length || refs.length > 100)
        throw new IntelligenceError("conflict", "insight_sources_not_current");
      for (const ref of refs) {
        const [source] = await rows<{
          current_revision: number;
          expired: boolean;
          redacted_at: Date | null;
          excerpt: string | null;
          kind: string;
          origin: string;
          revision_origin: string;
          source_class: string | null;
          provider: string | null;
          provider_version: string | null;
          head_provider: string | null;
          head_provider_version: string | null;
        }>(
          tx,
          sql`SELECT e.current_revision,e.redacted_at,${evidenceContentDue(sql`e.workspace_id`, sql`e.id`)} AS expired,e.kind,e.origin,e.provider AS head_provider,e.provider_version AS head_provider_version,r.excerpt,r.origin AS revision_origin,r.source_class,r.provider,r.provider_version FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=${ref.revision} WHERE e.workspace_id=${workspaceId}::uuid AND e.id=${ref.evidence_id}::uuid FOR SHARE OF e,r`,
        );
        if (
          !source ||
          source.redacted_at ||
          source.expired ||
          source.current_revision !== ref.revision ||
          !source.excerpt?.trim()
        )
          throw new IntelligenceError(
            "conflict",
            "insight_sources_not_current",
          );
        const manual =
          source.origin === "manual" &&
          source.head_provider === null &&
          source.head_provider_version === null &&
          source.revision_origin === "manual" &&
          source.provider === null &&
          source.provider_version === null &&
          ((source.kind === "manual_customer" &&
            ["manual_review", "manual_observation"].includes(
              source.source_class ?? "",
            )) ||
            (source.kind === "trend_source" &&
              source.source_class === "manual_observation"));
        const provider =
          source.origin === "provider" &&
          source.revision_origin === "provider" &&
          source.head_provider === source.provider &&
          source.head_provider_version === source.provider_version &&
          Boolean(source.provider_version?.trim()) &&
          ((["manual_customer", "trend_source"].includes(source.kind) &&
            source.source_class === "discovered_source" &&
            source.provider === "tavily") ||
            (source.kind === "competitor_ad" &&
              source.source_class === "competitor_ad" &&
              source.provider === "meta_ad_library"));
        if (!manual && !provider)
          throw new IntelligenceError(
            "conflict",
            "evidence_source_class_unknown",
          );
      }
      const [insight] = await rows<{
        version: number;
        status: string;
        kind: string;
        expired: boolean;
      }>(
        tx,
        sql`SELECT version,status,kind,${insightContentDue(sql`i.workspace_id`, sql`i.id`, sql`i.created_at`)} AS expired FROM intelligence_insights i WHERE workspace_id=${workspaceId}::uuid AND id=${input.insightId}::uuid FOR SHARE`,
      );
      if (!insight) throw new IntelligenceError("not_found");
      if (
        insight.version !== input.expectedInsightVersion ||
        insight.status !== "accepted" ||
        insight.expired ||
        insight.kind !== "customer"
      )
        throw new IntelligenceError("conflict", "insight_not_current_customer");
      const [audience] = await rows<{
        version: number;
        archived_at: Date | null;
      }>(
        tx,
        sql`SELECT version,archived_at FROM intelligence_audiences WHERE workspace_id=${workspaceId}::uuid AND id=${input.audienceId}::uuid FOR SHARE`,
      );
      if (!audience) throw new IntelligenceError("not_found");
      if (
        audience.archived_at ||
        audience.version !== input.expectedAudienceVersion
      )
        throw new IntelligenceError("conflict", "audience_not_current");
      const [state] = await rows<{ generation: number }>(
        tx,
        sql`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${workspaceId}::uuid`,
      );
      return {
        audienceId: input.audienceId,
        audienceVersion: audience.version,
        insightId: input.insightId,
        insightVersion: insight.version,
        generation: state.generation,
        sources: refs.map((ref) => ({
          evidenceId: ref.evidence_id,
          revision: ref.revision,
        })),
      };
    },
    async read(tx, workspaceId, id, lock = false) {
      const [row] = await rows<Row>(
        tx,
        sql`SELECT id,version,status,audience_id,audience_version,insight_id,insight_version FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid ${lock ? sql`FOR SHARE` : sql``}`,
      );
      if (!row) throw new IntelligenceError("not_found");
      return dto(row);
    },
    async list(tx, workspaceId) {
      const found = await rows<Row>(
        tx,
        sql`SELECT id,version,status,audience_id,audience_version,insight_id,insight_version FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid ORDER BY created_at DESC,id LIMIT 100`,
      );
      return found.map(dto);
    },
    async write(tx, workspaceId, actorId, input, previous) {
      let saved: Row | undefined;
      if (previous) {
        const conflicting = await rows(
          tx,
          sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND audience_id=${input.audienceId}::uuid AND insight_id=${input.insightId}::uuid AND status='active' AND id<>${previous.id}::uuid ORDER BY id FOR UPDATE`,
        );
        if (conflicting.length)
          throw new IntelligenceError("conflict", "active_opportunity_exists");
        const [old] = await rows<Row>(
          tx,
          sql`SELECT id,version,status,audience_id,audience_version,insight_id,insight_version FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND id=${previous.id}::uuid FOR UPDATE`,
        );
        if (!old) throw new IntelligenceError("not_found");
        if (
          old.version !== previous.version ||
          old.status === "archived" ||
          old.audience_id !== input.audienceId ||
          old.insight_id !== input.insightId
        )
          throw new IntelligenceError(
            "conflict",
            "opportunity_version_conflict",
          );
        [saved] = await rows<Row>(
          tx,
          sql`UPDATE intelligence_audience_opportunities SET audience_version=${input.expectedAudienceVersion},insight_version=${input.expectedInsightVersion},status='active',version=version+1,updated_by=${actorId}::uuid,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${previous.id}::uuid RETURNING *`,
        );
        await emitOpportunityInvalidation(tx, workspaceId, previous.id);
      } else {
        const existing = await rows(
          tx,
          sql`SELECT id FROM intelligence_audience_opportunities WHERE workspace_id=${workspaceId}::uuid AND audience_id=${input.audienceId}::uuid AND insight_id=${input.insightId}::uuid AND status='active' FOR UPDATE`,
        );
        if (existing.length)
          throw new IntelligenceError("conflict", "active_opportunity_exists");
        [saved] = await rows<Row>(
          tx,
          sql`INSERT INTO intelligence_audience_opportunities(workspace_id,id,audience_id,audience_version,insight_id,insight_version,status,created_by,updated_by) VALUES (${workspaceId}::uuid,${randomUUID()}::uuid,${input.audienceId}::uuid,${input.expectedAudienceVersion},${input.insightId}::uuid,${input.expectedInsightVersion},'active',${actorId}::uuid,${actorId}::uuid) RETURNING *`,
        );
      }
      if (!saved)
        throw new IntelligenceError("conflict", "opportunity_version_conflict");
      return dto(saved);
    },
    async archive(tx, workspaceId, actorId, id, version) {
      const [saved] = await rows<Row>(
        tx,
        sql`UPDATE intelligence_audience_opportunities SET status='archived',version=version+1,updated_by=${actorId}::uuid,updated_at=now() WHERE workspace_id=${workspaceId}::uuid AND id=${id}::uuid AND version=${version} AND status<>'archived' RETURNING *`,
      );
      if (!saved)
        throw new IntelligenceError("conflict", "opportunity_version_conflict");
      await emitOpportunityInvalidation(tx, workspaceId, id);
      return dto(saved);
    },
  };
}
async function emitOpportunityInvalidation(
  tx: AppTxExecutor,
  workspaceId: string,
  id: string,
) {
  const [state] = await rows<{ generation: number }>(
    tx,
    sql`UPDATE intelligence_workspace_state SET generation=generation+1,updated_at=now() WHERE workspace_id=${workspaceId}::uuid RETURNING generation`,
  );
  await tx.execute(
    sql`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,opportunity_id,destination) VALUES (${workspaceId}::uuid,${state.generation},'research_use_v1','invalidated',${id}::uuid,'planning')`,
  );
}
