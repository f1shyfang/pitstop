import {
  assertContextIntegrity,
  assertLive,
  canonical,
  cap,
  codePoints,
  hash,
  sameRef,
  textBody,
  textHash,
} from "./context";
import { type Context, type LiveContext, SocialPostError } from "./contracts";
import { validationSignature } from "./validation";

export type Revision = {
  id: string;
  workspaceId: string;
  setId: string;
  variantId: string;
  parentId: string | null;
  context: Context;
  body: string;
  origin: "generated" | "edit" | "context_adoption";
};
export type Selection = {
  version: number;
  setId: string;
  variantId: string | null;
  revisionId: string | null;
};
export type ValidationRecord = {
  id: string;
  revisionId: string;
  contextSignature: string;
  signature: string;
  checkerPolicy: string;
  state: "valid" | "blocked" | "unavailable";
  warningIds: string[];
};
export type Acceptance = {
  selectionVersion: number;
  id: string;
  revisionId: string;
  contextSignature: string;
  validationId: string;
  validationSignature: string;
  warningAcknowledgements: string[];
};
function assertRevision(revision: Revision) {
  assertContextIntegrity(revision.context);
  if (revision.workspaceId !== revision.context.brief.workspaceId)
    throw new SocialPostError("NOT_FOUND", 404);
}
function assertSelection(
  revision: Revision,
  selection: Selection,
  expectedVersion: number,
  selected = true,
) {
  assertRevision(revision);
  if (
    selection.setId !== revision.setId ||
    selection.version !== expectedVersion ||
    (selected &&
      (selection.revisionId !== revision.id ||
        selection.variantId !== revision.variantId))
  )
    throw new SocialPostError("SELECTION_CONFLICT");
}
export function editRevision(
  current: Revision,
  selection: Selection,
  input: {
    expectedRevision: string;
    expectedSelectionVersion: number;
    revisionId: string;
    body: string;
  },
): { revision: Revision; selection: Selection } {
  assertSelection(current, selection, input.expectedSelectionVersion, false);
  if (input.expectedRevision !== current.id || input.revisionId === current.id)
    throw new SocialPostError("REVISION_CONFLICT");
  if (codePoints(input.body) > 12000)
    throw new SocialPostError("STORAGE_LIMIT", 413);
  const revision: Revision = {
    ...current,
    id: input.revisionId,
    parentId: current.id,
    body: textBody(input.body),
    origin: "edit",
  };
  return {
    revision,
    selection:
      selection.revisionId === current.id
        ? {
            ...selection,
            revisionId: revision.id,
            version: selection.version + 1,
          }
        : selection,
  };
}
export function selectRevision(
  revision: Revision,
  selection: Selection,
  expectedVersion: number,
): Selection {
  assertSelection(revision, selection, expectedVersion, false);
  return {
    ...selection,
    variantId: revision.variantId,
    revisionId: revision.id,
    version: selection.version + 1,
  };
}
// Preparation and adoption both bind the saved head, never the new editor head.
export function assertRecoveryTarget(
  current: Revision,
  selection: Selection,
  next: Context,
  live: LiveContext,
) {
  assertRevision(current);
  if (selection.setId !== current.setId)
    throw new SocialPostError("SELECTION_CONFLICT");
  if (
    next.use !== "revision_recovery" ||
    next.target?.variantId !== current.variantId ||
    next.target.revisionId !== current.id ||
    next.target.textHash !== textHash(current.body) ||
    next.target.selectionVersion !== selection.version
  )
    throw new SocialPostError("CONTEXT_USE_MISMATCH");
  if (
    canonical(current.context.brief) !== canonical(next.brief) ||
    current.context.mode !== next.mode ||
    canonical(current.context.examples.map((e) => e.ref)) !==
      canonical(next.examples.map((e) => e.ref))
  )
    throw new SocialPostError("RECOVERY_SCOPE_MISMATCH");
  if (live.workspaceId !== current.workspaceId || live.lineageQuarantined)
    throw new SocialPostError("SOURCE_QUARANTINED");
  for (const [refs, states, inspiration] of [
    [current.context.facts.map((f) => f.ref), live.facts, false],
    [current.context.rules.map((r) => r.ref), live.rules, false],
    [current.context.examples.map((e) => e.ref), live.examples, true],
  ] as const)
    for (const ref of refs) {
      const state = states.find((s) => s.ref.id === ref.id);
      if (
        !state?.permitted ||
        (inspiration && (!state.eligible || !sameRef(ref, state.ref)))
      )
        throw new SocialPostError("SOURCE_QUARANTINED");
    }
}

// Called under owner guards after loading the actual current variant head.
// The owner must atomically persist revision, CAS head/selection and mutation
// tombstone. These pure changes are not independently committed storage.
export function adoptRecovery(
  current: Revision,
  selection: Selection,
  next: Context,
  input: {
    expectedRevision: string;
    expectedSelectionVersion: number;
    revisionId: string;
    oldLive: LiveContext;
    newLive: LiveContext;
    now: number;
  },
): { revision: Revision; selection: Selection } {
  assertSelection(current, selection, input.expectedSelectionVersion, false);
  if (current.id !== input.expectedRevision || current.id === input.revisionId)
    throw new SocialPostError("REVISION_CONFLICT");
  assertLive(next, input.newLive, input.now);
  assertRecoveryTarget(current, selection, next, input.oldLive);
  const revision: Revision = {
    ...current,
    id: input.revisionId,
    parentId: current.id,
    context: next,
    origin: "context_adoption",
  };
  return {
    revision,
    selection:
      selection.revisionId === current.id
        ? {
            ...selection,
            revisionId: revision.id,
            version: selection.version + 1,
          }
        : selection,
  };
}

function currentValidation(
  revision: Revision,
  record: ValidationRecord,
  requiredCheckerPolicy: string,
) {
  if (
    !revision.body.trim() ||
    codePoints(revision.body) > cap(revision.context.brief.platform)
  )
    throw new SocialPostError("LOCAL_VALIDATION_BLOCKED", 422);
  if (
    record.state !== "valid" ||
    record.revisionId !== revision.id ||
    record.contextSignature !== revision.context.signature ||
    record.checkerPolicy !== requiredCheckerPolicy ||
    record.signature !==
      validationSignature(
        revision.context,
        revision.body,
        requiredCheckerPolicy,
      )
  )
    throw new SocialPostError("VALIDATION_REQUIRED");
}
export function acceptRevision(
  revision: Revision,
  selection: Selection,
  record: ValidationRecord,
  input: {
    expectedSelectionVersion: number;
    acceptanceId: string;
    acknowledgements: string[];
    requiredCheckerPolicy: string;
    live: LiveContext;
    now: number;
  },
): Acceptance {
  assertSelection(revision, selection, input.expectedSelectionVersion);
  assertLive(revision.context, input.live, input.now);
  currentValidation(revision, record, input.requiredCheckerPolicy);
  if (
    input.acknowledgements.length !== new Set(input.acknowledgements).size ||
    canonical([...new Set(input.acknowledgements)].sort()) !==
      canonical([...new Set(record.warningIds)].sort())
  )
    throw new SocialPostError("WARNING_ACKNOWLEDGEMENT_REQUIRED", 422);
  return {
    id: input.acceptanceId,
    selectionVersion: selection.version,
    revisionId: revision.id,
    contextSignature: revision.context.signature,
    validationId: record.id,
    validationSignature: record.signature,
    warningAcknowledgements: [...input.acknowledgements],
  };
}
export function copyEligible(
  revision: Revision,
  selection: Selection,
  record: ValidationRecord,
  acceptance: Acceptance | null,
  input: {
    expectedSelectionVersion: number;
    requiredCheckerPolicy: string;
    live: LiveContext;
    now: number;
  },
): string {
  assertSelection(revision, selection, input.expectedSelectionVersion);
  assertLive(revision.context, input.live, input.now);
  currentValidation(revision, record, input.requiredCheckerPolicy);
  if (
    !acceptance ||
    acceptance.selectionVersion !== selection.version ||
    acceptance.revisionId !== revision.id ||
    acceptance.contextSignature !== revision.context.signature ||
    acceptance.validationId !== record.id ||
    acceptance.validationSignature !== record.signature ||
    canonical([...new Set(acceptance.warningAcknowledgements)].sort()) !==
      canonical([...new Set(record.warningIds)].sort())
  )
    throw new SocialPostError("ACCEPTANCE_REQUIRED", 422);
  return revision.body;
}

export type ReplayTombstone = {
  inputHash: string;
  operationId: string;
  erased: boolean;
};
export function resolveReplay(
  input: unknown,
  existing: ReplayTombstone | null,
): { inputHash: string; operationId: string | null } {
  const inputHash = hash(input);
  if (!existing) return { inputHash, operationId: null };
  if (inputHash !== existing.inputHash)
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  if (existing.erased) throw new SocialPostError("ERASED_OPERATION", 410);
  return { inputHash, operationId: existing.operationId };
}
