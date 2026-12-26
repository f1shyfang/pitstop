import "server-only";
import {
  generationSourceIdentitySchema,
  loadGenerationExamples,
  rankSocialGenerationExamples,
  socialRetrievalAvailable,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import type {
  SocialAccess,
  SocialDispatchAccess,
  SocialSelection,
} from "../application/ports";
import { hash, sameRef } from "../domain/context";
import { type Platform, type Ref, SocialPostError } from "../domain/contracts";

type Access = SocialAccess | SocialDispatchAccess;
type Index = { embeddingServedId?: string; dimensions: number };

// Identity has already authorized the operation and locked the workspace.
// Check the exact mapping again before accessing data through the supplied tx.
async function boundWorkspace(tx: AppTx, access: Access) {
  const actorId = "actor" in access ? access.actor.userId : access.actorId;
  const [member] = await tx.execute<{ clerkId: string }>(sql`
    SELECT u.clerk_user_id AS "clerkId" FROM identity_dataset_bindings b
    JOIN identity_memberships i ON i.workspace_id=b.workspace_id
    JOIN users u ON u.id=i.user_id
    JOIN dataset_workspaces w ON w.id=b.dataset_workspace_id
    JOIN dataset_memberships m ON m.workspace_id=w.id AND m.user_id=u.clerk_user_id
    WHERE b.workspace_id=${access.workspaceId} AND i.user_id=${actorId}
      AND w.id=${access.datasetWorkspaceId} AND b.version=${access.bindingVersion}
      AND m.version=${access.membershipVersion} AND b.enabled AND w.enabled AND m.enabled
      AND m.role IN ('consumer','curator','administrator')
    FOR SHARE OF b,i,u,w,m`);
  if (
    !member?.clerkId ||
    ("actor" in access && member.clerkId !== access.actor.clerkUserId)
  )
    throw new SocialPostError("SOURCE_QUARANTINED");
  return access.datasetWorkspaceId;
}

const source = z.object({
  id: z.uuid(),
  revision_id: z.uuid(),
  observed: z.object({
    platform: z.enum(["linkedin", "x"]),
    body: z.string().min(1),
    author: z.string().nullish(),
    handle: z.string().nullish(),
  }),
  patterns: z.record(z.string(), z.unknown()),
  source_permissions: generationSourceIdentitySchema.shape.evidence,
});

// Candidates are unjudged. Only preparation can establish relevance.
function candidate(row: unknown) {
  const { id, revision_id, observed, patterns, source_permissions } =
    source.parse(row);
  const ref: Ref = {
    id,
    revision: revision_id,
    contentHash: hash({ observed, patterns }),
    permissionVersion: hash(source_permissions),
  };
  return { ref, observed, patterns, evidence: source_permissions };
}

function configuredIndex(index: Index) {
  let config: ReturnType<typeof datasetConfiguration>;
  try {
    config = datasetConfiguration();
  } catch {
    return null;
  }
  if (
    config.enabled !== "true" ||
    !index.embeddingServedId ||
    index.embeddingServedId.trim() !== index.embeddingServedId ||
    index.embeddingServedId.length > 200 ||
    index.embeddingServedId !== config.embeddingModel ||
    !Number.isSafeInteger(index.dimensions) ||
    index.dimensions < 1 ||
    index.dimensions > 10000 ||
    config.maxAiCalls < 1
  )
    return null;
  return {
    embeddingModel: index.embeddingServedId,
    dimensions: index.dimensions,
    callLimit: config.maxAiCalls,
  };
}

export function createSocialDatasetGeneration(index: Index) {
  return {
    async canRetrieve(
      tx: AppTx,
      access: Access,
      selection: SocialSelection,
      exclusions: string[] = [],
    ) {
      if (access.permission !== "generate") return false;
      const config = configuredIndex(index);
      if (!config) return false;
      const workspaceId = await boundWorkspace(tx, access);
      return socialRetrievalAvailable(queryInTransaction(tx), {
        workspaceId,
        platform: selection.platform,
        exclusions,
        ...config,
      });
    },

    // Called after the worker's authorized embedding step. The final allowed
    // call may already have consumed the remaining allowance.
    async rank(
      tx: AppTx,
      access: SocialDispatchAccess,
      platform: Platform,
      input: {
        query: string;
        vector: number[];
        servedModelId: string;
        exclusions?: string[];
      },
    ) {
      const config = configuredIndex(index);
      if (
        access.permission !== "generate" ||
        !config ||
        input.servedModelId !== config.embeddingModel ||
        input.vector.length !== config.dimensions
      )
        throw new SocialPostError("MODEL_POLICY_UNAVAILABLE", 503);
      const workspaceId = await boundWorkspace(tx, access);
      const rows = await rankSocialGenerationExamples(queryInTransaction(tx), {
        workspaceId,
        platform,
        query: input.query,
        exclusions: input.exclusions,
        vector: input.vector,
        embeddingModel: config.embeddingModel,
        dimensions: config.dimensions,
      });
      if (rows.length < 2)
        throw new SocialPostError("INSUFFICIENT_EXAMPLES", 422);
      return rows.map(({ row, score }) => ({ ...candidate(row), score }));
    },

    // Eligibility rechecks on already-saved content never need a new model call.
    async reload(
      tx: AppTx,
      access: Access,
      platform: Platform,
      refs: readonly Ref[],
    ) {
      if (
        access.permission === "manage_grants" ||
        refs.length === 0 ||
        refs.length > 10 ||
        new Set(refs.map((ref) => ref.id)).size !== refs.length
      )
        throw new SocialPostError("SOURCE_QUARANTINED");
      const workspaceId = await boundWorkspace(tx, access);
      const current = await loadGenerationExamples(
        queryInTransaction(tx),
        {
          workspaceId,
          platform,
          postIds: refs.map((ref) => ref.id),
        },
        { social: true },
      );
      const candidates = current.map(candidate);
      return refs.map((ref) => {
        const item = candidates.find((c) => c.ref.id === ref.id);
        if (!item || !sameRef(ref, item.ref))
          throw new SocialPostError("SOURCE_QUARANTINED");
        return item;
      });
    },
  };
}
