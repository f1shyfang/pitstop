import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { SocialPostError } from "../domain/contracts";

// Preserve only the metadata used to verify a prior financial effect. A
// completed operation must retain its 0060 result shape, even after erasure.
const redacted = sql`CASE
  WHEN result IS NULL THEN NULL
  WHEN result ? 'variants' THEN jsonb_build_object('variants',(
    SELECT jsonb_agg(jsonb_build_object('revisionId',v->'revisionId','validation',
      jsonb_build_object('signature',v#>'{validation,signature}','findings',
        CASE WHEN jsonb_array_length(v#>'{validation,findings}')>0 THEN '[{}]'::jsonb ELSE '[]'::jsonb END)))
    FROM jsonb_array_elements(result->'variants') v))
  WHEN result ? 'validation' THEN jsonb_build_object('validation',jsonb_build_object(
    'signature',result#>'{validation,signature}','findings',
    CASE WHEN jsonb_array_length(result#>'{validation,findings}')>0 THEN '[{}]'::jsonb ELSE '[]'::jsonb END))
  WHEN result ? 'preparation' THEN jsonb_build_object('preparation',jsonb_build_object(
    'conflictsCompleted',result#>'{preparation,conflictsCompleted}',
    'relevanceCompleted',result#>'{preparation,relevanceCompleted}',
    'conflicts','[]'::jsonb,'relevance','[]'::jsonb))
  ELSE NULL END`;

export async function retireSocialSet(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  expectedVersion: number,
  action: "archive" | "erase",
) {
  const [set] = await tx.execute(sql`SELECT 1 FROM creative_social_draft_sets
    WHERE workspace_id=${workspaceId} AND set_id=${setId} FOR UPDATE`);
  if (!set) throw new SocialPostError("NOT_FOUND", 404);
  const [selection] = await tx.execute<{
    version: number;
  }>(sql`SELECT version FROM creative_social_selections
     WHERE workspace_id=${workspaceId} AND set_id=${setId} ORDER BY version DESC LIMIT 1 FOR UPDATE`);
  if (selection?.version !== expectedVersion)
    throw new SocialPostError("SELECTION_CONFLICT");

  // Include quotes not yet enqueued, historical preparations, and individual
  // validations. No cross-set or cross-tenant deletion through shared briefs.
  const affected = sql`SELECT w.workspace_id,w.actor_id,w.operation_id FROM creative_social_operation_work w
    WHERE w.workspace_id=${workspaceId} AND
      (w.work->>'setId'=${setId} OR w.work#>>'{current,setId}'=${setId} OR
      w.work->>'revisionId' IN (SELECT revision_id FROM creative_social_revisions
        WHERE workspace_id=${workspaceId} AND set_id=${setId}))`;
  const jobs = await tx.execute<{
    phase: string;
  }>(sql`SELECT state->>'phase' AS phase FROM creative_social_text_operations o
    WHERE o.workspace_id=${workspaceId} AND (o.set_id=${setId} OR (o.workspace_id,o.actor_id,o.operation_id) IN (${affected}))
    ORDER BY actor_id,operation_id FOR UPDATE`);
  if (
    jobs.some((j) => ["queued", "generating", "validating"].includes(j.phase))
  )
    throw new SocialPostError("OPERATION_ACTIVE");
  await tx.execute(sql`UPDATE creative_social_draft_sets SET archived_at=coalesce(archived_at,now())
    WHERE workspace_id=${workspaceId} AND set_id=${setId}`);
  if (action === "archive") return;
  await tx.execute(sql`UPDATE creative_social_replay_tombstones t SET erased=true
    WHERE NOT t.erased AND (t.workspace_id,t.actor_id,t.operation_id) IN (${affected})`);
  await tx.execute(sql`UPDATE creative_social_text_operations o SET result=${redacted}
    WHERE o.workspace_id=${workspaceId} AND (o.set_id=${setId} OR (o.workspace_id,o.actor_id,o.operation_id) IN (${affected}))`);
  await tx.execute(sql`DELETE FROM creative_social_operation_work w
    WHERE (w.workspace_id,w.actor_id,w.operation_id) IN (${affected})`);
  await tx.execute(
    sql`DELETE FROM creative_social_acceptances WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  await tx.execute(sql`DELETE FROM creative_social_validations WHERE workspace_id=${workspaceId} AND revision_id IN
    (SELECT revision_id FROM creative_social_revisions WHERE workspace_id=${workspaceId} AND set_id=${setId})`);
  await tx.execute(
    sql`DELETE FROM creative_social_selections WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  const erased = await tx.execute<{
    revision_id: string;
  }>(sql`DELETE FROM creative_social_revisions
    WHERE workspace_id=${workspaceId} AND set_id=${setId} RETURNING revision_id`);
  if (erased.length)
    await tx.execute(sql`DELETE FROM creative_social_contexts
    WHERE workspace_id=${workspaceId} AND "use"='revision_recovery'
    AND evidence#>>'{target,revisionId}' IN (${sql.join(
      erased.map((row) => sql`${row.revision_id}`),
      sql`,`,
    )})`);
  await tx.execute(
    sql`DELETE FROM creative_social_draft_sets WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
}

// Called by the service even while rollout is disabled. Terminal diagnostic
// fragments can go immediately; ambiguous submissions retain their proof.
export async function purgeSocialPartials(
  tx: AppTx,
  service: ServiceCapability,
  limit = 50,
) {
  assertServiceCapability(service, "creative.jobs.run");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500)
    throw new SocialPostError("INVALID_LIMIT", 400);
  const rows = await tx.execute(sql`WITH due AS (
    SELECT workspace_id,actor_id,operation_id FROM creative_social_text_operations
    WHERE result IS NOT NULL AND (state->>'phase' IN ('failed','expired','cancelled')
      OR (state->>'phase'='reconciliation_pending' AND
         (state->>'deadline')::bigint < extract(epoch FROM now()-interval '23 hours')*1000))
    ORDER BY workspace_id,actor_id,operation_id LIMIT ${limit} FOR UPDATE SKIP LOCKED
  ) UPDATE creative_social_text_operations o SET result=NULL FROM due
    WHERE (o.workspace_id,o.actor_id,o.operation_id)=(due.workspace_id,due.actor_id,due.operation_id)
    RETURNING o.operation_id`);
  return rows.length;
}
