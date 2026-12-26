import { createHash } from "node:crypto";
import {
  type Candidate,
  type Context,
  type ContextInput,
  contextInputSchema,
  generationSchema,
  type LiveContext,
  type Preparation,
  type Ref,
  SocialPostError,
} from "./contracts";

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (
      encoded === undefined ||
      (typeof value === "number" && !Number.isFinite(value))
    )
      throw new SocialPostError("INVALID_CANONICAL_INPUT", 400);
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (Object.getPrototypeOf(value) !== Object.prototype)
    throw new SocialPostError("INVALID_CANONICAL_INPUT", 400);
  const object = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`)
      .join(",") +
    "}"
  );
}
export function hash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function textBody(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
export const textHash = (text: string) => hash(textBody(text));
export const codePoints = (text: string) => Array.from(textBody(text)).length;
export const cap = (platform: "linkedin" | "x") =>
  platform === "x" ? 280 : 3000;
export function uniqueIds(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export function sameRef(a: Ref, b: Ref): boolean {
  return canonical(a) === canonical(b);
}

export function assertBrandContext(
  subject: ContextInput["brief"]["subject"],
  facts: ContextInput["facts"],
  rules: ContextInput["rules"],
): void {
  if (
    !uniqueIds(facts.map((f) => f.ref.id)) ||
    !uniqueIds(rules.map((r) => r.ref.id))
  )
    throw new SocialPostError("DUPLICATE_CONTEXT_ID", 422);
  if (
    !facts.some((f) => f.kind === "identity") ||
    !facts.some((f) => f.kind === "business_summary")
  )
    throw new SocialPostError("BRAND_CONTEXT_REQUIRED", 422);
  if (
    facts.some(
      (f) =>
        f.subject.brandId !== subject.brandId ||
        (f.subject.productId !== null &&
          f.subject.productId !== subject.productId) ||
        (f.subject.speakerId !== null &&
          f.subject.speakerId !== subject.speakerId),
    )
  )
    throw new SocialPostError("FACT_SCOPE_MISMATCH", 422);
  for (const rule of rules) {
    if (
      rule.mandatory &&
      (rule.enforcement === "semantic" ? !rule.externalText : !rule.literal)
    )
      throw new SocialPostError("MANDATORY_RULE_UNAVAILABLE", 503);
  }
}

export function assertFactValidity(
  facts: ContextInput["facts"],
  now: number,
): void {
  if (!Number.isFinite(now)) throw new SocialPostError("INVALID_CLOCK", 500);
  if (
    facts.some(
      (f) =>
        (f.validUntil !== null && Date.parse(f.validUntil) <= now) ||
        (f.validFrom !== null && Date.parse(f.validFrom) > now),
    )
  )
    throw new SocialPostError("FACT_EXPIRED", 422);
}

// Internal pure constructor. The caller must authorize owner exports in AppTx;
// this function cannot establish membership, rights or factual truth by itself.
export function confirmedContext(raw: ContextInput): Context {
  const input = contextInputSchema.parse(raw);
  const { brief, examples, facts, rules } = input;
  assertBrandContext(brief.subject, facts, rules);
  if (!uniqueIds(examples.map((e) => e.ref.id)))
    throw new SocialPostError("DUPLICATE_CONTEXT_ID", 422);
  if (
    input.use === "generation"
      ? input.target !== null || input.generationAdmissionUntil === null
      : input.target === null || input.generationAdmissionUntil !== null
  )
    throw new SocialPostError("CONTEXT_USE_MISMATCH", 422);
  if (
    input.use === "generation" &&
    (Date.parse(input.generationAdmissionUntil ?? "") <=
      Date.parse(input.confirmedAt) ||
      Date.parse(input.generationAdmissionUntil ?? "") >
        Date.parse(input.confirmedAt) + 30 * 60_000)
  )
    throw new SocialPostError("INVALID_ADMISSION_WINDOW", 422);
  if (input.mode === "rag" ? examples.length < 2 : examples.length !== 0)
    throw new SocialPostError("INSUFFICIENT_EXAMPLES", 422);
  const authors = new Map<string, number>();
  for (const example of examples) {
    if (
      example.platform !== brief.platform ||
      codePoints(example.body) > 5000 ||
      input.exclusions.includes(example.ref.id)
    )
      throw new SocialPostError("INVALID_EXAMPLE", 422);
    if (example.authorId)
      authors.set(example.authorId, (authors.get(example.authorId) ?? 0) + 1);
  }
  if (
    !uniqueIds(examples.map((e) => e.canonicalId)) ||
    [...authors.values()].some((n) => n > 2)
  )
    throw new SocialPostError("EXAMPLE_DIVERSITY_REQUIRED", 422);
  return freeze({ ...input, signature: hash(input) });
}

export function assertContextIntegrity(context: Context): void {
  const { signature, ...input } = context;
  if (hash(input) !== signature) throw new SocialPostError("CONTEXT_STALE");
}

export function assertLive(
  context: Context,
  live: LiveContext,
  now: number,
  generation = false,
): void {
  assertContextIntegrity(context);
  if (live.workspaceId !== context.brief.workspaceId)
    throw new SocialPostError("NOT_FOUND", 404);
  if (live.lineageQuarantined) throw new SocialPostError("SOURCE_QUARANTINED");
  for (const [refs, current, inspiration] of [
    [context.facts.map((f) => f.ref), live.facts, false],
    [context.rules.map((r) => r.ref), live.rules, false],
    [context.examples.map((e) => e.ref), live.examples, true],
  ] as const) {
    if (!uniqueIds(current.map((state) => state.ref.id)))
      throw new SocialPostError("SOURCE_QUARANTINED");
    for (const ref of refs) {
      const state = current.find((x) => x.ref.id === ref.id);
      if (state?.permitted !== true)
        throw new SocialPostError("SOURCE_QUARANTINED");
      if (state.eligible !== true || !sameRef(ref, state.ref))
        throw new SocialPostError(
          inspiration ? "SOURCE_QUARANTINED" : "CONTEXT_STALE",
        );
    }
  }
  if (
    live.mandatoryRuleFingerprint !== context.mandatoryRuleFingerprint ||
    live.bindingVersion !== context.bindingVersion ||
    live.requiredPolicyVersion !== context.policyVersion
  )
    throw new SocialPostError("CONTEXT_STALE");
  assertFactValidity(context.facts, now);
  if (generation) {
    if (context.use !== "generation")
      throw new SocialPostError("CONTEXT_USE_MISMATCH");
    if (
      live.briefRevision !== context.brief.revision ||
      live.briefHeadVersion !== context.brief.headVersion
    )
      throw new SocialPostError("CONTEXT_STALE");
    if (Date.parse(context.generationAdmissionUntil ?? "") <= now)
      throw new SocialPostError("CONTEXT_EXPIRED");
  }
}

export function validateCandidates(
  raw: unknown,
  context: Context,
  targetSlot?: number,
): Candidate[] {
  const { variants } = generationSchema.parse(raw);
  const slots = targetSlot === undefined ? [1, 2, 3] : [targetSlot];
  if (
    variants.length !== slots.length ||
    !uniqueIds(variants.map((v) => String(v.slot))) ||
    slots.some((s) => !variants.some((v) => v.slot === s))
  )
    throw new SocialPostError("INVALID_OUTPUT_SET", 422);
  const facts = new Set(context.facts.map((f) => f.ref.id));
  const patterns = new Set(context.examples.flatMap((e) => e.patternIds));
  const normalized = variants.map((v) =>
    textBody(v.text).normalize("NFC").replace(/\s+/gu, " ").trim(),
  );
  if (!uniqueIds(normalized))
    throw new SocialPostError("DUPLICATE_OUTPUT", 422);
  for (const variant of variants) {
    if (
      codePoints(variant.text) > 12000 ||
      variant.proposedFactRefs.some((id) => !facts.has(id)) ||
      variant.proposedPatternRefs.some((id) => !patterns.has(id))
    )
      throw new SocialPostError("INVALID_OUTPUT_REFERENCE", 422);
  }
  return variants.map((v) => ({ ...v, text: textBody(v.text) }));
}

export function relevantExamples(
  result: Preparation,
  exampleIds: readonly string[],
  factIds: readonly string[],
): string[] {
  if (
    result.conflicts.some((c) =>
      c.factIds.some((id) => !factIds.includes(id)),
    ) ||
    result.relevance.some((r) => !exampleIds.includes(r.exampleId)) ||
    !uniqueIds(result.relevance.map((r) => r.exampleId)) ||
    result.relevance.length !== exampleIds.length
  )
    throw new SocialPostError("INVALID_PREPARATION_REFERENCES", 422);
  if (result.conflicts.length)
    throw new SocialPostError("CONTEXT_CONFLICT", 422);
  return result.relevance
    .filter(
      (r) =>
        ["direct", "transferable"].includes(r.topic) &&
        (["same", "adjacent"].includes(r.audience) ||
          ["same", "compatible"].includes(r.objective)),
    )
    .map((r) => r.exampleId);
}

// Preview evidence is intentionally unsigned for dispatch. Only confirmation
// may create an admission window, and recovery never receives one.
export function sealPreview(
  input: Omit<ContextInput, "confirmedAt" | "generationAdmissionUntil">,
  id: string,
  now: number,
): Context {
  assertFactValidity(input.facts, now);
  const until = Math.min(
    now + 30 * 60_000,
    ...input.facts.map((f) =>
      f.validUntil ? Date.parse(f.validUntil) : Infinity,
    ),
  );
  return confirmedContext({
    ...input,
    id,
    confirmedAt: new Date(now).toISOString(),
    generationAdmissionUntil:
      input.use === "generation" ? new Date(until).toISOString() : null,
  });
}

export function reviewedExamples(
  result: Preparation,
  candidates: readonly Omit<ContextInput["examples"][number], "relevant">[],
  input: Pick<ContextInput, "facts" | "mode" | "brief" | "exclusions" | "use">,
): ContextInput["examples"] {
  const ids = candidates.map((e) => e.ref.id);
  if (
    !uniqueIds(ids) ||
    !uniqueIds(input.exclusions) ||
    (input.mode === "brand_only" && ids.length) ||
    candidates.some(
      (e) =>
        e.platform !== input.brief.platform ||
        input.exclusions.includes(e.ref.id) ||
        codePoints(e.body) > 5000,
    )
  )
    throw new SocialPostError("INVALID_EXAMPLE", 422);
  const relevant = new Set(
    relevantExamples(
      result,
      ids,
      input.facts.map((f) => f.ref.id),
    ),
  );
  const kept: ContextInput["examples"] = [];
  const canonicals = new Set<string>();
  const authors = new Map<string, number>();
  for (const example of candidates) {
    if (!relevant.has(example.ref.id) || canonicals.has(example.canonicalId))
      continue;
    if (example.authorId) {
      const count = authors.get(example.authorId) ?? 0;
      if (count >= 2) continue;
      authors.set(example.authorId, count + 1);
    }
    canonicals.add(example.canonicalId);
    kept.push({ ...example, relevant: true });
    if (kept.length === 5) break;
  }
  if (input.use === "revision_recovery" && kept.length !== candidates.length)
    throw new SocialPostError("RECOVERY_SCOPE_MISMATCH", 422);
  if (input.mode === "rag" && kept.length < 2)
    throw new SocialPostError("INSUFFICIENT_EXAMPLES", 422);
  return kept;
}
