import { randomUUID } from "node:crypto";
import { DatasetError, permits, type Role } from "@repo/datasets";
import {
  analysisPayloadSchema,
  librarySearchSchema,
  validateAnalysisSpans,
} from "@repo/datasets/analysis";
import { z } from "zod";
import type { Database, Row } from "./db";
import { eligibleSql } from "./db";
import { generationEligibleSql } from "./generation";
import { bump, type DatasetService, digest } from "./service";

export async function getPostAnalysis(
  service: DatasetService,
  user: string,
  postId: string,
) {
  const [post] = await service.db.query(
    "SELECT workspace_id FROM dataset_posts WHERE id=$1 AND deleted_at IS NULL",
    [postId],
  );
  if (!post) throw new DatasetError("NOT_FOUND", 404, "Post not found.");
  return service.scope(
    user,
    String(post.workspace_id),
    "consumer",
    async (db) => {
      const historyRows = await db.query(
        `WITH eligible AS (${eligibleSql}) SELECT a.* FROM eligible e JOIN dataset_post_analyses a ON a.workspace_id=e.workspace_id AND a.post_id=e.id AND a.revision_id=e.revision_id WHERE e.workspace_id=$1 AND e.id=$2 ORDER BY a.version DESC`,
        [post.workspace_id, postId],
      );
      return {
        schemaVersion: 1,
        analysis: historyRows[0] ? normalizeAnalysis(historyRows[0]) : null,
        history: historyRows.map((row) => ({
          id: row.id,
          version: row.version,
          origin: row.origin,
          actorId: row.actor_id,
          createdAt: row.created_at,
          model: row.model,
          promptVersion: row.prompt_version,
        })),
      };
    },
  );
}

function normalizeAnalysis(row: Record<string, unknown>) {
  return {
    id: row.id,
    postId: row.post_id,
    revisionId: row.revision_id,
    version: row.version,
    payload: row.payload,
    origin: row.origin,
    actorId: row.actor_id,
    model: row.model,
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
  };
}

export function analysisEmbeddingText(
  body: string | null | undefined,
  patterns: unknown,
  payload: unknown,
) {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
        .join(",")}`;
    return JSON.stringify(value) ?? "null";
  };
  return `${body ?? ""}\n${stable(patterns)}\n${stable(payload)}`;
}

async function enqueueAnalysisIndex(
  db: Database,
  service: DatasetService,
  input: {
    workspaceId: string;
    analysisId: string;
    requesterId: string;
    body: string | null;
    patterns: unknown;
    payload: unknown;
  },
) {
  if (!service.embeddingModel) return;
  const contentHash = digest(
    analysisEmbeddingText(input.body, input.patterns, input.payload),
  );
  const limit = Number(process.env.DATASET_ANALYSIS_CALL_LIMIT ?? 0);
  if (Number.isInteger(limit) && limit >= 0)
    await db.query(
      "INSERT INTO dataset_analysis_allowance(workspace_id,used,limit_calls) VALUES($1,0,$2) ON CONFLICT(workspace_id) DO UPDATE SET limit_calls=EXCLUDED.limit_calls",
      [input.workspaceId, limit],
    );
  const [job] = await db.query(
    "INSERT INTO dataset_analysis_index_jobs(workspace_id,analysis_id,model,content_hash,requester_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,analysis_id,model,content_hash) DO UPDATE SET status='pending',requester_id=EXCLUDED.requester_id,error=NULL,updated_at=clock_timestamp() WHERE dataset_analysis_index_jobs.status='failed' AND dataset_analysis_index_jobs.error->>'code' IN ('AI_NOT_CONFIGURED','ANALYSIS_ALLOWANCE_EXHAUSTED') RETURNING id,status",
    [
      input.workspaceId,
      input.analysisId,
      service.embeddingModel,
      contentHash,
      input.requesterId,
    ],
  );
  return job;
}

export async function correctPostAnalysis(
  service: DatasetService,
  user: string,
  postId: string,
  input: unknown,
) {
  const d = z
    .strictObject({
      expectedVersion: z.number().int().nonnegative(),
      expectedRevision: z.uuid(),
      payload: analysisPayloadSchema,
    })
    .parse(input);
  const payload = d.payload;
  const [post] = await service.db.query(
    "SELECT workspace_id FROM dataset_posts WHERE id=$1 AND deleted_at IS NULL",
    [postId],
  );
  if (!post) throw new DatasetError("NOT_FOUND", 404, "Post not found.");
  return service.scope(
    user,
    String(post.workspace_id),
    "curator",
    async (db) => {
      const [current] = await db.query(
        `WITH eligible AS (${eligibleSql}) SELECT e.revision_id,e.observed,e.patterns FROM eligible e WHERE e.workspace_id=$1 AND e.id=$2`,
        [post.workspace_id, postId],
      );
      if (!current)
        throw new DatasetError(
          "NOT_FOUND",
          404,
          "Eligible current post not found.",
        );
      if (current.revision_id !== d.expectedRevision)
        throw new DatasetError(
          "REVISION_CONFLICT",
          409,
          "The source revision changed. Reload before correcting its analysis.",
        );
      const [member] = await db.query(
        "SELECT role FROM dataset_memberships WHERE workspace_id=$1 AND user_id=$2 AND enabled",
        [post.workspace_id, user],
      );
      if (!member || !permits(member.role as Role, "curator"))
        throw new DatasetError("FORBIDDEN", 403, "Curator role required.");
      const [cur] = await db.query(
        "SELECT version FROM dataset_post_analyses WHERE workspace_id=$1 AND post_id=$2 AND revision_id=$3 ORDER BY version DESC LIMIT 1 FOR UPDATE",
        [post.workspace_id, postId, current.revision_id],
      );
      const version = Number(cur?.version ?? 0);
      if (version !== d.expectedVersion)
        throw new DatasetError(
          "REVISION_CONFLICT",
          409,
          "Analysis changed; reload before correcting.",
        );
      const body = (current.observed as { body?: string | null }).body ?? "";
      if (!validateAnalysisSpans(payload, body))
        throw new DatasetError(
          "INVALID_SPAN",
          422,
          "Evidence spans must match exact source text using Unicode code point offsets.",
        );
      const [row] = await db.query(
        "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,actor_id) VALUES($1,$2,$3,$4,$5::jsonb,'human',$6) RETURNING *",
        [
          post.workspace_id,
          postId,
          current.revision_id,
          version + 1,
          JSON.stringify(payload),
          user,
        ],
      );
      await enqueueAnalysisIndex(db, service, {
        workspaceId: String(post.workspace_id),
        analysisId: String(row.id),
        requesterId: user,
        body,
        patterns: current.patterns,
        payload,
      });
      await bump(db, String(post.workspace_id));
      return { schemaVersion: 1, analysis: normalizeAnalysis(row) };
    },
  );
}

export async function queueAnalysis(
  service: DatasetService,
  user: string,
  input: { workspaceId: string; postIds?: string[] },
) {
  return service.scope(user, input.workspaceId, "curator", async (db) => {
    const limit = Number(process.env.DATASET_ANALYSIS_CALL_LIMIT ?? 0);
    if (Number.isInteger(limit) && limit >= 0)
      await db.query(
        "INSERT INTO dataset_analysis_allowance(workspace_id,used,limit_calls) VALUES($1,0,$2) ON CONFLICT(workspace_id) DO UPDATE SET limit_calls=EXCLUDED.limit_calls",
        [input.workspaceId, limit],
      );
    const candidates = await db.query(
      `WITH eligible AS (${generationEligibleSql}) SELECT e.id,e.revision_id FROM eligible e WHERE e.workspace_id=$1 AND ($2::uuid[] IS NULL OR e.id=ANY($2::uuid[])) AND NOT EXISTS(SELECT 1 FROM dataset_post_analyses a WHERE a.workspace_id=e.workspace_id AND a.post_id=e.id AND a.revision_id=e.revision_id) ORDER BY e.id`,
      [input.workspaceId, input.postIds?.length ? input.postIds : null],
    );
    const jobs = [];
    for (const row of candidates) {
      const [j] = await db.query(
        "INSERT INTO dataset_analysis_jobs(workspace_id,post_id,revision_id,requester_id) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,post_id,revision_id) DO UPDATE SET requester_id=EXCLUDED.requester_id,status='pending',error=NULL,updated_at=now() WHERE dataset_analysis_jobs.status='failed' AND dataset_analysis_jobs.error->>'code' IN ('AI_NOT_CONFIGURED','ANALYSIS_ALLOWANCE_EXHAUSTED') RETURNING id,status",
        [input.workspaceId, row.id, row.revision_id, user],
      );
      if (j) jobs.push(j);
    }
    const existing = await db.query(
      `WITH eligible AS (${generationEligibleSql}) SELECT e.observed,e.patterns,a.id,a.payload FROM eligible e JOIN LATERAL(SELECT pa.* FROM dataset_post_analyses pa WHERE pa.workspace_id=e.workspace_id AND pa.post_id=e.id AND pa.revision_id=e.revision_id ORDER BY pa.version DESC LIMIT 1) a ON true WHERE e.workspace_id=$1 AND ($2::uuid[] IS NULL OR e.id=ANY($2::uuid[]))`,
      [input.workspaceId, input.postIds?.length ? input.postIds : null],
    );
    for (const row of existing) {
      const job = await enqueueAnalysisIndex(db, service, {
        workspaceId: input.workspaceId,
        analysisId: String(row.id),
        requesterId: user,
        body: (row.observed as { body: string | null }).body,
        patterns: row.patterns,
        payload: row.payload,
      });
      if (job) jobs.push({ ...job, kind: "index" });
    }
    return { schemaVersion: 1, queued: jobs.length, items: jobs };
  });
}

export async function listAnalysisJobs(
  service: DatasetService,
  user: string,
  workspaceId: string,
) {
  return service.scope(user, workspaceId, "curator", (db) =>
    db
      .query(
        "SELECT id,post_id,revision_id,status,attempt,error,created_at,updated_at FROM dataset_analysis_jobs WHERE workspace_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200",
        [workspaceId],
      )
      .then((items) => ({ schemaVersion: 1, items })),
  );
}

/** Content-free operational signal for retrieval failures and latency. */
export async function librarySearch(
  ...args: Parameters<typeof executeLibrarySearch>
) {
  const started = Date.now();
  try {
    const result = await executeLibrarySearch(...args);
    console.info(
      JSON.stringify({
        event: "post_library_retrieval",
        mode: args[2].mode ?? "keyword",
        status: "succeeded",
        workspaceId: args[2].workspaceId,
        latencyMs: Date.now() - started,
        total: result.total,
      }),
    );
    return result;
  } catch (error) {
    console.info(
      JSON.stringify({
        event: "post_library_retrieval",
        mode: args[2].mode ?? "keyword",
        status: "failed",
        workspaceId: args[2].workspaceId,
        latencyMs: Date.now() - started,
        code: error instanceof DatasetError ? error.code : "INTERNAL",
      }),
    );
    throw error;
  }
}

async function executeLibrarySearch(
  service: DatasetService,
  user: string,
  input: {
    workspaceId: string;
    query?: string;
    mode?: "keyword" | "semantic" | "hybrid";
    funnel?: string;
    contentTypes?: string;
    topic?: string;
    audience?: string;
    hook?: string;
    format?: string;
    tone?: string;
    narrative?: string;
    emotion?: string;
    cta?: string;
    persuasion?: string;
    page?: number;
    pageSize?: number;
  },
  signal?: AbortSignal,
) {
  const q = librarySearchSchema.parse(input);
  const page = q.page,
    pageSize = q.pageSize,
    query = q.query.trim(),
    mode = q.mode;
  let searchVector: number[] | undefined;
  let searchEpoch = 0;
  if (query && mode !== "keyword") {
    searchEpoch = await service.scope(
      user,
      q.workspaceId,
      "consumer",
      async (db) => {
        await service.reserveCall(db, q.workspaceId);
        const [workspace] = await db.query(
          "SELECT epoch FROM dataset_workspaces WHERE id=$1",
          [q.workspaceId],
        );
        return Number(workspace.epoch);
      },
    );
    if (!service.ai.embed)
      throw new DatasetError(
        "AI_NOT_CONFIGURED",
        503,
        "Semantic search is not configured.",
      );
    const embedded = await service
      .intelligence(q.workspaceId)
      .embed(query, signal);
    if (
      embedded.model !== service.embeddingModel ||
      !embedded.vector.length ||
      embedded.vector.some((v) => !Number.isFinite(v)) ||
      embedded.vector.every((v) => v === 0)
    )
      throw new DatasetError(
        "INVALID_VECTOR",
        422,
        "Semantic query vector is invalid or uses a different model.",
      );
    searchVector = embedded.vector;
  }
  return service.scope(user, q.workspaceId, "consumer", async (db) => {
    if (searchVector) {
      const [workspace] = await db.query(
        "SELECT epoch FROM dataset_workspaces WHERE id=$1",
        [q.workspaceId],
      );
      if (Number(workspace.epoch) !== searchEpoch)
        throw new DatasetError(
          "REVISION_CONFLICT",
          409,
          "Library changed during semantic search; retry the query.",
        );
    }
    const base = `WITH eligible AS (${eligibleSql}), latest AS (SELECT DISTINCT ON (a.post_id) a.post_id,a.payload,a.id,a.version,a.origin,a.actor_id,a.model,a.prompt_version,a.created_at,a.revision_id FROM dataset_post_analyses a JOIN eligible e ON e.id=a.post_id AND e.revision_id=a.revision_id WHERE a.workspace_id=$1 ORDER BY a.post_id,a.version DESC) SELECT e.id,e.revision_id,e.observed,e.patterns,l.payload AS analysis_payload,l.id AS analysis_id,l.version AS analysis_version,l.origin AS analysis_origin,l.actor_id AS analysis_actor_id,l.model AS analysis_model,l.prompt_version AS analysis_prompt_version,l.created_at AS analysis_created_at,concat_ws(' ',e.observed->>'body',e.patterns::text,l.payload::text) AS search_text FROM eligible e LEFT JOIN latest l ON l.post_id=e.id WHERE e.workspace_id=$1 AND ($9::boolean OR $2='' OR to_tsvector('simple',concat_ws(' ',e.observed->>'body',e.patterns::text,l.payload::text)) @@ plainto_tsquery('simple',$2)) AND ($3::text IS NULL OR e.patterns->>'topic'=$3) AND ($4::text IS NULL OR e.patterns->>'audience'=$4) AND ($5::text IS NULL OR e.patterns->>'hook'=$5) AND ($6::text IS NULL OR e.patterns->>'format'=$6) AND ($7::text IS NULL OR CASE WHEN $7='unclassified' THEN l.payload IS NULL OR l.payload->'funnel'->>'stage' IS NULL ELSE l.payload->'funnel'->>'stage'=$7 END) AND ($8::text IS NULL OR (('unclassified'=ANY(string_to_array($8,',')) AND (l.payload IS NULL OR jsonb_array_length(COALESCE(l.payload->'contentTypes','[]'::jsonb))=0)) OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(l.payload->'contentTypes','[]'::jsonb)) c WHERE c->>'type'=ANY(string_to_array($8,','))))) AND ($10::text IS NULL OR e.patterns->>'tone'=$10) AND ($11::text IS NULL OR e.patterns->>'narrative'=$11) AND ($12::text IS NULL OR e.patterns->>'emotion'=$12) AND ($13::text IS NULL OR e.patterns->>'cta'=$13) AND ($14::text IS NULL OR e.patterns->>'persuasion'=$14)`;
    const facetArgs = [
      q.workspaceId,
      query,
      q.topic ?? null,
      q.audience ?? null,
      q.hook ?? null,
      q.format ?? null,
      null,
      null,
      mode === "semantic",
      q.tone ?? null,
      q.narrative ?? null,
      q.emotion ?? null,
      q.cta ?? null,
      q.persuasion ?? null,
    ];
    const facetsBase = await db.query(`${base} ORDER BY e.id`, facetArgs);
    const candidateArgs = [
      q.workspaceId,
      query,
      q.topic ?? null,
      q.audience ?? null,
      q.hook ?? null,
      q.format ?? null,
      q.funnel ?? null,
      q.contentTypes ?? null,
      mode === "semantic",
      q.tone ?? null,
      q.narrative ?? null,
      q.emotion ?? null,
      q.cta ?? null,
      q.persuasion ?? null,
    ];
    let lexical: Record<string, unknown>[] = [];
    let semantic: Record<string, unknown>[] = [];
    if (!query)
      lexical = await db.query(`${base} ORDER BY e.id`, candidateArgs);
    else if (mode !== "semantic")
      lexical = await db.query(
        `${base} ORDER BY ts_rank(to_tsvector('simple',concat_ws(' ',e.observed->>'body',e.patterns::text,l.payload::text)),plainto_tsquery('simple',$2)) DESC,e.id`,
        candidateArgs,
      );
    let semanticCoverage = {
      analysisIndexed: 0,
      legacyFallback: 0,
      unindexed: 0,
    };
    if (searchVector) {
      const semanticArgs = [...candidateArgs];
      semanticArgs[8] = true;
      const semanticCandidates = await db.query(
        `${base} ORDER BY e.id`,
        semanticArgs,
      );
      const keyRows = semanticCandidates.filter((row) => row.analysis_id);
      const analysisIds = keyRows.map((row) => String(row.analysis_id));
      const contentHashes = keyRows.map((row) =>
        digest(
          analysisEmbeddingText(
            (row.observed as { body?: string | null }).body,
            row.patterns,
            row.analysis_payload,
          ),
        ),
      );
      const currentVectorRows = await db.query(
        "SELECT k.analysis_id FROM unnest($1::uuid[],$2::text[]) AS k(analysis_id,content_hash) JOIN dataset_analysis_embeddings ae ON ae.workspace_id=$3 AND ae.analysis_id=k.analysis_id AND ae.model=$4 AND ae.content_hash=k.content_hash AND vector_dims(ae.vector)=$5",
        [
          analysisIds,
          contentHashes,
          q.workspaceId,
          service.embeddingModel,
          searchVector.length,
        ],
      );
      const currentVectorIds = new Set(
        currentVectorRows.map((row) => String(row.analysis_id)),
      );
      const legacyVectorRows = await db.query(
        "SELECT revision_id FROM dataset_embeddings WHERE workspace_id=$1 AND revision_id=ANY($2::uuid[]) AND model=$3 AND vector_dims(vector)=$4",
        [
          q.workspaceId,
          semanticCandidates.map((row) => String(row.revision_id)),
          service.embeddingModel,
          searchVector.length,
        ],
      );
      const legacyVectorIds = new Set(
        legacyVectorRows.map((row) => String(row.revision_id)),
      );
      semantic = await db.query(
        `WITH candidates AS (${base}), keys AS (SELECT * FROM unnest($15::uuid[],$16::text[]) AS k(analysis_id,content_hash)), ranked AS (SELECT c.*,ae.vector <=> $18::vector AS distance,'analysis'::text AS embedding_source FROM candidates c JOIN keys k ON k.analysis_id=c.analysis_id JOIN dataset_analysis_embeddings ae ON ae.workspace_id=$1 AND ae.analysis_id=k.analysis_id AND ae.model=$17 AND ae.content_hash=k.content_hash AND vector_dims(ae.vector)=$19 UNION ALL SELECT c.*,b.vector <=> $18::vector AS distance,'legacy'::text AS embedding_source FROM candidates c JOIN dataset_embeddings b ON b.workspace_id=$1 AND b.revision_id=c.revision_id AND b.model=$17 AND vector_dims(b.vector)=$19 WHERE NOT EXISTS(SELECT 1 FROM keys k JOIN dataset_analysis_embeddings ae ON ae.workspace_id=$1 AND ae.analysis_id=k.analysis_id AND ae.model=$17 AND ae.content_hash=k.content_hash AND vector_dims(ae.vector)=$19 WHERE k.analysis_id=c.analysis_id)) SELECT * FROM ranked ORDER BY distance,id LIMIT 100`,
        [
          ...semanticArgs,
          analysisIds,
          contentHashes,
          service.embeddingModel,
          JSON.stringify(searchVector),
          searchVector.length,
        ],
      );
      semanticCoverage = {
        analysisIndexed: currentVectorIds.size,
        legacyFallback: semanticCandidates.filter(
          (row) =>
            !currentVectorIds.has(String(row.analysis_id)) &&
            legacyVectorIds.has(String(row.revision_id)),
        ).length,
        unindexed: semanticCandidates.filter(
          (row) =>
            !currentVectorIds.has(String(row.analysis_id)) &&
            !legacyVectorIds.has(String(row.revision_id)),
        ).length,
      };
    }
    const contentTypes: Record<string, number> = { unclassified: 0 };
    const funnel: Record<string, number> = {
      awareness: 0,
      consideration: 0,
      conversion: 0,
      unclear: 0,
      unclassified: 0,
    };
    for (const row of facetsBase) {
      const p = row.analysis_payload as {
        funnel?: { stage?: string };
        contentTypes?: Array<{ type: string }>;
      } | null;
      if (!p) {
        funnel.unclassified++;
        contentTypes.unclassified++;
        continue;
      }
      funnel[p.funnel?.stage ?? "unclassified"] =
        (funnel[p.funnel?.stage ?? "unclassified"] ?? 0) + 1;
      const tags = p.contentTypes?.map((x) => x.type) ?? [];
      if (!tags.length) contentTypes.unclassified++;
      for (const tag of tags) contentTypes[tag] = (contentTypes[tag] ?? 0) + 1;
    }
    const item = (row: Record<string, unknown>) => ({
      id: row.id,
      revision_id: row.revision_id,
      observed: row.observed,
      patterns: row.patterns,
      analysis: row.analysis_id
        ? {
            id: row.analysis_id,
            postId: row.id,
            revisionId: row.revision_id,
            version: row.analysis_version,
            payload: row.analysis_payload,
            origin: row.analysis_origin,
            actorId: row.analysis_actor_id,
            model: row.analysis_model,
            promptVersion: row.analysis_prompt_version,
            createdAt: row.analysis_created_at,
          }
        : null,
    });
    const rrf = new Map<
      string,
      { row: Record<string, unknown>; score: number }
    >();
    const addRanks = (rows: Record<string, unknown>[]) =>
      rows.forEach((row, index) => {
        const id = String(row.id);
        rrf.set(id, {
          row,
          score: (rrf.get(id)?.score ?? 0) + 1 / (60 + index + 1),
        });
      });
    if (mode !== "semantic" || !query) addRanks(lexical);
    if (mode !== "keyword") addRanks(semantic);
    const selected = [...rrf.values()]
      .sort(
        (a, b) =>
          b.score - a.score || String(a.row.id).localeCompare(String(b.row.id)),
      )
      .map((x) => x.row);
    const items = selected
      .slice((page - 1) * pageSize, page * pageSize)
      .map(item);
    const [allow] = await db.query(
      "SELECT used,limit_calls FROM dataset_analysis_allowance WHERE workspace_id=$1",
      [q.workspaceId],
    );
    return {
      schemaVersion: 1,
      items,
      total: selected.length,
      page,
      pageSize,
      facets: { funnel, contentTypes },
      semanticCoverage,
      allowance: {
        used: Number(allow?.used ?? 0),
        limit: Number(allow?.limit_calls ?? 0),
      },
    };
  });
}

export async function processAnalysisJob(service: DatasetService) {
  const analyze = service.ai.analyzeAnalysis;
  if (!analyze) return false;
  await service.db.query(
    "UPDATE dataset_analysis_jobs SET status='uncertain',error=jsonb_build_object('code','LEASE_EXPIRED_PROVIDER_OUTCOME_UNKNOWN'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE status='processing' AND lease_expires_at<clock_timestamp()",
  );
  const raw = await service.db.transaction(async (db) => {
    const [candidate] = await db.query(
      "SELECT workspace_id FROM dataset_analysis_jobs WHERE status='pending' ORDER BY created_at,id LIMIT 1",
    );
    if (!candidate) return null;
    await db.query("SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE", [
      candidate.workspace_id,
    ]);
    const [job] = await db.query(
      "SELECT * FROM dataset_analysis_jobs WHERE workspace_id=$1 AND status='pending' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
      [candidate.workspace_id],
    );
    if (!job) return null;
    const token = randomUUID();
    const [updated] = await db.query(
      "UPDATE dataset_analysis_jobs SET status='processing',attempt=attempt+1,lease_token=$2,lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=now() WHERE id=$1 RETURNING *",
      [job.id, token],
    );
    const [member] = await db.query(
      "SELECT m.role FROM dataset_memberships m JOIN dataset_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.enabled AND w.enabled",
      [job.workspace_id, job.requester_id],
    );
    if (!member || !permits(member.role as Role, "curator")) {
      await db.query(
        "UPDATE dataset_analysis_jobs SET status='cancelled',error=$3::jsonb,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token, JSON.stringify({ code: "REQUESTER_REVOKED" })],
      );
      return { cancelled: true };
    }
    const [src] = await db.query(
      `WITH eligible AS (${generationEligibleSql}) SELECT observed,patterns,revision_id FROM eligible WHERE workspace_id=$1 AND id=$2 AND revision_id=$3`,
      [job.workspace_id, job.post_id, job.revision_id],
    );
    if (!src) {
      await db.query(
        "UPDATE dataset_analysis_jobs SET status='cancelled',error=$3::jsonb,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token, JSON.stringify({ code: "SOURCE_INELIGIBLE" })],
      );
      return { cancelled: true };
    }
    const [reservation] = await db.query(
      "UPDATE dataset_analysis_allowance SET used=used+1 WHERE workspace_id=$1 AND used<limit_calls RETURNING used",
      [job.workspace_id],
    );
    if (!reservation) {
      await db.query(
        "UPDATE dataset_analysis_jobs SET status='failed',error=$3::jsonb,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [
          job.id,
          token,
          JSON.stringify({ code: "ANALYSIS_ALLOWANCE_EXHAUSTED" }),
        ],
      );
      return { cancelled: true };
    }
    return { ...updated, observed: src.observed, patterns: src.patterns };
  });
  const claimed = raw as
    | (Row & {
        observed?: unknown;
        patterns?: unknown;
        cancelled?: boolean;
        requester_id: string;
        workspace_id: string;
        post_id: string;
        revision_id: string;
        id: string;
        lease_token: string;
      })
    | null;
  if (!claimed) return false;
  if ("cancelled" in claimed) return true;
  let dispatched = false;
  try {
    dispatched = true;
    const scopedAnalyze = service.intelligence(
      String(claimed.workspace_id),
    ).analyzeAnalysis;
    if (!scopedAnalyze)
      throw new DatasetError(
        "AI_NOT_CONFIGURED",
        503,
        "Analysis model unavailable.",
      );
    const analysisResult = await scopedAnalyze(claimed.observed as never);
    const payload = analysisResult.value;
    if (!payload)
      throw new DatasetError(
        "AI_NOT_CONFIGURED",
        503,
        "Analysis model is not configured.",
      );
    const body = (claimed.observed as { body?: string | null }).body ?? "";
    if (!validateAnalysisSpans(payload, body))
      throw new DatasetError(
        "INVALID_SPAN",
        422,
        "Model returned spans that do not match source text.",
      );
    await service.scope(
      claimed.requester_id,
      String(claimed.workspace_id),
      "curator",
      async (db) => {
        const [lease] = await db.query(
          "SELECT id FROM dataset_analysis_jobs WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp() FOR UPDATE",
          [claimed.id, claimed.lease_token],
        );
        if (!lease)
          throw new DatasetError(
            "LEASE_LOST",
            409,
            "Analysis lease expired before result publication.",
          );
        const [live] = await db.query(
          `WITH eligible AS (${generationEligibleSql}) SELECT 1 FROM eligible WHERE workspace_id=$1 AND id=$2 AND revision_id=$3`,
          [claimed.workspace_id, claimed.post_id, claimed.revision_id],
        );
        if (!live)
          throw new DatasetError(
            "SOURCE_CHANGED",
            409,
            "Source eligibility or permissions changed during analysis.",
          );
        const [member] = await db.query(
          "SELECT role FROM dataset_memberships WHERE workspace_id=$1 AND user_id=$2 AND enabled",
          [claimed.workspace_id, claimed.requester_id],
        );
        if (!member || !permits(member.role as Role, "curator"))
          throw new DatasetError(
            "REQUESTER_REVOKED",
            403,
            "Requester lost curator access during analysis.",
          );
        const [doneAnalysis] = await db.query(
          "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,model,prompt_version) SELECT $1,$2,$3,COALESCE(max(version),0)+1,$4::jsonb,'model',$5,$6 FROM dataset_post_analyses WHERE workspace_id=$1 AND post_id=$2 AND revision_id=$3 ON CONFLICT DO NOTHING RETURNING id",
          [
            claimed.workspace_id,
            claimed.post_id,
            claimed.revision_id,
            JSON.stringify(payload),
            analysisResult.model,
            analysisResult.promptVersion,
          ],
        );
        if (!doneAnalysis)
          throw new DatasetError(
            "ANALYSIS_VERSION_CONFLICT",
            409,
            "Analysis revision already exists.",
          );
        await enqueueAnalysisIndex(db, service, {
          workspaceId: String(claimed.workspace_id),
          analysisId: String(doneAnalysis.id),
          requesterId: claimed.requester_id,
          body,
          patterns: claimed.patterns,
          payload,
        });
        const [done] = await db.query(
          "UPDATE dataset_analysis_jobs SET status='succeeded',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp() RETURNING id",
          [claimed.id, claimed.lease_token],
        );
        if (!done)
          throw new DatasetError(
            "LEASE_LOST",
            409,
            "Analysis lease expired before result publication.",
          );
        await bump(db, String(claimed.workspace_id));
      },
    );
  } catch (e) {
    const code =
      e instanceof DatasetError ? e.code : "PROVIDER_OUTCOME_UNKNOWN";
    await service.db.query(
      "UPDATE dataset_analysis_jobs SET status=$3,error=$4::jsonb,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
      [
        claimed.id,
        claimed.lease_token,
        dispatched ? "uncertain" : "failed",
        JSON.stringify({ code }),
      ],
    );
  }
  return true;
}

export async function processAnalysisIndexJob(service: DatasetService) {
  const embed = service.ai.embed;
  if (!embed || !service.embeddingModel) return false;
  await service.db.query(
    "UPDATE dataset_analysis_index_jobs SET status='uncertain',error=jsonb_build_object('code','LEASE_EXPIRED_PROVIDER_OUTCOME_UNKNOWN'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE status='processing' AND lease_expires_at<clock_timestamp()",
  );
  const raw = await service.db.transaction(async (db) => {
    const [candidate] = await db.query(
      "SELECT workspace_id FROM dataset_analysis_index_jobs WHERE status='pending' ORDER BY created_at,id LIMIT 1",
    );
    if (!candidate) return null;
    await db.query("SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE", [
      candidate.workspace_id,
    ]);
    const [job] = await db.query(
      "SELECT * FROM dataset_analysis_index_jobs WHERE workspace_id=$1 AND status='pending' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
      [candidate.workspace_id],
    );
    if (!job) return null;
    const token = randomUUID();
    const [leased] = await db.query(
      "UPDATE dataset_analysis_index_jobs SET status='processing',attempt=attempt+1,lease_token=$2,lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=now() WHERE id=$1 RETURNING *",
      [job.id, token],
    );
    if (job.model !== service.embeddingModel) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='cancelled',error=jsonb_build_object('code','EMBEDDING_MODEL_CHANGED'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    const [member] = await db.query(
      "SELECT m.role FROM dataset_memberships m JOIN dataset_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.enabled AND w.enabled",
      [job.workspace_id, job.requester_id],
    );
    if (!member || !permits(member.role as Role, "curator")) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='cancelled',error=jsonb_build_object('code','REQUESTER_REVOKED'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    const [source] = await db.query(
      `WITH eligible AS (${generationEligibleSql}) SELECT e.observed,e.patterns,a.payload,a.id AS analysis_id FROM eligible e JOIN LATERAL(SELECT pa.* FROM dataset_post_analyses pa WHERE pa.workspace_id=e.workspace_id AND pa.post_id=e.id AND pa.revision_id=e.revision_id ORDER BY pa.version DESC LIMIT 1) a ON a.id=$2 WHERE e.workspace_id=$1`,
      [job.workspace_id, job.analysis_id],
    );
    if (!source) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='cancelled',error=jsonb_build_object('code','SOURCE_INELIGIBLE_OR_ANALYSIS_STALE'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    const embeddingText = analysisEmbeddingText(
      (source.observed as { body?: string | null }).body,
      source.patterns,
      source.payload,
    );
    if (digest(embeddingText) !== job.content_hash) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='cancelled',error=jsonb_build_object('code','INDEX_HASH_STALE'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    const [existing] = await db.query(
      "SELECT 1 FROM dataset_analysis_embeddings WHERE workspace_id=$1 AND analysis_id=$2 AND model=$3 AND content_hash=$4",
      [job.workspace_id, job.analysis_id, job.model, job.content_hash],
    );
    if (existing) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='succeeded',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    const [allowance] = await db.query(
      "UPDATE dataset_analysis_allowance SET used=used+1 WHERE workspace_id=$1 AND used<limit_calls RETURNING used",
      [job.workspace_id],
    );
    if (!allowance) {
      await db.query(
        "UPDATE dataset_analysis_index_jobs SET status='failed',error=jsonb_build_object('code','ANALYSIS_ALLOWANCE_EXHAUSTED'),lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [job.id, token],
      );
      return { cancelled: true };
    }
    return { ...leased, embeddingText };
  });
  const job = raw as
    | (Row & {
        cancelled?: boolean;
        id: string;
        workspace_id: string;
        analysis_id: string;
        model: string;
        content_hash: string;
        requester_id: string;
        lease_token: string;
        embeddingText: string;
      })
    | null;
  if (!job) return false;
  if ("cancelled" in job) return true;
  let dispatched = false;
  try {
    dispatched = true;
    const result = await service
      .intelligence(job.workspace_id)
      .embed(job.embeddingText);
    if (
      result.model !== job.model ||
      !result.vector.length ||
      result.vector.some((v) => !Number.isFinite(v)) ||
      result.vector.every((v) => v === 0)
    )
      throw new DatasetError(
        "INVALID_VECTOR",
        422,
        "Analysis embedding vector is invalid or from another model.",
      );
    await service.scope(
      job.requester_id,
      job.workspace_id,
      "curator",
      async (db) => {
        const [lease] = await db.query(
          "SELECT id FROM dataset_analysis_index_jobs WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp() FOR UPDATE",
          [job.id, job.lease_token],
        );
        if (!lease)
          throw new DatasetError(
            "LEASE_LOST",
            409,
            "Analysis index lease expired before publication.",
          );
        const [source] = await db.query(
          `WITH eligible AS (${generationEligibleSql}) SELECT e.observed,e.patterns,a.payload FROM eligible e JOIN LATERAL(SELECT pa.* FROM dataset_post_analyses pa WHERE pa.workspace_id=e.workspace_id AND pa.post_id=e.id AND pa.revision_id=e.revision_id ORDER BY pa.version DESC LIMIT 1) a ON a.id=$2 WHERE e.workspace_id=$1`,
          [job.workspace_id, job.analysis_id],
        );
        if (
          !source ||
          digest(
            analysisEmbeddingText(
              (source.observed as { body?: string | null }).body,
              source.patterns,
              source.payload,
            ),
          ) !== job.content_hash
        )
          throw new DatasetError(
            "SOURCE_CHANGED",
            409,
            "Current source or analysis changed during embedding.",
          );
        const [member] = await db.query(
          "SELECT role FROM dataset_memberships WHERE workspace_id=$1 AND user_id=$2 AND enabled",
          [job.workspace_id, job.requester_id],
        );
        if (!member || !permits(member.role as Role, "curator"))
          throw new DatasetError(
            "REQUESTER_REVOKED",
            403,
            "Requester lost curator access during embedding.",
          );
        await db.query(
          "INSERT INTO dataset_analysis_embeddings(workspace_id,analysis_id,model,content_hash,vector) VALUES($1,$2,$3,$4,$5::vector) ON CONFLICT DO NOTHING",
          [
            job.workspace_id,
            job.analysis_id,
            job.model,
            job.content_hash,
            JSON.stringify(result.vector),
          ],
        );
        const [done] = await db.query(
          "UPDATE dataset_analysis_index_jobs SET status='succeeded',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp() RETURNING id",
          [job.id, job.lease_token],
        );
        if (!done)
          throw new DatasetError(
            "LEASE_LOST",
            409,
            "Analysis index lease expired before publication.",
          );
        await bump(db, job.workspace_id);
      },
    );
  } catch (error) {
    const code =
      error instanceof DatasetError ? error.code : "PROVIDER_OUTCOME_UNKNOWN";
    await service.db.query(
      "UPDATE dataset_analysis_index_jobs SET status=$3,error=$4::jsonb,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
      [
        job.id,
        job.lease_token,
        dispatched ? "uncertain" : "failed",
        JSON.stringify({ code }),
      ],
    );
  }
  return true;
}
