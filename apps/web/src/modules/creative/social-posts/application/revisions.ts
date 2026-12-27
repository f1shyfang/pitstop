import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  authorizeSocialRetirement,
  socialIdentity,
} from "@/modules/identity/application/social-access";
import { assertLive, hash } from "../domain/context";
import {
  type Context,
  type LiveContext,
  SocialPostError,
  type SocialScope,
} from "../domain/contracts";
import {
  type Acceptance,
  acceptRevision,
  adoptRecovery,
  copyEligible,
  editRevision,
  type Revision,
  type Selection,
  selectRevision,
  type ValidationRecord,
} from "../domain/revisions";
import { localChecks, validationSignature } from "../domain/validation";
import {
  appendRevision,
  loadRevision,
  saveSelection,
} from "../infrastructure/revision-repository";
import {
  socialAcceptances as acceptances,
  socialValidations as checks,
  socialRevisions as revisions,
} from "../infrastructure/schema";
import { retireSocialSet } from "../infrastructure/social-cleanup";
import {
  claimReplay,
  loadContext,
  loadOperationSource,
} from "../infrastructure/source-repository";
import type { SocialAccess } from "./ports";

const key = z.string().min(1).max(200);
const read = z.strictObject({ workspaceId: z.uuid() });
const mutation = read.extend({
  operationId: z.uuid(),
  expectedSelectionVersion: z.int().nonnegative(),
});
const target = mutation.extend({ revisionId: key });
const quote = mutation.extend({ processing: z.literal("allowed") });
const submit = mutation.extend({ quoteId: z.uuid(), consent: z.literal(true) });
const schemas = {
  read,
  edit: target.extend({ body: z.string().max(24000) }),
  adopt: target.extend({ contextId: key }),
  select: target,
  copy: target,
  export: target,
  archive: mutation,
  erase: mutation,
  accept: mutation.extend({ acknowledgements: z.array(key).max(100) }),
  validationQuote: quote,
  recoveryQuote: quote,
  validate: submit,
  recover: submit,
};
export type RevisionAction = keyof typeof schemas;
type Command = {
  [K in RevisionAction]: z.infer<(typeof schemas)[K]> & { action: K };
}[RevisionAction];
export function revisionInput(action: RevisionAction, raw: unknown): Command {
  return { ...schemas[action].parse(raw), action } as Command;
}
function missing(): never {
  throw new SocialPostError("NOT_FOUND", 404);
}
function conflict(): never {
  throw new SocialPostError("SELECTION_CONFLICT");
}

type Guard = { live: LiveContext; requiredCheckerPolicy: string };
export type RevisionOwners = {
  authorize(
    tx: AppTx,
    access: SocialAccess,
    context: Context,
    revisionId?: string,
  ): Promise<{ live: LiveContext; currentManifestVersion: string }>;
  quote(
    tx: AppTx,
    access: SocialAccess,
    revision: Revision,
    input: Extract<Command, { action: "validationQuote" | "recoveryQuote" }>,
  ): Promise<unknown>;
  enqueue(
    tx: AppTx,
    access: SocialAccess,
    operationId: string,
    quoteId: string,
  ): Promise<unknown>;
};

export async function currentValidation(
  tx: AppTx,
  revision: Revision,
  requiredCheckerPolicy: string,
): Promise<ValidationRecord | null> {
  const { workspaceId, id } = revision;
  const [current] = await tx
    .select()
    .from(checks)
    .where(and(eq(checks.workspaceId, workspaceId), eq(checks.revisionId, id)))
    .orderBy(desc(checks.createdAt), desc(checks.validationId))
    .limit(1);
  if (
    current &&
    current.contextSignature === revision.context.signature &&
    current.checkerPolicy === requiredCheckerPolicy &&
    current.signature ===
      validationSignature(
        revision.context,
        revision.body,
        requiredCheckerPolicy,
      )
  ) {
    const state = z
      .enum(["valid", "blocked", "unavailable"])
      .parse(current.state);
    const findings = z.array(z.object({ code: key })).parse(current.findings);
    // The current worker only emits blocking findings.
    if (state === "valid" && findings.length)
      throw new SocialPostError("VALIDATION_REQUIRED");
    return {
      id: current.validationId,
      revisionId: id,
      contextSignature: current.contextSignature,
      signature: current.signature,
      checkerPolicy: current.checkerPolicy,
      state,
      warningIds: [],
    };
  }
  return null;
}

async function inspect(
  tx: AppTx,
  revision: Revision,
  selection: Selection,
  guard: Guard,
) {
  const { workspaceId, id } = revision;
  const validation = await currentValidation(
    tx,
    revision,
    guard.requiredCheckerPolicy,
  );
  let acceptance: Acceptance | null = null;
  if (validation) {
    const [accepted] = await tx
      .select()
      .from(acceptances)
      .where(
        and(
          eq(acceptances.workspaceId, workspaceId),
          eq(acceptances.setId, revision.setId),
          eq(acceptances.selectionVersion, selection.version),
          eq(acceptances.revisionId, id),
          eq(acceptances.validationId, validation.id),
        ),
      )
      .limit(1);
    if (accepted)
      acceptance = {
        id: accepted.acceptanceId,
        selectionVersion: accepted.selectionVersion,
        revisionId: id,
        contextSignature: validation.contextSignature,
        validationId: validation.id,
        validationSignature: validation.signature,
        warningAcknowledgements: accepted.warningAcknowledgements,
      };
  }
  return { validation, acceptance };
}

function summary(revision: Revision, selection: Selection) {
  return {
    revisionId: revision.id,
    setId: revision.setId,
    variantId: revision.variantId,
    selection,
  };
}
async function variantHead(tx: AppTx, workspaceId: string, variantId: string) {
  const rows = await tx
    .select({ id: revisions.revisionId })
    .from(revisions)
    .where(
      and(
        eq(revisions.workspaceId, workspaceId),
        eq(revisions.variantId, variantId),
        eq(revisions.isHead, true),
      ),
    )
    .limit(2);
  if (rows.length !== 1) missing();
  return rows[0].id;
}

export async function executeRevision(
  tx: AppTx,
  scope: SocialScope,
  pathId: string,
  input: Command,
  owners: RevisionOwners,
) {
  const { workspaceId, actor } = scope;
  if (workspaceId !== input.workspaceId) missing();
  const { action } = input;
  const paid =
    action === "validationQuote" ||
    action === "recoveryQuote" ||
    action === "validate" ||
    action === "recover";
  const operationId = "operationId" in input ? input.operationId : "";
  const id = { workspaceId, actorId: actor.userId, operationId };
  const claim = () => claimReplay(tx, id, hash({ pathId, input }));
  if (action === "archive" || action === "erase") {
    await authorizeSocialRetirement(tx, scope);
    if (await claim())
      await retireSocialSet(
        tx,
        workspaceId,
        pathId,
        input.expectedSelectionVersion,
        action,
      );
    return { setId: pathId, archived: true, erased: action === "erase" };
  }
  const writing = ["edit", "adopt", "select", "accept"].includes(action);
  const access = await socialIdentity.authorize(
    tx,
    scope,
    paid ? "generate" : writing ? "write" : "read",
  );
  if (paid || writing) await socialIdentity.authorize(tx, scope, "read");
  const mutationId = hash(id);
  const fresh = paid || action === "read" || (await claim());
  const changing = action === "edit" || action === "adopt";
  const revisionId =
    action === "read"
      ? await variantHead(tx, workspaceId, pathId)
      : changing && !fresh
        ? mutationId
        : "revisionId" in input
          ? input.revisionId
          : pathId;
  const { revision: source, selection: initial } = await loadRevision(
    tx,
    workspaceId,
    revisionId,
  );
  if (
    ((changing || action === "read") && source.variantId !== pathId) ||
    (["copy", "export", "select"].includes(action) && source.setId !== pathId)
  )
    missing();

  // Start with an unlocked locator. Authorize the current source under owner
  // guards, then re-read the immutable revision and its head under the set lock.
  if (action === "recoveryQuote") {
    if (initial.version !== input.expectedSelectionVersion) conflict();
    return owners.quote(tx, access, source, input);
  }
  if (action === "validate" || action === "recover") {
    const { binding, work } = await loadOperationSource(tx, id);
    if (
      binding.quoteId !== input.quoteId ||
      (action === "validate"
        ? work.purpose !== "validate" || work.revisionId !== revisionId
        : work.purpose !== "recovery_prepare" ||
          work.current.id !== revisionId ||
          work.selection.version !== input.expectedSelectionVersion)
    )
      missing();
    if (
      work.purpose === "validate" &&
      work.expectedSelectionVersion !== input.expectedSelectionVersion
    )
      conflict();
    const { selection } = await loadRevision(tx, workspaceId, revisionId);
    if (selection.version !== input.expectedSelectionVersion) conflict();
    return owners.enqueue(tx, access, operationId, input.quoteId);
  }

  let context = source.context;
  if (action === "adopt" && fresh) {
    const stored = await loadContext(tx, workspaceId, input.contextId);
    if (
      stored.stage !== "confirmed" ||
      stored.actorId !== actor.userId ||
      stored.context.use !== "revision_recovery"
    )
      missing();
    context = stored.context;
  }
  const authorized = await owners.authorize(
    tx,
    access,
    context,
    context === source.context ? source.id : undefined,
  );
  const { revision, selection } = await loadRevision(
    tx,
    workspaceId,
    revisionId,
    true,
  );
  if (source.context.signature !== revision.context.signature) missing();
  const now = Date.now();
  assertLive(context, authorized.live, now);
  // On a guarded historical revision, the policy must still be current,
  // but an unrelated manifest rotation need not invalidate its signed check.
  // Admission and all model work still use the current manifest.
  const guard: Guard = {
    live: authorized.live,
    requiredCheckerPolicy:
      context === source.context &&
      (access.permission === "read" || access.permission === "write")
        ? context.modelManifestVersion
        : authorized.currentManifestVersion,
  };
  if (action === "read") {
    const { validation, acceptance } = await inspect(
      tx,
      revision,
      selection,
      guard,
    );
    return {
      ...summary(revision, selection),
      body: revision.body,
      contextId: context.id,
      accepted: !!acceptance,
      validation: validation && {
        id: validation.id,
        state: validation.state,
        warningIds: validation.warningIds,
      },
    };
  }
  if (!fresh && (changing || action === "select"))
    return summary(revision, selection);
  const { expectedSelectionVersion } = input;
  if (selection.version !== expectedSelectionVersion) conflict();
  if (action === "validationQuote") {
    if (localChecks(context, revision.body).length)
      throw new SocialPostError("LOCAL_VALIDATION_BLOCKED", 422);
    return owners.quote(tx, access, revision, input);
  }
  if (action === "select") {
    const next = selectRevision(revision, selection, expectedSelectionVersion);
    await saveSelection(
      tx,
      workspaceId,
      actor.userId,
      next,
      expectedSelectionVersion,
    );
    return summary(revision, next);
  }
  if (action === "edit" || action === "adopt") {
    const request = {
      expectedRevision: input.revisionId,
      expectedSelectionVersion,
      revisionId: mutationId,
    };
    const next =
      action === "edit"
        ? editRevision(revision, selection, { ...request, body: input.body })
        : adoptRecovery(revision, selection, context, {
            ...request,
            oldLive: guard.live,
            newLive: guard.live,
            now,
          });
    await appendRevision(
      tx,
      actor.userId,
      next.revision,
      next.selection,
      expectedSelectionVersion,
    );
    return summary(next.revision, next.selection);
  }
  const { validation, acceptance } = await inspect(
    tx,
    revision,
    selection,
    guard,
  );
  if (!validation) throw new SocialPostError("VALIDATION_REQUIRED");
  const checks = { ...guard, now, expectedSelectionVersion };
  if (action === "accept") {
    const accepted = acceptRevision(revision, selection, validation, {
      ...checks,
      acceptanceId: mutationId,
      acknowledgements: input.acknowledgements,
    });
    if (fresh)
      await tx.insert(acceptances).values({
        workspaceId,
        actorId: actor.userId,
        setId: revision.setId,
        selectionVersion: selection.version,
        acceptanceId: accepted.id,
        revisionId,
        validationId: validation.id,
        warningAcknowledgements: accepted.warningAcknowledgements,
      });
    else if (!acceptance) throw new SocialPostError("ACCEPTANCE_REQUIRED");
    return { ...summary(revision, selection), accepted: true };
  }
  return {
    text: copyEligible(revision, selection, validation, acceptance, checks),
  };
}
