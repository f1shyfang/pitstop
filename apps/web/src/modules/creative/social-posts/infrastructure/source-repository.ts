import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import type {
  SocialAccess,
  SocialOperationBinding,
  SocialOperationId,
  SocialPreparation,
} from "../application/ports";
import {
  assertContextIntegrity,
  assertFactValidity,
  canonical,
  confirmedContext,
  hash,
} from "../domain/context";
import {
  briefSchema,
  type Context,
  type ContextInput,
  contextInputSchema,
  exampleSchema,
  SocialPostError,
} from "../domain/contracts";
import {
  socialOperationBindings as bindings,
  socialBriefs as briefs,
  socialContexts as contexts,
  socialReplayTombstones as tombstones,
  socialBriefVersions as versions,
  socialOperationWork as works,
} from "./schema";

// Internal persistence only. Identity and source guards belong to the caller's
// transaction. Unlocked reads locate the guards, never authorize disclosure.
type Scope = Pick<SocialOperationId, "actorId" | "workspaceId">;
const key = briefSchema.shape.id;
const savedBriefFields = briefSchema
  .omit({ id: true, revision: true, headVersion: true, workspaceId: true })
  .partial();
// A draft may be incomplete. Null explicitly removes a value, while an
// omitted field (including undefined from an internal caller) keeps its value.
// Persist only the original non-null brief shape for generation and replay.
export const briefFieldsSchema = z.strictObject({
  platform: briefSchema.shape.platform.nullish(),
  subject: briefSchema.shape.subject.nullish(),
  audience: briefSchema.shape.audience.nullish(),
  topic: briefSchema.shape.topic.nullish(),
  objective: briefSchema.shape.objective.nullish(),
  takeaway: briefSchema.shape.takeaway.nullish(),
});
export type BriefFields = z.infer<typeof briefFieldsSchema>;
const briefVersion = savedBriefFields.extend(
  briefSchema.pick({
    id: true,
    revision: true,
    headVersion: true,
    workspaceId: true,
  }).shape,
);
export type BriefVersion = z.infer<typeof briefVersion>;

function missing(): never {
  throw new SocialPostError("NOT_FOUND", 404);
}
function conflict(): never {
  throw new SocialPostError("IDEMPOTENCY_CONFLICT");
}
function stale(): never {
  throw new SocialPostError("CONTEXT_STALE");
}

export async function loadBrief(
  tx: AppTx,
  workspaceId: string,
  briefId: string,
  lock = false,
): Promise<BriefVersion> {
  const select = tx
    .select({ fields: versions.fields })
    .from(versions)
    .innerJoin(
      briefs,
      and(
        eq(briefs.workspaceId, versions.workspaceId),
        eq(briefs.briefId, versions.briefId),
      ),
    )
    .where(
      and(
        eq(versions.workspaceId, workspaceId),
        eq(versions.briefId, briefId),
        eq(versions.isHead, true),
        isNull(briefs.archivedAt),
      ),
    );
  const [row] = await (lock ? select.for("share") : select);
  return row ? briefVersion.parse(row.fields) : missing();
}

export async function saveBrief(
  tx: AppTx,
  { workspaceId, actorId }: Scope,
  input: {
    briefId: string;
    revision: string;
    expectedHeadVersion: number;
    fields: BriefFields;
  },
): Promise<BriefVersion> {
  const { briefId, revision, expectedHeadVersion } = input;
  const headVersion = expectedHeadVersion + 1;
  const changes = briefFieldsSchema.parse(input.fields);
  let previous: BriefVersion | undefined;
  if (expectedHeadVersion === 0) {
    const [created] = await tx
      .insert(briefs)
      .values({ workspaceId, briefId, actorId })
      .onConflictDoNothing()
      .returning({ id: briefs.briefId });
    if (!created) throw new SocialPostError("BRIEF_CONFLICT");
  } else {
    const [live] = await tx
      .select()
      .from(briefs)
      .where(
        and(
          eq(briefs.workspaceId, workspaceId),
          eq(briefs.briefId, briefId),
          isNull(briefs.archivedAt),
        ),
      )
      .for("update");
    if (!live) missing();
    const [prev] = await tx
      .update(versions)
      .set({ isHead: false })
      .where(
        and(
          eq(versions.workspaceId, workspaceId),
          eq(versions.briefId, briefId),
          eq(versions.headVersion, expectedHeadVersion),
          eq(versions.isHead, true),
        ),
      )
      .returning({ fields: versions.fields });
    if (!prev) throw new SocialPostError("BRIEF_CONFLICT");
    previous = briefVersion.parse(prev.fields);
  }
  const merged: Record<string, unknown> = { ...previous };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete merged[name];
    else if (value !== undefined) merged[name] = value;
  }
  const fields = briefVersion.parse({
    ...merged,
    id: briefId,
    revision,
    workspaceId,
    headVersion,
  });
  await tx
    .insert(versions)
    .values({ workspaceId, briefId, actorId, revision, headVersion, fields });
  return fields;
}

export type PreparationInput = SocialPreparation &
  Pick<
    ContextInput,
    | "id"
    | "use"
    | "target"
    | "bindingVersion"
    | "policyVersion"
    | "modelManifestVersion"
    | "stagePlanVersion"
  >;
export type PreviewInput = Omit<
  ContextInput,
  "confirmedAt" | "generationAdmissionUntil"
>;
const preview = contextInputSchema.omit({
  confirmedAt: true,
  generationAdmissionUntil: true,
});
const preparation = preview.omit({ examples: true }).extend({
  candidates: z.array(exampleSchema.omit({ relevant: true })).max(10),
});
const confirmed = contextInputSchema.extend({ signature: key });
const revision = z.strictObject({
  id: key,
  workspaceId: key,
  setId: key,
  variantId: key,
  parentId: key.nullable(),
  context: confirmed,
  body: z.string().max(24000),
  origin: z.enum(["generated", "edit", "context_adoption"]),
});
export const socialWorkSchema = z.discriminatedUnion("purpose", [
  z.strictObject({ purpose: z.literal("full"), setId: key }),
  z.strictObject({
    purpose: z.literal("refine"),
    expectedSelectionVersion: z.int().nonnegative(),
    setId: key,
    variantId: key,
    revisionId: key,
    refinement: z.strictObject({
      slot: z.number().int().min(1).max(3),
      parentText: z.string().max(24000),
      instruction: z.string().max(4000),
      processing: z.literal("allowed"),
    }),
  }),
  z.strictObject({
    purpose: z.literal("validate"),
    expectedSelectionVersion: z.int().nonnegative(),
    revisionId: key,
    text: z.string().max(24000),
    processing: z.literal("allowed"),
  }),
  z.strictObject({ purpose: z.literal("prepare") }),
  z.strictObject({
    purpose: z.literal("recovery_prepare"),
    current: revision,
    selection: z.strictObject({
      version: z.number().int().nonnegative(),
      setId: key,
      variantId: key.nullable(),
      revisionId: key.nullable(),
    }),
  }),
]);
export type SocialWork = z.infer<typeof socialWorkSchema>;
export type StoredContext = (
  | { stage: "preparation"; context: PreparationInput }
  | { stage: "preview"; context: PreviewInput }
  | { stage: "confirmed"; context: Context }
) & {
  actorId: string;
  parentId: string | null;
  createdAt: Date;
  signature: string;
};

function parsePreparation(raw: unknown): PreparationInput {
  const input = preparation.parse(raw);
  if ((input.use === "generation") !== (input.target === null)) stale();
  if (input.mode === "rag") return { ...input, mode: "rag" };
  if (input.candidates.length) stale();
  return { ...input, mode: "brand_only", candidates: [] };
}

function parseConfirmed(raw: unknown) {
  const { signature, ...fields } = confirmed.parse(raw);
  const context = confirmedContext(fields);
  if (context.signature !== signature) stale();
  return context;
}
type Evidence = PreparationInput | PreviewInput | Context;
function dependencies(input: Evidence) {
  return {
    facts: input.facts.map((f) => f.ref),
    rules: input.rules.map((r) => r.ref),
    examples: ("candidates" in input ? input.candidates : input.examples).map(
      (e) => e.ref,
    ),
    mandatoryRuleFingerprint: input.mandatoryRuleFingerprint,
    bindingVersion: input.bindingVersion,
    policyVersion: input.policyVersion,
    stagePlanVersion: input.stagePlanVersion,
    modelManifestVersion: input.modelManifestVersion,
  };
}
export async function loadContext(
  tx: AppTx,
  workspaceId: string,
  contextId: string,
  lock = false,
): Promise<StoredContext> {
  const select = tx
    .select()
    .from(contexts)
    .where(
      and(
        eq(contexts.workspaceId, workspaceId),
        eq(contexts.contextId, contextId),
      ),
    );
  const [row] = await (lock ? select.for("share") : select);
  if (!row) missing();
  const { stage, actorId, parentId, createdAt, signature } = row;
  const meta = { actorId, parentId, createdAt, signature };
  const result: StoredContext =
    stage === "confirmed"
      ? { ...meta, stage, context: parseConfirmed(row.evidence) }
      : stage === "preview"
        ? { ...meta, stage, context: preview.parse(row.evidence) }
        : { ...meta, stage, context: parsePreparation(row.evidence) };
  const value = result.context;
  if (
    value.id !== contextId ||
    value.brief.workspaceId !== workspaceId ||
    value.brief.id !== row.briefId ||
    value.brief.revision !== row.briefRevision ||
    value.use !== row.use ||
    value.mode !== row.mode ||
    signature !== ("signature" in value ? value.signature : hash(value)) ||
    canonical(row.dependencies) !== canonical(dependencies(value))
  )
    stale();
  return result;
}

async function saveContext(
  tx: AppTx,
  scope: Scope,
  stage: StoredContext["stage"],
  input: Evidence,
  parentId: string | null,
) {
  const { workspaceId, actorId } = scope;
  const { brief } = input;
  const [stored] = await tx
    .select({ fields: versions.fields, head: versions.isHead })
    .from(versions)
    .innerJoin(
      briefs,
      and(
        eq(briefs.workspaceId, versions.workspaceId),
        eq(briefs.briefId, versions.briefId),
      ),
    )
    .where(
      and(
        eq(versions.workspaceId, workspaceId),
        eq(versions.briefId, brief.id),
        eq(versions.revision, brief.revision),
        isNull(briefs.archivedAt),
      ),
    )
    .for("share");
  if (
    !stored ||
    canonical(brief) !== canonical(stored.fields) ||
    (input.use === "generation" && !stored.head)
  )
    stale();
  const createdAt = new Date();
  if (parentId !== null) {
    const parent = await loadContext(tx, workspaceId, parentId, true);
    if (
      parent.actorId !== actorId ||
      parent.stage !== (stage === "preview" ? "preparation" : "preview")
    )
      stale();
    if (parent.stage === "preview" && "signature" in input) {
      const {
        signature: _signature,
        confirmedAt,
        generationAdmissionUntil,
        id: _id,
        ...fields
      } = input;
      if (canonical({ ...fields, id: parentId }) !== canonical(parent.context))
        stale();
      const now = createdAt.getTime();
      assertFactValidity(input.facts, now);
      if (
        now >= parent.createdAt.getTime() + 1800000 ||
        Date.parse(confirmedAt) > now ||
        (generationAdmissionUntil &&
          (Date.parse(generationAdmissionUntil) <= now ||
            input.facts.some(
              (f) =>
                f.validUntil &&
                Date.parse(f.validUntil) < Date.parse(generationAdmissionUntil),
            )))
      )
        throw new SocialPostError("CONTEXT_EXPIRED");
    } else if (parent.stage === "preparation" && "examples" in input) {
      const { candidates: _c, ...previous } = parent.context;
      const { examples: _e, ...fields } = input;
      if (canonical({ ...fields, id: parentId }) !== canonical(previous))
        stale();
    }
  }
  await tx.insert(contexts).values({
    workspaceId,
    actorId,
    briefId: brief.id,
    briefRevision: brief.revision,
    stage,
    contextId: input.id,
    parentId,
    createdAt,
    mode: input.mode,
    use: input.use,
    evidence: input,
    dependencies: dependencies(input),
    signature: "signature" in input ? input.signature : hash(input),
    admissionUntil:
      "generationAdmissionUntil" in input && input.generationAdmissionUntil
        ? new Date(input.generationAdmissionUntil)
        : null,
  });
}
export function savePreparation(
  tx: AppTx,
  scope: Scope,
  input: PreparationInput,
) {
  return saveContext(tx, scope, "preparation", parsePreparation(input), null);
}
export function savePreview(
  tx: AppTx,
  scope: Scope,
  parentId: string,
  input: PreviewInput,
) {
  return saveContext(
    tx,
    scope,
    "preview",
    preview.parse(input),
    key.parse(parentId),
  );
}
export function saveConfirmed(
  tx: AppTx,
  scope: Scope,
  parentId: string,
  input: Context,
) {
  return saveContext(
    tx,
    scope,
    "confirmed",
    parseConfirmed(input),
    key.parse(parentId),
  );
}

function identity(
  table: typeof tombstones | typeof bindings | typeof works,
  id: SocialOperationId,
) {
  return and(
    eq(table.workspaceId, id.workspaceId),
    eq(table.actorId, id.actorId),
    eq(table.operationId, id.operationId),
  );
}
async function replay(tx: AppTx, id: SocialOperationId) {
  const [row] = await tx
    .select()
    .from(tombstones)
    .where(identity(tombstones, id));
  if (row?.erased) throw new SocialPostError("ERASED_OPERATION", 410);
  return row;
}
export async function claimReplay(
  tx: AppTx,
  id: SocialOperationId,
  inputHash: string,
) {
  const { workspaceId, actorId, operationId } = id;
  const [inserted] = await tx
    .insert(tombstones)
    .values({ workspaceId, actorId, operationId, inputHash })
    .onConflictDoNothing()
    .returning({ id: tombstones.operationId });
  if (inserted) return true;
  if ((await replay(tx, id))?.inputHash !== inputHash) conflict();
  return false;
}

export type StoredBinding = SocialOperationBinding &
  typeof bindings.$inferSelect;
function assertBound(
  binding: SocialOperationBinding,
  context: Context | PreparationInput,
  work: SocialWork,
) {
  const { brief } = context;
  if (
    binding.workspaceId !== brief.workspaceId ||
    binding.contextId !== context.id ||
    binding.briefRevision !== brief.revision ||
    binding.briefHeadVersion !== brief.headVersion ||
    binding.platform !== brief.platform ||
    canonical(binding.subject) !== canonical(brief.subject) ||
    binding.mode !== context.mode ||
    binding.use !== context.use ||
    canonical(binding.target) !== canonical(context.target) ||
    binding.policyVersion !== context.policyVersion ||
    binding.stagePlanVersion !== context.stagePlanVersion ||
    binding.modelManifestVersion !== context.modelManifestVersion ||
    binding.purpose !== work.purpose ||
    "candidates" in context !==
      (work.purpose === "prepare" || work.purpose === "recovery_prepare")
  )
    stale();
  if (work.purpose === "recovery_prepare") {
    assertContextIntegrity(work.current.context);
    if (
      work.current.workspaceId !== binding.workspaceId ||
      work.current.id !== binding.target?.revisionId
    )
      stale();
  }
}
export async function loadOperationSource(
  tx: AppTx,
  id: SocialOperationId,
  lock = false,
) {
  const found = await replay(tx, id);
  const [locator] = await tx
    .select({ contextId: bindings.contextId })
    .from(bindings)
    .where(identity(bindings, id));
  if (!locator || !found) missing();
  const stored = await loadContext(tx, id.workspaceId, locator.contextId, lock);
  const query = tx
    .select({ binding: bindings, work: works.work })
    .from(bindings)
    .innerJoin(works, identity(works, id))
    .where(identity(bindings, id));
  const [row] = await (lock ? query.for("share") : query);
  if (
    !row ||
    stored.stage === "preview" ||
    row.binding.inputHash !== found.inputHash
  )
    stale();
  const binding = row.binding as StoredBinding;
  const work = socialWorkSchema.parse(row.work);
  assertBound(binding, stored.context, work);
  return { binding, context: stored.context, work };
}

export async function saveOperationSource(
  tx: AppTx,
  access: SocialAccess,
  binding: SocialOperationBinding,
  raw: SocialWork,
) {
  const { workspaceId, actorId, operationId, contextId } = binding;
  if (
    access.permission !== "generate" ||
    access.actor.userId !== actorId ||
    access.workspaceId !== workspaceId ||
    access.bindingVersion !== binding.bindingVersion
  )
    missing();
  const work = socialWorkSchema.parse(raw);
  const stored = await loadContext(tx, workspaceId, contextId, true);
  if (stored.stage === "preview" || stored.actorId !== actorId) stale();
  assertBound(binding, stored.context, work);
  // Capture non-session identity versions under the caller's Identity guards.
  const [member] = await tx.execute<{
    membershipId: string;
    permissionVersion: number;
  }>(sql`
 SELECT m.id AS "membershipId", p.version AS "permissionVersion"
 FROM identity_memberships m JOIN creative_social_permissions p
 ON m.workspace_id=p.workspace_id AND m.user_id=p.actor_id
 WHERE m.workspace_id=${workspaceId} AND m.user_id=${actorId}
 AND p.clerk_user_id=${access.actor.clerkUserId} AND p.can_generate`);
  if (!member) missing();
  const source = {
    workspaceId,
    actorId,
    operationId,
    contextId,
    briefId: stored.context.brief.id,
    briefRevision: binding.briefRevision,
  };
  const data = {
    ...binding,
    ...source,
    membershipId: member.membershipId,
    permissionVersion: member.permissionVersion,
    clerkUserId: access.actor.clerkUserId,
    datasetWorkspaceId: access.datasetWorkspaceId,
    membershipVersion: access.membershipVersion,
    reservationId: null,
  };
  if (!(await claimReplay(tx, binding, binding.inputHash))) {
    const prior = await loadOperationSource(tx, binding);
    const {
      createdAt: _time,
      reservationId: _hold,
      ...original
    } = prior.binding;
    if (
      canonical({ ...original, reservationId: null }) !== canonical(data) ||
      canonical(work) !== canonical(prior.work)
    )
      conflict();
    return;
  }
  await tx.insert(bindings).values(data);
  await tx.insert(works).values({ ...source, work });
}
export async function attachReservation(
  tx: AppTx,
  id: SocialOperationId,
  reservationId: string,
) {
  const [row] = await tx
    .update(bindings)
    .set({ reservationId })
    .where(and(identity(bindings, id), isNull(bindings.reservationId)))
    .returning({ hold: bindings.reservationId });
  if (!row) conflict();
}
