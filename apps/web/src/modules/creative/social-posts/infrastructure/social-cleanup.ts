import "server-only";
import { type SQL, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { SocialPostError } from "../domain/contracts";

// Preserve only the metadata used to verify a prior financial effect. A
// completed operation must retain its 0060 result shape, even after erasure.
const redacted = sql`CASE
  WHEN result IS NULL OR state->>'phase'<>'completed' THEN NULL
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

  await retireSet(tx, workspaceId, setId, action === "archive");
}

function ids(values: string[]) {
  return sql`SELECT jsonb_array_elements_text(${JSON.stringify(values)}::jsonb)`;
}

// Binding and receipt rows, request hashes, state and observations are also
// needed by delayed settlement. None of those fields is a source of draft text.
async function retireWork(
  tx: AppTx,
  workspaceId: string,
  filter: SQL,
  setId?: string,
  archive = false,
) {
  const affected = sql`SELECT w.workspace_id,w.actor_id,w.operation_id FROM creative_social_operation_work w
    WHERE w.workspace_id=${workspaceId} AND (${filter})
    UNION SELECT workspace_id,actor_id,operation_id FROM creative_social_text_operations
    WHERE workspace_id=${workspaceId} AND set_id=${setId ?? null}`;
  const operation = sql`(o.workspace_id,o.actor_id,o.operation_id) IN (${affected})`;
  const jobs = await tx.execute<{
    phase: string;
  }>(sql`SELECT state->>'phase' AS phase FROM creative_social_text_operations o
    WHERE ${operation} ORDER BY actor_id,operation_id FOR UPDATE`);
  if (
    jobs.some((job) =>
      ["queued", "generating", "validating"].includes(job.phase),
    )
  )
    throw new SocialPostError("OPERATION_ACTIVE");
  if (archive) return;
  await tx.execute(sql`UPDATE creative_social_replay_tombstones t SET erased=true
    WHERE NOT t.erased AND (t.workspace_id,t.actor_id,t.operation_id) IN (${affected})`);
  await tx.execute(
    sql`UPDATE creative_social_text_operations o SET result=${redacted} WHERE ${operation}`,
  );
  await tx.execute(sql`DELETE FROM creative_social_operation_work w
    WHERE (w.workspace_id,w.actor_id,w.operation_id) IN (${affected})`);
}

// Contexts form a tree. A surviving revision, quote or sibling branch keeps
// its entire lineage. Revisit temporary references after they expire. A
// different preparation for the same brief is outside this tree.
async function sweepContexts(
  tx: AppTx,
  workspaceId: string,
  targets: string[],
) {
  if (!targets.length) return;
  const removable = await tx.execute<{
    context_id: string;
  }>(sql`WITH RECURSIVE ancestors AS (
    SELECT context_id,parent_id FROM creative_social_contexts WHERE workspace_id=${workspaceId} AND context_id IN (${ids(targets)})
    UNION SELECT c.context_id,c.parent_id FROM creative_social_contexts c JOIN ancestors a ON c.context_id=a.parent_id
      WHERE c.workspace_id=${workspaceId}
  ), family AS (
    SELECT context_id,parent_id FROM ancestors
    UNION SELECT c.context_id,c.parent_id FROM creative_social_contexts c JOIN family f ON c.parent_id=f.context_id
      WHERE c.workspace_id=${workspaceId}
  ), live AS (
    SELECT f.* FROM family f
    WHERE EXISTS(SELECT 1 FROM creative_social_revisions WHERE workspace_id=${workspaceId} AND context_id=f.context_id)
    UNION SELECT f.* FROM family f JOIN live l ON f.context_id=l.parent_id
  ), temporary AS (
    SELECT f.* FROM family f JOIN creative_social_contexts c ON c.workspace_id=${workspaceId} AND c.context_id=f.context_id
    WHERE (f.context_id NOT IN (SELECT context_id FROM ancestors) AND
      (c.admission_until>now() OR c.stage='preview' AND c.created_at>now()-interval '30 minutes'))
    OR EXISTS(SELECT 1 FROM creative_social_operation_work w
      JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id)
      LEFT JOIN creative_social_text_operations o USING(workspace_id,actor_id,operation_id)
      LEFT JOIN billing_quotes q ON q.id=b.quote_id AND q.workspace_id=b.workspace_id::text AND q.actor_id=b.actor_id::text
      WHERE w.workspace_id=${workspaceId} AND w.context_id=f.context_id AND
      w.work->>'purpose' NOT IN ('prepare','recovery_prepare') AND (
        o.state->>'phase' IN ('queued','generating','validating') OR
        (o.operation_id IS NULL AND q.accepted_operation_id IS NULL AND q.expires_at>now() AND c.admission_until>now())))
  ), kept AS (
    SELECT * FROM temporary
    UNION SELECT f.* FROM family f JOIN kept k ON f.context_id=k.parent_id
  ), deferred AS (
    INSERT INTO creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
    SELECT ${workspaceId},'orphan_context',context_id,now()+interval '30 minutes' FROM temporary
    WHERE context_id NOT IN (SELECT context_id FROM live) ON CONFLICT DO NOTHING
  )
  SELECT context_id FROM family EXCEPT SELECT context_id FROM live EXCEPT SELECT context_id FROM kept`);
  if (!removable.length) return;
  const contexts = ids(removable.map((row) => row.context_id));
  await retireWork(tx, workspaceId, sql`w.context_id IN (${contexts})`);
  await tx.execute(sql`UPDATE creative_social_replay_tombstones t SET erased=true FROM creative_social_contexts c
    WHERE c.workspace_id=${workspaceId} AND c.stage='confirmed' AND c.context_id IN (${contexts})
      AND NOT t.erased AND (t.workspace_id,t.actor_id,t.operation_id)=(c.workspace_id,c.actor_id,c.context_id)`);
  const briefs = await tx.execute<{
    brief_id: string;
    version: number;
  }>(sql`WITH removed AS (
    DELETE FROM creative_social_contexts WHERE workspace_id=${workspaceId} AND context_id IN (${contexts})
    RETURNING workspace_id,brief_id,brief_revision)
    SELECT r.brief_id,max(v.head_version) AS version FROM removed r JOIN creative_social_brief_versions v
      ON (v.workspace_id,v.brief_id,v.revision)=(r.workspace_id,r.brief_id,r.brief_revision) GROUP BY r.brief_id`);
  // A newer, independently edited head may already exist. Never roll it back
  // and never remove the head used to recover a surviving set.
  for (const { brief_id, version } of briefs) {
    // If an older branch still needs this head, remember this specific
    // version for the next sweep. New edits must never inherit this marker.
    await tx.execute(sql`INSERT INTO creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
      SELECT workspace_id,'retired_brief_head',jsonb_build_array(brief_id,revision)::text,'infinity'
      FROM creative_social_brief_versions WHERE workspace_id=${workspaceId} AND brief_id=${brief_id}
        AND is_head AND head_version<=${version} ON CONFLICT DO NOTHING`);
    await tx.execute(sql`WITH removed AS (
      DELETE FROM creative_social_brief_versions v WHERE workspace_id=${workspaceId} AND brief_id=${brief_id}
        AND (head_version<=${version} OR EXISTS (
          SELECT 1 FROM creative_social_cleanup q WHERE q.workspace_id=v.workspace_id
          AND q.resource_type='retired_brief_head' AND q.resource_id=jsonb_build_array(v.brief_id,v.revision)::text))
        AND NOT EXISTS(SELECT 1 FROM creative_social_contexts c WHERE c.workspace_id=v.workspace_id AND c.brief_id=v.brief_id
          AND (v.is_head OR c.brief_revision=v.revision))
        AND NOT EXISTS(SELECT 1 FROM creative_social_draft_sets d WHERE d.workspace_id=v.workspace_id AND d.brief_id=v.brief_id
          AND (v.is_head OR d.brief_revision=v.revision))
        RETURNING workspace_id,actor_id,brief_id,revision),
      forgotten AS (
        DELETE FROM creative_social_cleanup q USING removed r WHERE q.workspace_id=r.workspace_id
        AND q.resource_type='retired_brief_head' AND q.resource_id=jsonb_build_array(r.brief_id,r.revision)::text)
      UPDATE creative_social_replay_tombstones t SET erased=true FROM removed r WHERE NOT t.erased
        AND (t.workspace_id,t.actor_id,t.operation_id)=(r.workspace_id,r.actor_id,r.revision)`);
    await tx.execute(sql`DELETE FROM creative_social_briefs b WHERE b.workspace_id=${workspaceId} AND b.brief_id=${brief_id}
      AND NOT EXISTS(SELECT 1 FROM creative_social_brief_versions v WHERE v.workspace_id=b.workspace_id AND v.brief_id=b.brief_id)
      AND NOT EXISTS(SELECT 1 FROM brand_social_attestations a WHERE a.workspace_id=b.workspace_id AND a.brief_id=b.brief_id)`);
  }
}

async function retireSet(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  archive: boolean,
) {
  const revisions = sql`SELECT revision_id FROM creative_social_revisions WHERE workspace_id=${workspaceId} AND set_id=${setId}`;
  await retireWork(
    tx,
    workspaceId,
    sql`w.work->>'setId'=${setId} OR w.work#>>'{current,setId}'=${setId} OR
      w.work->>'revisionId' IN (${revisions})`,
    setId,
    archive,
  );
  if (archive) {
    await tx.execute(sql`UPDATE creative_social_draft_sets SET archived_at=coalesce(archived_at,now())
      WHERE workspace_id=${workspaceId} AND set_id=${setId}`);
    return;
  }
  const targets = await tx.execute<{
    context_id: string;
  }>(sql`SELECT context_id FROM creative_social_revisions
    WHERE workspace_id=${workspaceId} AND set_id=${setId}
    UNION SELECT context_id FROM creative_social_contexts WHERE workspace_id=${workspaceId}
    AND "use"='revision_recovery' AND evidence#>>'{target,revisionId}' IN (${revisions})`);
  await tx.execute(
    sql`DELETE FROM creative_social_acceptances WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  await tx.execute(
    sql`DELETE FROM creative_social_validations WHERE workspace_id=${workspaceId} AND revision_id IN (${revisions})`,
  );
  await tx.execute(
    sql`DELETE FROM creative_social_selections WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  await tx.execute(
    sql`DELETE FROM creative_social_revisions WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  await tx.execute(
    sql`DELETE FROM creative_social_draft_sets WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
  );
  await sweepContexts(
    tx,
    workspaceId,
    targets.map((row) => row.context_id),
  );
}

type SourceJob = {
  workspace_id: string;
  resource_type: "dataset_context" | "dataset_candidates" | "orphan_context";
  resource_id: string;
};

async function purgeSource(
  tx: AppTx,
  { workspace_id: workspaceId, resource_type, resource_id }: SourceJob,
) {
  if (resource_type === "orphan_context")
    return sweepContexts(tx, workspaceId, [resource_id]);
  if (resource_type === "dataset_candidates") {
    // A candidate need not have been selected. Its presence alone does not
    // authorize erasure of the resulting draft or its reviewed examples.
    await retireWork(
      tx,
      workspaceId,
      sql`w.context_id=${resource_id} AND w.work->>'purpose' IN ('prepare','recovery_prepare')`,
    );
    await sweepContexts(tx, workspaceId, [resource_id]);
    return;
  }
  const affected = await tx.execute<{
    context_id: string;
  }>(sql`WITH RECURSIVE affected AS (
    SELECT context_id FROM creative_social_contexts WHERE workspace_id=${workspaceId} AND context_id=${resource_id}
    UNION SELECT c.context_id FROM creative_social_contexts c JOIN affected a ON a.context_id=c.parent_id
    WHERE c.workspace_id=${workspaceId}
  ) SELECT context_id FROM affected`);
  if (!affected.length) return;
  const targets = affected.map((row) => row.context_id);
  const sets = await tx.execute<{
    set_id: string;
  }>(sql`SELECT set_id FROM creative_social_draft_sets WHERE workspace_id=${workspaceId}
    AND set_id IN (SELECT set_id FROM creative_social_revisions WHERE workspace_id=${workspaceId} AND context_id IN (${ids(targets)}))
    ORDER BY set_id FOR UPDATE`);
  for (const set of sets) await retireSet(tx, workspaceId, set.set_id, false);
  await retireWork(tx, workspaceId, sql`w.context_id IN (${ids(targets)})`);
  await sweepContexts(tx, workspaceId, targets);
}

// A restore must replay deletion records and reapply tombstones before
// exposing a backup. This worker never recreates a grant, binding or source.
async function drainSourceQueue(tx: AppTx, limit: number) {
  // During an upgrade 0060 may be installed before the 0061 queue.
  const [schema] = await tx.execute<{ installed: boolean }>(
    sql`SELECT to_regclass('creative_social_cleanup') IS NOT NULL AS installed`,
  );
  if (!schema.installed) return 0;
  const jobs =
    await tx.execute<SourceJob>(sql`SELECT q.workspace_id,q.resource_type,q.resource_id
    FROM creative_social_cleanup q JOIN identity_workspaces w ON w.id=q.workspace_id
    WHERE q.resource_type IN ('dataset_context','dataset_candidates','orphan_context') AND q.purge_at<=now()
    ORDER BY q.purge_at,q.workspace_id,q.resource_type,q.resource_id LIMIT ${limit} FOR UPDATE OF w,q SKIP LOCKED`);
  let done = 0;
  for (const job of jobs) {
    const match = sql`workspace_id=${job.workspace_id} AND resource_type=${job.resource_type} AND resource_id=${job.resource_id}`;
    try {
      await tx.transaction(async (inner) => {
        await inner.execute(
          sql`DELETE FROM creative_social_cleanup WHERE ${match}`,
        );
        await purgeSource(inner, job);
      });
      done++;
    } catch (error) {
      if (
        !(error instanceof SocialPostError && error.code === "OPERATION_ACTIVE")
      )
        throw error;
      await tx.execute(
        sql`UPDATE creative_social_cleanup SET purge_at=clock_timestamp()+interval '30 seconds' WHERE ${match}`,
      );
    }
  }
  return done;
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
      OR (state->>'phase'<>'completed' AND
         (state->>'deadline')::bigint < extract(epoch FROM now()-interval '23 hours')*1000))
    ORDER BY (state->>'deadline')::bigint NULLS FIRST,workspace_id,actor_id,operation_id LIMIT ${limit} FOR UPDATE SKIP LOCKED
  ) UPDATE creative_social_text_operations o SET result=NULL FROM due
    WHERE (o.workspace_id,o.actor_id,o.operation_id)=(due.workspace_id,due.actor_id,due.operation_id)
    RETURNING o.operation_id`);
  return rows.length + (await drainSourceQueue(tx, limit));
}
