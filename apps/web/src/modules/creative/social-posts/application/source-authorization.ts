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
  const current = await socialIdentity.authorize(tx, access, access.permission);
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
  operationId?: string,
  candidates?: readonly Omit<Example, "relevant">[],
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
  if (
    input.bindingVersion !== versions.bindingVersion ||
    input.policyVersion !== versions.policyVersion ||
    input.modelManifestVersion !== versions.modelManifestVersion ||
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
    requiredPolicyVersion: policy.policyVersion,
    examples: examples.map(({ ref }) => ({
      ref,
      permitted: true,
      eligible: true,
    })),
    lineageQuarantined: false,
  };
  if ("signature" in input) assertLive(input, live, now, admission);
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
  // Changed facts can be recovered only while their sources remain permitted.
  for (const [refs, states] of [
    [old.facts, live.facts],
    [old.rules, live.rules],
  ] as const) {
    for (const { ref } of refs)
      if (!states.some((s) => s.ref.id === ref.id && s.permitted))
        throw new SocialPostError("SOURCE_QUARANTINED");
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
  const live = await guardedLive(tx, current, context, policy, now, admission);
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

export async function authorizeOperationSource(
  tx: AppTx,
  access: Access,
  id: SocialOperationId,
  policy: SourcePolicy,
  candidates?: readonly Omit<Example, "relevant">[],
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
 AND ${access.permission === "read" ? sql`p.can_read` : sql`p.can_generate`} FOR SHARE OF m,p`);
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
      manifest: policy.manifest,
      plan: socialStageBudget(work.purpose, context.mode),
    })
  )
    stale();
  const admission =
    access.permission === "generate" &&
    (work.purpose === "full" || work.purpose === "refine");
  const live = await guardedLive(
    tx,
    access,
    context,
    policy,
    Date.now(),
    admission,
    operationId,
    candidates,
  );
  const locked = await loadOperationSource(tx, id, true);
  same(locked.work, work);
  same(locked.context, context);
  if (locked.binding.inputHash !== binding.inputHash) stale();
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
  if (work.purpose === "refine" && access.permission === "read") {
    // A published refinement has already replaced its parent as head.
    const [parent] =
      await tx.execute(sql`SELECT 1 FROM creative_social_revisions r
      JOIN creative_social_draft_sets d ON r.set_id=d.set_id AND r.workspace_id=d.workspace_id
      WHERE r.workspace_id=${workspaceId} AND r.revision_id=${work.revisionId} AND r.set_id=${work.setId}
        AND d.archived_at IS NULL AND r.variant_id=${work.variantId} AND r.body=${work.refinement.parentText}
        AND r.context_id=${context.id} FOR SHARE OF r,d`);
    if (!parent) stale();
  } else if (work.purpose === "refine" || work.purpose === "validate") {
    const { revision } = await loadRevision(
      tx,
      workspaceId,
      work.revisionId,
      true,
    );
    same(revision.context, context);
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
