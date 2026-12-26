import "server-only";
import { datasetConfiguration } from "@repo/env/datasets";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { canonical, hash, uniqueIds } from "../domain/context";
import {
  type Example,
  exampleSchema,
  SocialPostError,
} from "../domain/contracts";
import type { SocialRetrievalStage } from "../domain/operations";
import type { ModelManifest } from "../infrastructure/ai";
import { createSocialDatasetGeneration } from "../infrastructure/dataset-generation";
import {
  loadOperationSource,
  type PreparationInput,
} from "../infrastructure/source-repository";
import type { SocialOperationId } from "./ports";
import type { SocialRetrieval } from "./source-authorization";

type Hit = Awaited<
  ReturnType<ReturnType<typeof createSocialDatasetGeneration>["reload"]>
>[number];
type Candidate = Omit<Example, "relevant">;
function quarantine(): never {
  throw new SocialPostError("SOURCE_QUARANTINED");
}
function unavailable(): never {
  throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
}
function normalized(value: string) {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}
const candidateSchema = exampleSchema.omit({ relevant: true });

// Keep recording/evidence identity in the permission fingerprint. Only
// the permitted body and opaque attribution/pattern IDs enter prompts.
function project({ observed, patterns, ref }: Hit): Candidate {
  const { platform, body } = observed;
  const author = observed.handle?.trim() || observed.author?.trim();
  return candidateSchema.parse({
    ref,
    platform,
    body,
    processing: "allowed",
    publicOutput: "allowed",
    authorId: author ? hash({ platform, author: normalized(author) }) : null,
    canonicalId: hash({ platform, body: normalized(body) }),
    patternIds: Object.keys(patterns)
      .sort()
      .slice(0, 30)
      .map((key) => hash({ ref, key })),
  });
}

export function retrievalQuery(input: PreparationInput) {
  if (
    input.mode !== "rag" ||
    input.use !== "generation" ||
    input.target !== null ||
    input.briefProcessing !== "allowed" ||
    input.candidates.length
  )
    throw new SocialPostError("CONTEXT_USE_MISMATCH");
  const { topic, audience, objective, takeaway } = input.brief;
  const terms = [topic, audience, objective, takeaway]
    .map((term) => term.trim())
    .join("\n");
  const query = Array.from(terms).slice(0, 2000).join("").trim();
  if (!query) throw new SocialPostError("INVALID_QUERY", 422);
  return query;
}

export function createSocialRetrieval(
  manifest: ModelManifest,
  service?: ServiceCapability,
) {
  const dataset = createSocialDatasetGeneration(manifest);
  const sources: SocialRetrieval = {
    async assertExamples(tx, access, brief, examples) {
      if (
        brief.workspaceId !== access.workspaceId ||
        examples.length < 2 ||
        examples.length > 10 ||
        !uniqueIds(examples.map((e) => e.ref.id))
      )
        quarantine();
      const rows = await dataset.reload(
        tx,
        access,
        brief.platform,
        examples.map((e) => e.ref),
      );
      if (canonical(rows.map(project)) !== canonical(examples)) quarantine();
    },
  };
  async function dispatch(
    tx: AppTx,
    id: SocialOperationId,
    input: PreparationInput,
  ) {
    if (!service) unavailable();
    const query = retrievalQuery(input);
    if (
      input.id !== id.operationId ||
      input.brief.workspaceId !== id.workspaceId ||
      input.modelManifestVersion !== manifest.version
    )
      quarantine();
    const access = await socialIdentity.authorizeDispatch(tx, service, id);
    const source = await loadOperationSource(tx, id);
    if (
      source.work.purpose !== "prepare" ||
      !source.binding.reservationId ||
      canonical(source.context) !== canonical(input)
    )
      quarantine();
    return { access, query };
  }
  const stage: SocialRetrievalStage = {
    async reserve(tx, id, input) {
      const { access, query } = await dispatch(tx, id, input);
      if (
        !(await dataset.canRetrieve(tx, access, input.brief, input.exclusions))
      )
        unavailable();
      const limit = datasetConfiguration().maxAiCalls;
      // The runner holds the operation lock, and records submission intent in
      // this transaction. A retry after commit cannot reserve another call.
      const [reserved] = await tx.execute(sql`
 INSERT INTO dataset_budget(workspace_id,calls,call_limit)
 SELECT ${access.datasetWorkspaceId},1,${limit}
 FROM creative_social_text_operations
 WHERE workspace_id=${id.workspaceId} AND actor_id=${id.actorId} AND operation_id=${id.operationId}
 AND state->>'phase'='queued' AND state->'admitted'='[]'::jsonb AND result IS NULL
 ON CONFLICT(workspace_id) DO UPDATE SET calls=dataset_budget.calls+1
 WHERE dataset_budget.calls<least(dataset_budget.call_limit,excluded.call_limit)
 RETURNING calls`);
      if (!reserved)
        throw new SocialPostError("RETRIEVAL_BUDGET_EXHAUSTED", 429);
      return query;
    },
    async rank(tx, id, input, query, vector, servedModelId) {
      const authorized = await dispatch(tx, id, input);
      if (
        authorized.query !== query ||
        !servedModelId ||
        servedModelId !== manifest.embeddingServedId ||
        vector.length !== manifest.dimensions ||
        !vector.every((n) => Number.isFinite(Math.fround(n))) ||
        !vector.some((n) => Math.fround(n) !== 0)
      )
        throw new SocialPostError("INVALID_EMBEDDING", 422);
      const [submitted] =
        await tx.execute(sql`SELECT 1 FROM creative_social_text_operations
 WHERE workspace_id=${id.workspaceId} AND actor_id=${id.actorId} AND operation_id=${id.operationId}
 AND state->'admitted'->0->>'step'='embedding:query' AND state->'admitted'->0->>'outcome'='submission_intent'
 AND jsonb_array_length(state->'admitted')=1 AND result IS NULL`);
      if (!submitted) quarantine();
      const hits = await dataset
        .rank(tx, authorized.access, input.brief.platform, {
          query,
          vector,
          servedModelId,
          exclusions: input.exclusions,
        })
        .catch((error) => {
          if (
            error instanceof Error &&
            error.message === "GENERATION_SEMANTIC_UNAVAILABLE"
          )
            unavailable();
          throw error;
        });
      const candidates: Candidate[] = [];
      const seen = new Set<string>();
      for (const hit of hits) {
        if (input.exclusions.includes(hit.ref.id)) continue;
        const item = project(hit);
        if (seen.has(item.canonicalId)) continue;
        seen.add(item.canonicalId);
        candidates.push(item);
        if (candidates.length === 10) break;
      }
      if (candidates.length < 2)
        throw new SocialPostError("INSUFFICIENT_EXAMPLES", 422);
      return candidates;
    },
    async recheck(tx, id, input, candidates) {
      const { access } = await dispatch(tx, id, input);
      if (candidates.some((e) => input.exclusions.includes(e.ref.id)))
        quarantine();
      await sources.assertExamples(tx, access, input.brief, candidates);
    },
  };
  return { stage, sources, canRetrieve: dataset.canRetrieve };
}
