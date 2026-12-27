import "server-only";
import {
  socialFitCandidateLimit,
  socialFitCandidates,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import type { ServiceCapability } from "@/lib/jobs/service";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { canonical, hash, uniqueIds } from "../domain/context";
import {
  type Example,
  exampleSchema,
  SocialPostError,
} from "../domain/contracts";
import type { SocialRetrievalStage } from "../domain/operations";
import { type ModelManifest, preflightSocialFit } from "../infrastructure/ai";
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
function project({
  observed,
  patterns,
  ref,
}: Pick<Hit, "observed" | "patterns" | "ref">): Candidate {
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

function fitsChecker(
  input: PreparationInput,
  manifest: ModelManifest,
  examples: Candidate[],
) {
  const { brief, briefProcessing, facts, rules } = input;
  try {
    preflightSocialFit(
      { brief, briefProcessing, facts, rules, examples },
      manifest,
    );
    return true;
  } catch (error) {
    if (error instanceof SocialPostError && error.code === "CONTEXT_TOO_LARGE")
      return false;
    throw error;
  }
}

function exampleWeight(seed: Candidate, compactChecker: boolean) {
  const bytes = (value: unknown) =>
    Buffer.byteLength(canonical(canonical(value)));
  const full = bytes(seed);
  const compact = compactChecker
    ? bytes({ id: seed.ref.id, authorId: seed.authorId, body: seed.body })
    : full;
  return { full, compact };
}

function compactChecker(input: PreparationInput, manifest: ModelManifest) {
  return (
    input.brief.platform === "linkedin" &&
    manifest.promptVersion === "social-prompts-v2"
  );
}

// Keep the first ranked pair that can actually be checked, then extend it
// in rank order. A large leading hit must not hide a later viable pair.
export function fitRankedExamples(
  input: PreparationInput,
  manifest: ModelManifest,
  ranked: Candidate[],
): Candidate[] {
  const seen = new Set<string>();
  const rows = ranked.filter((item) => {
    if (input.exclusions.includes(item.ref.id) || seen.has(item.canonicalId))
      return false;
    seen.add(item.canonicalId);
    return true;
  });
  if (rows.length < 2) throw new SocialPostError("INSUFFICIENT_EXAMPLES", 422);

  // The UTF-8 bound is additive over doubly serialized JSON. After a
  // failed search, skip seeds no smaller in either the full prompt or
  // the compact LinkedIn checker. Always measure an actual pair to admit.
  const compact = compactChecker(input, manifest);
  const failed: { full: number; compact: number }[] = [];
  for (const [i, seed] of rows.entries()) {
    const size = exampleWeight(seed, compact);
    if (failed.some((f) => f.full <= size.full && f.compact <= size.compact))
      continue;
    const selected = [seed];
    for (const candidate of rows.slice(i + 1)) {
      if (fitsChecker(input, manifest, [...selected, candidate]))
        selected.push(candidate);
      if (selected.length === 10) break;
    }
    if (selected.length >= 2) return selected;
    failed.push(size);
  }
  throw new SocialPostError("CONTEXT_TOO_LARGE", 422);
}

async function requireFitPair(
  tx: AppTx,
  input: PreparationInput,
  manifest: ModelManifest,
  scope: Parameters<typeof socialFitCandidates>[1],
) {
  type Seed = { example: Candidate; full: number };
  const compact = compactChecker(input, manifest);
  const cheapest = new Map<number, Seed[]>();
  let after: Parameters<typeof socialFitCandidates>[2];
  let firstCanonical: string | undefined;
  let hasDistinct = false;
  for (;;) {
    const rows = await socialFitCandidates(
      queryInTransaction(tx),
      scope,
      after,
    );
    for (const {
      id,
      revision_id,
      observed,
      patterns,
      source_permissions,
    } of rows) {
      const example = project({
        observed,
        patterns,
        ref: {
          id,
          revision: revision_id,
          contentHash: hash({ observed, patterns }),
          permissionVersion: hash(source_permissions),
        },
      });
      firstCanonical ??= example.canonicalId;
      hasDistinct ||= example.canonicalId !== firstCanonical;
      for (const seeds of cheapest.values()) {
        if (
          seeds.some(
            (seed) =>
              seed.example.canonicalId !== example.canonicalId &&
              fitsChecker(input, manifest, [seed.example, example]),
          )
        )
          return;
      }
      // Pair costs are additive. For a given difference between the full
      // prompt and compact checker sizes, smaller is better in both budgets.
      // Keep two distinct seeds so any later candidate has a distinct partner.
      const size = exampleWeight(example, compact);
      const difference = size.full - size.compact;
      const seeds = [
        ...(cheapest.get(difference) ?? []),
        { example, full: size.full },
      ].sort((a, b) => a.full - b.full);
      cheapest.set(
        difference,
        seeds
          .filter(
            (seed, index) =>
              seeds.findIndex(
                (item) => item.example.canonicalId === seed.example.canonicalId,
              ) === index,
          )
          .slice(0, 2),
      );
    }
    const end = rows[socialFitCandidateLimit - 1];
    if (!end) break;
    after = { bodyBytes: Buffer.byteLength(end.observed.body), id: end.id };
  }
  throw new SocialPostError(
    hasDistinct ? "CONTEXT_TOO_LARGE" : "INSUFFICIENT_EXAMPLES",
    422,
  );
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
      // Size real, permissioned examples before spending an embedding call.
      // This probe never admits examples. Recheck the actual ranking below.
      const embeddingModel = manifest.embeddingServedId;
      if (!embeddingModel) unavailable();
      await requireFitPair(tx, input, manifest, {
        workspaceId: access.datasetWorkspaceId,
        platform: input.brief.platform,
        exclusions: input.exclusions,
        query,
        embeddingModel,
        dimensions: manifest.dimensions,
      });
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
      return fitRankedExamples(input, manifest, hits.map(project));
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
