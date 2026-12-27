import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { loadSocialBrand } from "@/modules/brand/infrastructure/social-generation-evidence";
import { socialIdentity } from "@/modules/identity/application/social-access";
import {
  assertFactValidity,
  assertLive,
  canonical,
  hash,
  textHash,
  uniqueIds,
} from "../domain/context";
import {
  type Context,
  type ContextInput,
  type Example,
  type LiveContext,
  SocialPostError,
} from "../domain/contracts";
import {
  type SocialModelPins,
  socialModelIdentity,
} from "../domain/model-identity";
import type { InputBudgeter, ModelManifest } from "../infrastructure/ai";
import { loadRevision } from "../infrastructure/revision-repository";
import {
  loadBrief,
  loadContext,
  loadOperationSource,
  type PreparationInput,
  type PreviewInput,
} from "../infrastructure/source-repository";
import {
  type SocialAccess,
  type SocialDispatchAccess,
  type SocialOperationId,
  socialStageBudget,
} from "./ports";

type Access = SocialAccess | SocialDispatchAccess;
type Input = Context | PreviewInput | PreparationInput;
export interface SocialRetrieval {
  assertExamples(
    tx: AppTx,
    access: Access,
    brief: ContextInput["brief"],
    examples: readonly Omit<Example, "relevant">[],
  ): Promise<void>;
}
export type SourcePolicy = {
  manifest: ModelManifest;
  pins?: SocialModelPins;
  inputBudgeter?: InputBudgeter;
  policyVersion: string;
  stagePlanVersion: string;
  retrieval?: SocialRetrieval;
};
function stale(): never {
  throw new SocialPostError("CONTEXT_STALE");
}
function forbidden(): never {
  throw new SocialPostError("FORBIDDEN", 403);
}
function same(left: unknown, right: unknown) {
  if (canonical(left) !== canonical(right)) stale();
}
export async function currentAccess(
  tx: AppTx,
  access: SocialAccess,
  generate: boolean,
) {
  if (
    access.permission === "manage_grants" ||
    (generate && access.permission !== "generate")
  )
    forbidden();
  // Paid work and revision writes expose source content. Each needs an
  // independent read grant, checked under the same live Identity guard.
  const current = await socialIdentity.authorize(tx, access, access.permission);
  if (access.permission !== "read")
    await socialIdentity.authorize(tx, current, "read");
  if (
    current.datasetWorkspaceId !== access.datasetWorkspaceId ||
    current.bindingVersion !== access.bindingVersion ||
    current.membershipVersion !== access.membershipVersion
  )
    stale();
  return current;
}
export function principal(access: Access) {
  return {
    workspaceId: access.workspaceId,
    actorId: "actor" in access ? access.actor.userId : access.actorId,
  };
}
// The original deployment policy alphabet excludes "@". Only the stored,
// signed context selects the request format. A v2 deployment can still
// verify its own legacy keys, never the reverse or a different policy.
const marker = "v2@";
export function matchesSourcePolicy(stored: string, current: string) {
  const v2 = stored.startsWith(marker);
  const policy = v2 ? stored.slice(marker.length) : stored;
  return (
    /^[\w./:-]{1,200}$/.test(policy) &&
    (stored === current || (!v2 && marker + stored === current))
  );
}
export function sourceVersions(access: Access, policy: SourcePolicy) {
  return {
    bindingVersion: String(access.bindingVersion),
    policyVersion: policy.policyVersion,
    stagePlanVersion: policy.stagePlanVersion,
    modelManifestVersion: policy.manifest.version,
  };
}

// Read the entire guarded Brand set before examples and Creative rows.
// A missing source is never interpreted as an empty permitted set.
export async function guardedLive(
  tx: AppTx,
  access: Access,
  input: Input,
  policy: SourcePolicy,
  now: number,
  admission: boolean,
  {
    operationId,
    candidates,
    revisionId,
  }: {
    operationId?: string;
    candidates?: readonly Omit<Example, "relevant">[];
    revisionId?: string;
  } = {},
): Promise<LiveContext> {
  const { workspaceId } = access;
  const { brief, mode } = input;
  if (
    workspaceId !== brief.workspaceId ||
    !uniqueIds(input.exclusions) ||
    input.briefProcessing !== "allowed"
  )
    forbidden();
  if (admission && input.use !== "generation")
    throw new SocialPostError("CONTEXT_USE_MISMATCH");
  const versions = sourceVersions(access, policy);
  // A saved revision keeps its original validation manifest until a required
  // policy change. Never apply this exception to a paid command or preview.
  const historical =
    revisionId &&
    !operationId &&
    !admission &&
    "signature" in input &&
    (access.permission === "read" || access.permission === "write");
  if (
    input.bindingVersion !== versions.bindingVersion ||
    !matchesSourcePolicy(input.policyVersion, versions.policyVersion) ||
    (!historical &&
      input.modelManifestVersion !== versions.modelManifestVersion) ||
    input.stagePlanVersion !== versions.stagePlanVersion
  )
    stale();
  const current = await loadSocialBrand(
    tx,
    principal(access),
    brief,
    mode,
    operationId,
  );
  same(input.facts, current.facts);
  same(input.rules, current.rules);
  if (input.mandatoryRuleFingerprint !== current.live.mandatoryRuleFingerprint)
    stale();
  assertFactValidity(input.facts, now);
  const examples =
    "candidates" in input
      ? input.candidates
      : input.examples.map(({ relevant: _r, ...e }) => e);
  if (mode === "brand_only" && examples.length) stale();
  if (mode === "rag") {
    if (!policy.retrieval)
      throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
    if ("candidates" in input && input.use === "generation") {
      if (examples.length) stale();
      if (candidates)
        await policy.retrieval.assertExamples(tx, access, brief, candidates);
    } else {
      if (examples.length < 2 || examples.length > 5) stale();
      await policy.retrieval.assertExamples(tx, access, brief, examples);
    }
  }
  const head = await loadBrief(tx, workspaceId, brief.id, true);
  if (input.use === "generation" && (admission || !("signature" in input)))
    same(head, brief);
  const live = {
    ...current.live,
    briefRevision: head.revision,
    briefHeadVersion: head.headVersion,
    bindingVersion: versions.bindingVersion,
    requiredPolicyVersion: input.policyVersion,
    examples: examples.map(({ ref }) => ({
      ref,
      permitted: true,
      eligible: true,
    })),
    lineageQuarantined: false,
  };
  if ("signature" in input) assertLive(input, live, now, admission);
  if (historical && revisionId) {
    const { revision } = await loadRevision(tx, workspaceId, revisionId, true);
    same(revision.context, input);
  }
  return live;
}

// Bind recovery to the original text before adoption. Afterwards, prove that
// the current head descends from the exact adoption of that frozen target.
export async function recoveryTarget(
  tx: AppTx,
  input: Input,
  live: LiveContext,
  revisionId?: string,
) {
  const target = input.target;
  if (input.use !== "revision_recovery" || !target)
    throw new SocialPostError("CONTEXT_USE_MISMATCH");
  const { workspaceId } = live;
  const current = await loadRevision(
    tx,
    workspaceId,
    revisionId ?? target.revisionId,
    true,
  );
  const { revision, selection } = current;
  if (revision.variantId !== target.variantId) stale();
  if (revisionId && revisionId !== target.revisionId) {
    same(revision.context, input);
    const [proof] = await tx.execute(sql`
   WITH RECURSIVE lineage AS (
    SELECT revision_id,parent_id,origin,body FROM creative_social_revisions
     WHERE workspace_id=${workspaceId} AND revision_id=${revisionId} AND context_id=${input.id}
    UNION
    SELECT r.revision_id,r.parent_id,r.origin,r.body FROM creative_social_revisions r
    JOIN lineage l ON r.revision_id=l.parent_id WHERE r.workspace_id=${workspaceId} AND r.context_id=${input.id}
   )
   SELECT p.body FROM lineage l JOIN creative_social_revisions p ON p.revision_id=l.parent_id
   WHERE p.workspace_id=${workspaceId} AND p.revision_id=${target.revisionId}
    AND l.origin='context_adoption' AND p.body=l.body`);
    if (
      !proof ||
      typeof proof.body !== "string" ||
      textHash(proof.body) !== target.textHash
    )
      stale();
    return current;
  }
  if (
    target.textHash !== textHash(revision.body) ||
    selection.version !== target.selectionVersion
  )
    stale();
  const old = revision.context;
  same(old.brief, input.brief);
  same(old.exclusions, input.exclusions);
  if (old.mode !== input.mode || old.bindingVersion !== input.bindingVersion)
    stale();
  const strip = (e: Example) => {
    const { relevant: _r, ...rest } = e;
    return rest;
  };
  same(
    old.examples.map(strip),
    "candidates" in input ? input.candidates : input.examples.map(strip),
  );
  // The profile guard also fences the append-only owner decision history.
  // A later approval cannot clear an intervening denial or missing source.
  const history: { id: string; start: number; end: number }[] = [];
  for (const [refs, states] of [
    [old.facts, live.facts],
    [old.rules, live.rules],
  ] as const) {
    for (const { ref } of refs) {
      const currentRef = states.find(
        (s) => s.ref.id === ref.id && s.permitted,
      )?.ref;
      if (!currentRef) throw new SocialPostError("SOURCE_QUARANTINED");
      const start = Number(ref.permissionVersion),
        end = Number(currentRef.permissionVersion);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 1 ||
        end < start
      )
        stale();
      if (start !== end) history.push({ id: ref.id, start, end });
      else same(currentRef, ref);
    }
  }
  if (history.length) {
    const { brandId, productId, speakerId } = old.brief.subject;
    const [lost] = await tx.execute(sql`
    SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(history)}::text::jsonb)
      AS source(id text, "start" int, "end" int)
    WHERE (SELECT count(*) FROM brand_social_attestations a
     WHERE a.workspace_id=${workspaceId} AND a.profile_id=${brandId} AND a.source_id=source.id
       AND a.platform=${old.brief.platform} AND a.brief_id IS NULL
       AND a.product_id IS NOT DISTINCT FROM ${productId}::uuid
       AND a.speaker_id IS NOT DISTINCT FROM ${speakerId}::text
       AND a.permission_version BETWEEN source."start" AND source."end"
       AND a.status='confirmed' AND a.processing='allowed' AND a.public_output='allowed'
    ) <> source."end" - source."start" + 1 LIMIT 1`);
    if (lost) throw new SocialPostError("SOURCE_QUARANTINED");
  }
  return current;
}

export async function authorizeSocialContext(
  tx: AppTx,
  access: SocialAccess,
  context: Context | PreviewInput,
  now = Date.now(),
  admission = false,
  policy: SourcePolicy,
  revisionId?: string,
) {
  const current = await currentAccess(tx, access, admission);
  const live = await guardedLive(tx, current, context, policy, now, admission, {
    revisionId,
  });
  const saved = await loadContext(tx, current.workspaceId, context.id, true);
  if (
    saved.stage !== ("signature" in context ? "confirmed" : "preview") ||
    ((admission || saved.stage === "preview") &&
      saved.actorId !== current.actor.userId)
  )
    forbidden();
  same(saved.context, context);
  if (context.use === "revision_recovery")
    await recoveryTarget(tx, context, live, revisionId);
  return live;
}

async function checkedOperation(
  tx: AppTx,
  access: Access,
  id: SocialOperationId,
  policy: SourcePolicy,
) {
  const { workspaceId, actorId, operationId } = id;
  if (
    access.workspaceId !== workspaceId ||
    principal(access).actorId !== actorId ||
    (!("actor" in access) && access.operationId !== operationId)
  )
    forbidden();
  // Workers arrive under authorizeDispatch's current service guard. Never
  // manufacture a session from an initiator ID.
  if ("actor" in access) await currentAccess(tx, access, false);
  if (access.permission !== "read" && access.permission !== "generate")
    forbidden();
  const initial = await loadOperationSource(tx, id);
  const { binding, work, context } = initial;
  if (
    binding.bindingVersion !== access.bindingVersion ||
    binding.membershipVersion !== access.membershipVersion ||
    binding.datasetWorkspaceId !== access.datasetWorkspaceId
  )
    stale();
  const [grant] = await tx.execute(sql`SELECT 1 FROM identity_memberships m
 JOIN creative_social_permissions p ON p.workspace_id=m.workspace_id AND p.actor_id=m.user_id
 WHERE m.workspace_id=${workspaceId} AND m.id=${binding.membershipId} AND m.user_id=${actorId}
 AND p.clerk_user_id=${binding.clerkUserId} AND p.version=${binding.permissionVersion}
 AND p.can_read ${access.permission === "generate" ? sql`AND p.can_generate` : sql``} FOR SHARE OF m,p`);
  if (!grant) forbidden();
  const signature = "signature" in context ? context.signature : hash(context);
  if (
    binding.inputHash !==
    hash({
      workspaceId,
      actorId,
      operationId,
      contextId: context.id,
      purpose: work.purpose,
      use: context.use,
      target: context.target,
      signature,
      work,
      manifest: context.policyVersion.startsWith(marker)
        ? socialModelIdentity(policy.manifest, context.mode, policy.pins)
        : policy.manifest,
      plan: socialStageBudget(work.purpose, context.mode),
    })
  )
    stale();
  return initial;
}

async function lockOperation(
  tx: AppTx,
  id: SocialOperationId,
  initial: Awaited<ReturnType<typeof loadOperationSource>>,
) {
  const locked = await loadOperationSource(tx, id, true);
  same(locked.work, initial.work);
  same(locked.context, initial.context);
  const { createdAt: _created, ...after } = locked.binding;
  const { createdAt: _initial, ...before } = initial.binding;
  same(after, before);
  return locked;
}

// Status only. A later edit can replace a generated head. Verify the original
// publication under the set guard and return locators only. The caller must
// resolve current heads in this transaction and never cross contexts.
export async function authorizeRunStatus(
  tx: AppTx,
  access: SocialAccess,
  id: SocialOperationId,
  policy: SourcePolicy,
) {
  const initial = await checkedOperation(tx, access, id, policy);
  const { binding, context, work } = initial;
  if (
    !binding.reservationId ||
    !("signature" in context) ||
    context.use !== "generation" ||
    (work.purpose !== "refine" && work.purpose !== "full")
  )
    stale();
  await guardedLive(tx, access, context, policy, Date.now(), false, {
    operationId: id.operationId,
  });
  const locked = await lockOperation(tx, id, initial);
  return runLocators(tx, locked, false);
}

async function runLocators(
  tx: AppTx,
  { binding, work }: Awaited<ReturnType<typeof loadOperationSource>>,
  requireHead: boolean,
) {
  if (work.purpose !== "refine" && work.purpose !== "full") stale();
  const {
    workspaceId,
    actorId,
    operationId,
    contextId,
    inputHash,
    purpose,
    use,
    target,
  } = binding;
  const { setId } = work;
  const request = { operationId, contextId, inputHash, purpose, use, target };
  const slots = work.purpose === "refine" ? [work.refinement.slot] : [1, 2, 3];
  const parent =
    work.purpose === "refine"
      ? sql`r.parent_id=${work.revisionId} AND r.variant_id=${work.variantId}
      AND EXISTS (SELECT 1 FROM creative_social_revisions p
        WHERE p.workspace_id=r.workspace_id AND p.revision_id=r.parent_id
        AND p.context_id=r.context_id AND p.body=${work.refinement.parentText})`
      : sql`r.parent_id IS NULL`;
  const variants = await tx.execute<{ revisionId: string; slot: number }>(sql`
    SELECT r.revision_id AS "revisionId", (v->>'slot')::int AS slot
    FROM creative_social_text_operations j
    JOIN creative_social_draft_sets d USING (workspace_id, set_id)
    CROSS JOIN LATERAL jsonb_array_elements(j.result->'variants') v
    JOIN creative_social_revisions r ON r.workspace_id=j.workspace_id
      AND r.revision_id=v->>'revisionId' AND r.body=v->>'text'
      AND r.set_id=j.set_id AND r.variant_id=j.set_id || ':' || (v->>'slot')
    WHERE j.workspace_id=${workspaceId} AND j.actor_id=${actorId}
      AND j.operation_id=${operationId} AND j.set_id=${setId}
      AND j.reservation_id=${binding.reservationId}
      AND j.request=${JSON.stringify(request)}::jsonb
      AND j.state->>'id'=${operationId} AND j.state->>'purpose'=${purpose}
      AND j.state->>'phase'='completed' AND d.archived_at IS NULL
      AND jsonb_array_length(j.result->'variants')=${slots.length}
      AND r.origin='generated' AND r.context_id=${contextId} AND r.actor_id=${actorId}
      AND ${parent} ${requireHead ? sql`AND r.is_head` : sql``}
    ORDER BY slot FOR SHARE OF d,r,j`);
  if (
    variants.length !== slots.length ||
    variants.some(({ slot }, i) => slot !== slots[i])
  )
    stale();
  return { setId, contextId, variants: Array.from(variants) };
}

export async function authorizeOperationSource(
  tx: AppTx,
  access: Access,
  id: SocialOperationId,
  policy: SourcePolicy,
  candidates?: readonly Omit<Example, "relevant">[],
) {
  const { workspaceId, actorId, operationId } = id;
  const initial = await checkedOperation(tx, access, id, policy);
  const { binding, work, context } = initial;
  let admission =
    access.permission === "generate" &&
    (work.purpose === "full" || work.purpose === "refine");
  let completed = false;
  if (admission && binding.reservationId) {
    // The first committed generator intent fixes the admitted brief. Later
    // checks must still revalidate all live source rights and the target.
    const [submitted] = await tx.execute<{ phase: string }>(sql`
      SELECT state->>'phase' AS phase FROM creative_social_text_operations
      WHERE workspace_id=${workspaceId} AND actor_id=${actorId} AND operation_id=${operationId}
       AND reservation_id=${binding.reservationId} AND request->>'inputHash'=${binding.inputHash}
       AND state->>'phase' IN ('generating','validating','completed')
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(state->'admitted') step
         WHERE step->>'step'=${`generator:${work.purpose}`}
           AND step->>'outcome' IN ('submission_intent','response','known_invalid_response'))`);
    admission = !submitted;
    completed = submitted?.phase === "completed";
  }
  const live = await guardedLive(
    tx,
    access,
    context,
    policy,
    Date.now(),
    admission,
    { operationId, candidates },
  );
  const locked = await lockOperation(tx, id, initial);
  if (context.use === "revision_recovery") {
    const current = await recoveryTarget(
      tx,
      context,
      live,
      work.purpose === "validate" ? work.revisionId : undefined,
    );
    if (work.purpose === "recovery_prepare") {
      same(current.revision, work.current);
      same(current.selection, work.selection);
    } else if (work.purpose !== "validate") stale();
  }
  if (
    work.purpose === "refine" &&
    (access.permission === "read" || completed)
  ) {
    // A published refinement has already replaced its parent as head.
    await runLocators(tx, locked, true);
  } else if (work.purpose === "refine" || work.purpose === "validate") {
    const { revision, selection } = await loadRevision(
      tx,
      workspaceId,
      work.revisionId,
      true,
    );
    same(revision.context, context);
    if (
      access.permission === "generate" &&
      selection.version !== work.expectedSelectionVersion
    )
      stale();
    if (work.purpose === "refine") {
      if (
        revision.variantId !== work.variantId ||
        revision.setId !== work.setId ||
        revision.body !== work.refinement.parentText ||
        Number(work.variantId.split(":").at(-1)) !== work.refinement.slot
      )
        stale();
    } else if (revision.body !== work.text) stale();
  }
  return {
    ...locked,
    live,
    oldLive: context.use === "revision_recovery" ? live : undefined,
  };
}
