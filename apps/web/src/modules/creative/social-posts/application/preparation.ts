import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import { loadSocialBrand } from "@/modules/brand/infrastructure/social-generation-evidence";
import { socialIdentity } from "@/modules/identity/application/social-access";
import {
  canonical,
  hash,
  reviewedExamples,
  sealPreview,
  textHash,
  uniqueIds,
} from "../domain/context";
import {
  briefSchema,
  type Context,
  exampleSchema,
  preparationSchema,
  SocialPostError,
} from "../domain/contracts";
import { validationHeadroom } from "../infrastructure/ai";
import { loadRevision } from "../infrastructure/revision-repository";
import {
  loadBrief,
  loadContext,
  type PreparationInput,
  type PreviewInput,
  saveConfirmed,
  savePreparation,
  savePreview,
} from "../infrastructure/source-repository";
import { type SocialAccess, type SocialMode, socialLimits } from "./ports";
import {
  authorizeOperationSource,
  currentAccess,
  guardedLive,
  matchesSourcePolicy,
  principal,
  recoveryTarget,
  type SourcePolicy,
  sourceVersions,
} from "./source-authorization";

function stale(): never {
  throw new SocialPostError("CONTEXT_STALE");
}
function conflict(): never {
  throw new SocialPostError("IDEMPOTENCY_CONFLICT");
}
async function existing(tx: AppTx, workspaceId: string, id: string) {
  try {
    return await loadContext(tx, workspaceId, id, true);
  } catch (error) {
    if (error instanceof SocialPostError && error.code === "NOT_FOUND")
      return null;
    throw error;
  }
}
async function store(tx: AppTx, access: SocialAccess, input: PreparationInput) {
  const scope = principal(access);
  const saved = await existing(tx, scope.workspaceId, input.id);
  if (saved) {
    if (
      saved.stage !== "preparation" ||
      saved.actorId !== scope.actorId ||
      !matchesSourcePolicy(saved.context.policyVersion, input.policyVersion) ||
      saved.signature !==
        hash({ ...input, policyVersion: saved.context.policyVersion })
    )
      conflict();
    return saved.context;
  }
  await savePreparation(tx, scope, input);
  return input;
}
type Base = { operationId: string; briefProcessing: "allowed" };
export async function buildPreparation(
  tx: AppTx,
  access: SocialAccess,
  command: Base & {
    briefId: string;
    briefRevision: string;
    mode: SocialMode;
    exclusions: string[];
  },
  policy: SourcePolicy,
): Promise<PreparationInput> {
  const current = await currentAccess(tx, access, true);
  const {
    briefId,
    briefRevision,
    operationId,
    mode,
    briefProcessing,
    exclusions,
  } = command;
  if (briefProcessing !== "allowed" || !uniqueIds(exclusions))
    throw new SocialPostError("INVALID_PREPARATION", 422);
  if (mode === "rag" && !policy.retrieval)
    throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
  const found = briefSchema.safeParse(
    await loadBrief(tx, current.workspaceId, briefId),
  );
  if (
    !found.success ||
    [
      found.data.topic,
      found.data.objective,
      found.data.takeaway,
      found.data.audience,
    ].some((value) => !value.trim())
  )
    throw new SocialPostError("INCOMPLETE_BRIEF", 422);
  const brief = found.data;
  if (brief.revision !== briefRevision) stale();
  const { facts, rules, live } = await loadSocialBrand(
    tx,
    principal(current),
    brief,
    mode,
  );
  if (
    canonical(brief) !==
    canonical(await loadBrief(tx, current.workspaceId, briefId, true))
  )
    stale();
  const shared = {
    ...sourceVersions(current, policy),
    id: operationId,
    brief,
    briefProcessing,
    facts,
    rules,
    exclusions,
    mandatoryRuleFingerprint: live.mandatoryRuleFingerprint,
    use: "generation" as const,
    target: null,
  };
  return store(tx, current, { ...shared, mode, candidates: [] as const });
}

export async function buildRecoveryPreparation(
  tx: AppTx,
  access: SocialAccess,
  command: Base & { revisionId: string; expectedSelectionVersion: number },
  policy: SourcePolicy,
) {
  const current = await currentAccess(tx, access, true);
  const { operationId, briefProcessing, revisionId, expectedSelectionVersion } =
    command;
  if (briefProcessing !== "allowed")
    throw new SocialPostError("PROCESSING_NOT_PERMITTED", 422);
  const { revision } = await loadRevision(tx, current.workspaceId, revisionId);
  const { brief, mode, examples, exclusions } = revision.context;
  const { facts, rules, live } = await loadSocialBrand(
    tx,
    principal(current),
    brief,
    mode,
  );
  const shared = {
    ...sourceVersions(current, policy),
    id: operationId,
    brief,
    briefProcessing,
    facts,
    rules,
    exclusions,
    mandatoryRuleFingerprint: live.mandatoryRuleFingerprint,
    use: "revision_recovery" as const,
    target: {
      variantId: revision.variantId,
      revisionId,
      textHash: textHash(revision.body),
      selectionVersion: expectedSelectionVersion,
    },
  };
  const input: PreparationInput =
    mode === "rag"
      ? {
          ...shared,
          mode,
          candidates: examples.map(
            ({ relevant: _r, ...candidate }) => candidate,
          ),
        }
      : { ...shared, mode, candidates: [] };
  const oldLive = await guardedLive(
    tx,
    current,
    input,
    policy,
    Date.now(),
    false,
  );
  const locked = await recoveryTarget(tx, input, oldLive);
  const context = await store(tx, current, input);
  return {
    context,
    oldLive,
    work: {
      purpose: "recovery_prepare" as const,
      current: locked.revision,
      selection: locked.selection,
    },
  };
}

const prepared = z.strictObject({
  preparation: preparationSchema,
  candidates: z.array(exampleSchema.omit({ relevant: true })).max(10),
});
export async function preparePreview(
  tx: AppTx,
  access: SocialAccess,
  { operationId, previewId }: { operationId: string; previewId: string },
  policy: SourcePolicy,
) {
  const current = await currentAccess(tx, access, true);
  const scope = principal(current);
  const id = { ...scope, operationId };
  const result = async (lock = false) => {
    const [row] = await tx.execute<{
      result: unknown;
      request: unknown;
      reservationId: string;
    }>(sql`
 SELECT result,request,reservation_id AS "reservationId" FROM creative_social_text_operations
 WHERE workspace_id=${scope.workspaceId} AND actor_id=${scope.actorId} AND operation_id=${operationId}
 AND state->>'phase'='completed' AND state->>'purpose' IN ('prepare','recovery_prepare')
 ${lock ? sql`FOR SHARE` : sql``}`);
    if (!row) throw new SocialPostError("PREPARATION_REQUIRED", 422);
    return row;
  };
  // Locate candidates without taking a Creative lock, revalidate every source
  // before exposure and read the result again under its operation guard.
  const snapshot = await result();
  const { preparation, candidates } = prepared.parse(snapshot.result);
  const { binding, context: input } = await authorizeOperationSource(
    tx,
    current,
    id,
    policy,
    candidates,
  );
  if (!("candidates" in input) || input.id !== operationId) stale();
  const { inputHash, contextId, purpose, use, target } = binding;
  if (
    snapshot.reservationId !== binding.reservationId ||
    canonical(snapshot.request) !==
      canonical({ inputHash, contextId, purpose, use, target, operationId })
  )
    stale();
  if (
    input.use === "revision_recovery" &&
    canonical(input.candidates) !== canonical(candidates)
  )
    stale();
  const examples = reviewedExamples(preparation, candidates, input);
  const { candidates: _c, ...fields } = input;
  const context: PreviewInput = { ...fields, id: previewId, examples };
  const signature = hash(context);
  const prior = await existing(tx, scope.workspaceId, previewId);
  if (canonical(snapshot) !== canonical(await result(true))) stale();
  if (prior) {
    if (
      prior.stage !== "preview" ||
      prior.actorId !== scope.actorId ||
      prior.parentId !== operationId ||
      prior.signature !== signature
    )
      conflict();
    checkFresh(prior.createdAt, Date.now());
  } else await savePreview(tx, scope, operationId, context);
  return { context, signature };
}
function checkFresh(createdAt: Date, now: number) {
  if (
    createdAt.getTime() > now ||
    now >= createdAt.getTime() + socialLimits.previewSeconds * 1000
  )
    throw new SocialPostError("CONTEXT_EXPIRED");
}

export async function confirmPreview(
  tx: AppTx,
  access: SocialAccess,
  {
    previewId,
    signature,
    contextId,
  }: { previewId: string; signature: string; contextId: string },
  policy: SourcePolicy,
): Promise<Context> {
  const current = await currentAccess(tx, access, true);
  await socialIdentity.authorize(tx, current, "write");
  const scope = principal(current);
  const saved = await loadContext(tx, scope.workspaceId, previewId);
  if (
    saved.stage !== "preview" ||
    saved.actorId !== scope.actorId ||
    !saved.parentId ||
    saved.signature !== signature
  )
    stale();
  // The current grant, model, original billing-bound operation and reviewed
  // evidence must all still match. Replays may never extend admission.
  await authorizeOperationSource(
    tx,
    current,
    { ...scope, operationId: saved.parentId },
    policy,
    saved.context.examples.map(({ relevant: _r, ...example }) => example),
  );
  const live = await guardedLive(
    tx,
    current,
    saved.context,
    policy,
    Date.now(),
    false,
  );
  const locked = await loadContext(tx, scope.workspaceId, previewId, true);
  if (locked.signature !== signature) stale();
  if (saved.context.use === "revision_recovery")
    await recoveryTarget(tx, saved.context, live);
  const prior = await existing(tx, scope.workspaceId, contextId);
  if (prior) {
    if (
      prior.stage !== "confirmed" ||
      prior.parentId !== previewId ||
      prior.actorId !== scope.actorId
    )
      conflict();
    return prior.context;
  }
  const now = Date.now();
  checkFresh(saved.createdAt, now);
  const context = sealPreview(saved.context, contextId, now);
  validationHeadroom(context, policy.manifest, policy.inputBudgeter);
  await saveConfirmed(tx, scope, previewId, context);
  return context;
}
