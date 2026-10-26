import type {
  Acceptance,
  BillingState,
  CompletionDecision,
  Context,
  Draft,
  Fact,
  Finding,
  GenerationFingerprint,
  Mode,
  Resolution,
  Slot,
  TextRevision,
  ValidationIdentity,
  ValidationResult,
} from "./model";
import {
  briefSchema,
  codePointCount,
  normalizeText,
  prospectSchema,
} from "./schemas";

export { codePointCount, normalizeText } from "./schemas";

export const slotsForMode = (mode: Mode): readonly Slot[] =>
  mode === "connection_request"
    ? ["note"]
    : ["initial", "follow_up_1", "follow_up_2"];
export const capForSlot = (slot: Slot): number => (slot === "note" ? 200 : 800);
export function structuralFindings(text: string, slot: Slot): Finding[] {
  const findings: Finding[] = [];
  if (!normalizeText(text).trim())
    findings.push({
      id: "empty",
      code: "EMPTY",
      severity: "blocking",
      message: "Enter a message.",
    });
  if (codePointCount(text) > capForSlot(slot))
    findings.push({
      id: "cap",
      code: "OVER_LIMIT",
      severity: "blocking",
      message: `Maximum ${capForSlot(slot)} characters.`,
    });
  if (
    /\{\{[^}]*\}\}|\[[^\]\n]*(?:name|company|role|insert|placeholder|your|recipient)[^\]\n]*\]|<\s*(?:name|company|role|insert|placeholder|recipient)[^>]*>|\$\{[^}]*\}/i.test(
      text,
    )
  )
    findings.push({
      id: "placeholder",
      code: "PLACEHOLDER",
      severity: "blocking",
      message: "Replace template placeholders.",
    });
  return findings;
}
export function assertContextBudget(
  facts: readonly Fact[],
  otherText = "",
): void {
  if (
    facts.length > 20 ||
    new Set(facts.map((f) => f.id)).size !== facts.length ||
    codePointCount(
      otherText +
        facts
          .map(
            (f) =>
              `${f.subject}${f.attribute ?? ""}${f.text}${f.sourceLabel ?? ""}${f.sourceUrl ?? ""}`,
          )
          .join(""),
    ) > 8000
  )
    throw new Error("Context budget exceeded or duplicate facts.");
}
export function detectStructuredConflicts(facts: readonly Fact[]) {
  const groups = new Map<string, Fact[]>();
  for (const fact of facts)
    if (fact.classification === "confirmed" && fact.attribute) {
      const key = JSON.stringify([fact.subject, fact.attribute]);
      groups.set(key, [...(groups.get(key) ?? []), fact]);
    }
  return [...groups.entries()]
    .filter(
      ([, values]) =>
        new Set(values.map((v) => normalizeText(v.text))).size > 1,
    )
    .map(([, values]) => ({
      id: `structured:${values[0].id}:${values[1].id}`,
      factIds: values.map((v) => v.id),
      reason:
        "Conflicting confirmed values for the same subject and attribute.",
    }));
}
export function resolveContext(
  context: Context,
  resolutions: readonly Resolution[],
  newId: string,
): Context {
  if (
    newId === context.id ||
    resolutions.length !== context.conflicts.length ||
    new Set(resolutions.map((r) => r.conflictId)).size !== resolutions.length
  )
    throw new Error("Resolve every conflict explicitly into a new context.");
  const facts = new Map(context.facts.map((fact) => [fact.id, fact]));
  const decisions = new Map<string, "confirmed" | "excluded">();
  const replacements = new Map<string, Fact>();
  const remap = new Map<string, string>();
  const decide = (id: string, classification: "confirmed" | "excluded") => {
    const previous = decisions.get(id);
    if (previous && previous !== classification)
      throw new Error("Overlapping conflict resolutions disagree.");
    decisions.set(id, classification);
  };
  for (const conflict of context.conflicts) {
    const resolution = resolutions.find((r) => r.conflictId === conflict.id);
    if (!resolution || conflict.factIds.some((id) => !facts.has(id)))
      throw new Error("Unknown conflict or fact.");
    if (
      resolution.choice === "select" &&
      !conflict.factIds.includes(resolution.selectedFactId)
    )
      throw new Error("Selection must belong to the conflict.");
    const target =
      resolution.choice === "select"
        ? resolution.selectedFactId
        : resolution.choice === "replace"
          ? resolution.replacement.id
          : null;
    if (resolution.choice === "replace") {
      if (
        facts.has(resolution.replacement.id) ||
        replacements.has(resolution.replacement.id) ||
        resolution.replacement.classification !== "confirmed"
      )
        throw new Error("Clarification needs a new confirmed fact ID.");
      replacements.set(resolution.replacement.id, resolution.replacement);
    }
    for (const id of conflict.factIds) {
      decide(id, target === id ? "confirmed" : "excluded");
      if (target) {
        const prior = remap.get(id);
        if (prior && prior !== target)
          throw new Error(
            "Overlapping resolutions choose different assertions.",
          );
        remap.set(id, target);
      }
    }
  }
  for (const [id, classification] of decisions) {
    const fact = facts.get(id);
    if (fact) facts.set(id, { ...fact, classification });
  }
  for (const [id, fact] of replacements) facts.set(id, fact);
  assertContextBudget([...facts.values()]);
  const remaining = detectStructuredConflicts([...facts.values()]);
  // A semantic conflict can span different fields. Choosing a metrics fact
  // does not turn it into a recipient role or offer merely because the facts
  // appeared in one conflict. Only equivalent structured field assertions can
  // carry a required-field binding; otherwise it remains explicitly incomplete.
  const fieldTarget = (id: string): string => {
    const targetId = remap.get(id);
    const original = facts.get(id);
    const target = targetId ? facts.get(targetId) : undefined;
    return original &&
      target &&
      original.attribute &&
      original.subject === target.subject &&
      original.attribute === target.attribute
      ? target.id
      : id;
  };
  const requiredFactIds = [
    ...new Set(context.requiredFactIds.map(fieldTarget)),
  ];
  const fieldBindings = Object.fromEntries(
    Object.entries(context.fieldBindings).map(([field, id]) => [
      field,
      fieldTarget(id),
    ]),
  );
  const resolved: Context = {
    ...context,
    id: newId,
    parentContextId: context.id,
    facts: [...facts.values()],
    requiredFactIds,
    fieldBindings,
    resolutions,
    reviewVersion: 1,
    confirmedReviewVersion: null,
    status: remaining.length ? "blocked" : "pending",
    conflicts: remaining,
  };
  return {
    ...resolved,
    status: contextIsComplete(resolved) ? resolved.status : "incomplete",
  };
}
function resolvedFields(context: Context) {
  const value = (field: keyof Context["fieldBindings"]) =>
    context.facts.find(
      (fact) =>
        fact.id === context.fieldBindings[field] &&
        fact.classification === "confirmed",
    )?.text ?? "";
  return {
    brief: {
      sender: value("sender"),
      offer: value("offer"),
      audience: value("audience"),
      cta: value("cta"),
      tone: value("tone"),
      language: "en" as const,
      facts: [],
    },
    prospect: {
      name: value("recipient_name"),
      role: value("recipient_role"),
      company: value("recipient_company"),
      facts: [],
    },
  };
}
export function contextIsComplete(context: Context): boolean {
  const fields = resolvedFields(context);
  try {
    assertContextBudget(context.facts);
  } catch {
    return false;
  }
  return (
    briefSchema.safeParse(fields.brief).success &&
    prospectSchema.safeParse(fields.prospect).success &&
    context.requiredFactIds.every((id) =>
      context.facts.some(
        (fact) => fact.id === id && fact.classification === "confirmed",
      ),
    )
  );
}
export function confirmContext(
  context: Context,
  expectedReviewVersion: number,
): Context {
  if (
    !contextIsComplete(context) ||
    context.status !== "clear" ||
    context.conflicts.length ||
    context.reviewVersion !== expectedReviewVersion
  )
    throw new Error("Review the exact complete clear context first.");
  return { ...context, confirmedReviewVersion: expectedReviewVersion };
}
export const confirmedEvidence = (context: Context): readonly Fact[] =>
  context.facts.filter((fact) => fact.classification === "confirmed");
/** Build the only data projection a provider should receive; history stays in persistence. */
export function providerContext(context: Context) {
  if (
    !contextIsComplete(context) ||
    context.status !== "clear" ||
    context.conflicts.length ||
    context.confirmedReviewVersion !== context.reviewVersion
  )
    throw new Error("Confirm complete conflict-free context before dispatch.");
  return projectContext(context, confirmedEvidence(context));
}
/** Pre-confirmation review sees classifications, never excluded history or resolutions. */
export function reviewContext(context: Context) {
  return projectContext(
    context,
    context.facts.filter((fact) => fact.classification !== "excluded"),
  );
}
function projectContext(context: Context, facts: readonly Fact[]) {
  const fields = resolvedFields(context);
  return {
    id: context.id,
    workspaceId: context.workspaceId,
    prospectId: context.prospectId,
    reviewVersion: context.reviewVersion,
    brief: fields.brief,
    prospect: fields.prospect,
    facts,
  };
}
export function assertReviewReferences(
  context: Context,
  review: {
    conflicts: readonly { factIds: readonly string[] }[];
    mappings: readonly { factIds: readonly string[] }[];
  },
): void {
  const selected = new Set(confirmedEvidence(context).map((f) => f.id));
  for (const item of [...review.conflicts, ...review.mappings])
    if (!item.factIds.length || item.factIds.some((id) => !selected.has(id)))
      throw new Error("Review references unknown or non-evidence facts.");
}
export function precedingRevisions(
  draft: Draft,
  slot: Slot,
): readonly TextRevision[] {
  const order = slotsForMode(draft.mode);
  const index = order.indexOf(slot);
  if (index < 0) throw new Error("Slot does not belong to mode.");
  return order.slice(0, index).map((s) => {
    const selected = draft.selected[s];
    if (!selected) throw new Error("Select preceding messages first.");
    return selected;
  });
}
export function affectedSlots(mode: Mode, slot: Slot): readonly Slot[] {
  const order = slotsForMode(mode);
  const index = order.indexOf(slot);
  if (index < 0) throw new Error("Invalid slot.");
  return order.slice(index);
}
export function selectRevision(
  draft: Draft,
  revision: TextRevision,
  expectedVersion: number,
): Draft {
  if (
    draft.version !== expectedVersion ||
    revision.draftId !== draft.id ||
    !slotsForMode(draft.mode).includes(revision.slot)
  )
    throw new Error("Stale version or foreign revision.");
  if (draft.selected[revision.slot]?.id === revision.id) return draft;
  const acceptances = { ...draft.acceptances };
  for (const slot of affectedSlots(draft.mode, revision.slot))
    delete acceptances[slot];
  return {
    ...draft,
    version: draft.version + 1,
    selected: { ...draft.selected, [revision.slot]: revision },
    acceptances,
  };
}
export function adoptContext(
  draft: Draft,
  context: Context,
  expectedVersion: number,
): Draft {
  if (
    draft.version !== expectedVersion ||
    draft.workspaceId !== context.workspaceId ||
    draft.prospectId !== context.prospectId
  )
    throw new Error("Stale version or prospect/context mismatch.");
  if (
    !contextIsComplete(context) ||
    context.status !== "clear" ||
    context.confirmedReviewVersion !== context.reviewVersion ||
    context.conflicts.length
  )
    throw new Error("Confirm reviewed context first.");
  return {
    ...draft,
    version: draft.version + 1,
    contextId: context.id,
    contextEpoch: draft.contextEpoch + 1,
    acceptances: {},
  };
}
export function validationIdentity(
  draft: Draft,
  context: Context,
  slot: Slot,
  validatorVersion: string,
): ValidationIdentity {
  const revision = draft.selected[slot];
  if (
    !revision ||
    context.id !== draft.contextId ||
    context.workspaceId !== draft.workspaceId ||
    context.prospectId !== draft.prospectId
  )
    throw new Error("Missing selection or foreign context.");
  return {
    workspaceId: draft.workspaceId,
    draftId: draft.id,
    slot,
    textRevisionId: revision.id,
    contextId: context.id,
    contextReviewVersion: context.reviewVersion,
    precedingRevisionIds: precedingRevisions(draft, slot).map((r) => r.id),
    validatorVersion,
  };
}
export const canonicalValidationIdentity = (id: ValidationIdentity): string =>
  JSON.stringify([
    id.workspaceId,
    id.draftId,
    id.slot,
    id.textRevisionId,
    id.contextId,
    id.contextReviewVersion,
    id.precedingRevisionIds,
    id.validatorVersion,
  ]);
export const canonicalContextReviewIdentity = (
  context: Context,
  contentDigest: string,
): string =>
  JSON.stringify([
    context.workspaceId,
    context.id,
    contentDigest,
    context.reviewVersion,
    context.reviewerVersion,
  ]);
export function acceptanceEligibility(
  draft: Draft,
  context: Context,
  slot: Slot,
  activeValidatorVersion: string,
  validation: ValidationResult | undefined,
  acknowledgedWarningIds: readonly string[],
): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const selected = draft.selected[slot];
  if (!selected) return { eligible: false, reasons: ["Select a message."] };
  reasons.push(
    ...structuralFindings(selected.text, slot).map((f) => f.message),
  );
  if (
    !contextIsComplete(context) ||
    context.status !== "clear" ||
    context.conflicts.length ||
    context.confirmedReviewVersion !== context.reviewVersion
  )
    reasons.push("Review and confirm current context.");
  let identity: ValidationIdentity;
  try {
    identity = validationIdentity(draft, context, slot, activeValidatorVersion);
  } catch {
    return {
      eligible: false,
      reasons: [...reasons, "Context or sequence dependencies changed."],
    };
  }
  if (
    validation?.status !== "pass" ||
    canonicalValidationIdentity(validation.identity) !==
      canonicalValidationIdentity(identity)
  )
    reasons.push("Validate the current text and sequence.");
  else {
    try {
      assertReviewReferences(context, {
        conflicts: [],
        mappings: validation.mappings,
      });
    } catch {
      reasons.push("Review references unsupported facts.");
    }
    if (validation.findings.some((f) => f.severity === "blocking"))
      reasons.push("Resolve blocking findings.");
    if (
      validation.findings.some(
        (f) =>
          f.severity === "advisory" && !acknowledgedWarningIds.includes(f.id),
      )
    )
      reasons.push("Acknowledge current warnings.");
  }
  return { eligible: !reasons.length, reasons };
}
export function acceptedEligibility(
  draft: Draft,
  context: Context,
  slot: Slot,
  activeValidatorVersion: string,
  validation: ValidationResult | undefined,
): boolean {
  const accepted = draft.acceptances[slot];
  return (
    !!accepted &&
    !!validation &&
    accepted.validationId === validation.id &&
    canonicalValidationIdentity(accepted.identity) ===
      canonicalValidationIdentity(validation.identity) &&
    acceptanceEligibility(
      draft,
      context,
      slot,
      activeValidatorVersion,
      validation,
      accepted.acknowledgedWarningIds,
    ).eligible
  );
}
/** Explicit user acceptance only. A completed review never invokes this transition itself. */
export function acceptRevision(
  draft: Draft,
  context: Context,
  slot: Slot,
  validatorVersion: string,
  validation: ValidationResult,
  acknowledgedWarningIds: readonly string[],
  acceptanceId: string,
  expectedVersion: number,
): Draft {
  if (draft.version !== expectedVersion)
    throw new Error("Stale draft version.");
  const eligibility = acceptanceEligibility(
    draft,
    context,
    slot,
    validatorVersion,
    validation,
    acknowledgedWarningIds,
  );
  if (!eligibility.eligible) throw new Error(eligibility.reasons.join(" "));
  const acceptance: Acceptance = {
    id: acceptanceId,
    identity: validationIdentity(draft, context, slot, validatorVersion),
    validationId: validation.id,
    acknowledgedWarningIds: [...new Set(acknowledgedWarningIds)],
  };
  return {
    ...draft,
    version: draft.version + 1,
    acceptances: { ...draft.acceptances, [slot]: acceptance },
  };
}
export function exportText(
  draft: Draft,
  context: Context,
  activeValidatorVersion: string,
  validations: Readonly<Partial<Record<Slot, ValidationResult>>>,
  scope: "selected_note" | "sequence" | "step",
  step?: Slot,
): string {
  let slots: readonly Slot[];
  if (scope === "selected_note" && draft.mode === "connection_request")
    slots = ["note"];
  else if (scope === "sequence" && draft.mode === "existing_connection")
    slots = slotsForMode(draft.mode);
  else if (
    scope === "step" &&
    draft.mode === "existing_connection" &&
    step &&
    slotsForMode(draft.mode).includes(step)
  )
    slots = [step];
  else throw new Error("Export scope does not match mode.");
  if (
    slots.some(
      (slot) =>
        !acceptedEligibility(
          draft,
          context,
          slot,
          activeValidatorVersion,
          validations[slot],
        ),
    )
  )
    throw new Error("Current revisions must be accepted.");
  return slots.map((slot) => draft.selected[slot]?.text ?? "").join("\n\n");
}
export function generationFingerprint(
  draft: Draft,
  context: Context,
  generatorVersion: string,
  requested: readonly Slot[],
): GenerationFingerprint {
  const validSlots = slotsForMode(draft.mode);
  if (
    !requested.length ||
    new Set(requested).size !== requested.length ||
    requested.some((slot) => !validSlots.includes(slot)) ||
    context.id !== draft.contextId ||
    context.prospectId !== draft.prospectId ||
    context.workspaceId !== draft.workspaceId
  )
    throw new Error("Invalid generation dependencies.");
  const slots = validSlots.filter((slot) => requested.includes(slot));
  const preceding =
    slots.length === 1
      ? precedingRevisions(draft, slots[0]).map((r) => r.id)
      : [];
  return {
    draftId: draft.id,
    prospectId: draft.prospectId,
    mode: draft.mode,
    contextId: context.id,
    contextReviewVersion: context.reviewVersion,
    contextEpoch: draft.contextEpoch,
    generatorVersion,
    slots,
    targetRevisionIds: slots.map((slot) => draft.selected[slot]?.id ?? null),
    precedingRevisionIds: preceding,
  };
}
export const canonicalGenerationFingerprint = (
  id: GenerationFingerprint,
): string =>
  JSON.stringify([
    id.draftId,
    id.prospectId,
    id.mode,
    id.contextId,
    id.contextReviewVersion,
    id.contextEpoch,
    id.generatorVersion,
    id.slots,
    id.targetRevisionIds,
    id.precedingRevisionIds,
  ]);
export function completionDecision(input: {
  captured: GenerationFingerprint;
  current: GenerationFingerprint;
  deleted: boolean;
  access: boolean;
  conflict: boolean;
  outputValid: boolean;
  billing: BillingState;
}): CompletionDecision {
  let disposition: CompletionDecision["disposition"] = "publish";
  if (input.deleted) disposition = "discard_deleted";
  else if (!input.access) disposition = "discard_access_revoked";
  else if (input.conflict) disposition = "blocked";
  else if (
    input.captured.contextId !== input.current.contextId ||
    input.captured.contextEpoch !== input.current.contextEpoch ||
    input.captured.contextReviewVersion !==
      input.current.contextReviewVersion ||
    input.captured.generatorVersion !== input.current.generatorVersion ||
    input.captured.draftId !== input.current.draftId ||
    input.captured.prospectId !== input.current.prospectId ||
    input.captured.mode !== input.current.mode
  )
    disposition = "discard_obsolete_context";
  else if (
    JSON.stringify([
      input.captured.slots,
      input.captured.targetRevisionIds,
      input.captured.precedingRevisionIds,
    ]) !==
    JSON.stringify([
      input.current.slots,
      input.current.targetRevisionIds,
      input.current.precedingRevisionIds,
    ])
  )
    disposition = "discard_obsolete_text";
  else if (!input.outputValid) disposition = "failed";
  if (
    disposition === "publish" &&
    (input.billing === "released" || input.billing === "reversed")
  )
    disposition = "failed";
  const publish = disposition === "publish";
  const next =
    input.billing === "settle_unknown"
      ? "reconcile_settle"
      : publish
        ? input.billing === "debited"
          ? "publish"
          : input.billing === "reserved"
            ? "settle"
            : "finish"
        : input.billing === "debited"
          ? "reverse"
          : input.billing === "reserved"
            ? "release"
            : "finish";
  return {
    disposition,
    terminalState:
      next !== "publish" && next !== "finish"
        ? null
        : publish
          ? "succeeded"
          : disposition === "blocked"
            ? "blocked"
            : disposition === "failed"
              ? "failed"
              : "cancelled",
    charge: publish ? "quoted_once" : "zero",
    next,
  };
}
export function checkGenerationShape(
  mode: Mode,
  candidates: readonly {
    slot: Slot;
    text: string;
    factIds: readonly string[];
  }[],
  context: Context,
  selectiveSlot?: Slot,
): void {
  const expected = selectiveSlot
    ? [selectiveSlot]
    : mode === "connection_request"
      ? ["note", "note", "note"]
      : slotsForMode(mode);
  if (selectiveSlot && !slotsForMode(mode).includes(selectiveSlot))
    throw new Error("Invalid selective slot.");
  if (
    candidates.length !== expected.length ||
    candidates.some(
      (c, index) =>
        c.slot !== expected[index] || structuralFindings(c.text, c.slot).length,
    )
  )
    throw new Error("Invalid mode output shape or text.");
  const evidence = new Set(confirmedEvidence(context).map((f) => f.id));
  if (candidates.some((c) => c.factIds.some((id) => !evidence.has(id))))
    throw new Error("Unknown or unsupported source reference.");
}
