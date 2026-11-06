import {
  canonical,
  cap,
  codePoints,
  hash,
  textBody,
  uniqueIds,
} from "./context";
import {
  type Context,
  type ModelValidation,
  SocialPostError,
  validationSchema,
} from "./contracts";

/** Actual line/paragraph/list shape, independent of model-supplied role labels. */
export function postFormatting(
  text: string,
): Array<{ blank: boolean; prefix: string | null }> {
  return textBody(text)
    .split("\n")
    .map((line) => ({
      blank: line.trim().length === 0,
      prefix: line.match(/^\s*((?:[-*•‣→✓✅]|\d+[.)])\s+)/u)?.[1] ?? null,
    }));
}

export type Finding = { code: string; sourceId?: string };
export type CopyException = {
  contextSignature: string;
  sourceId: string;
  passage: string;
};
export function words(text: string): string[] {
  return (
    text
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
function equalAt(a: string[], b: string[], offset: number): boolean {
  return b.every((token, index) => a[offset + index] === token);
}
export function copied(
  context: Context,
  body: string,
  exceptions: readonly CopyException[] = [],
): Finding[] {
  if (codePoints(body) > 12000) throw new SocialPostError("STORAGE_LIMIT", 413);
  const candidate = words(body);
  const findings: Finding[] = [];
  for (const example of context.examples) {
    const source = words(example.body);
    if (source.length < 4) continue;
    const allowed = exceptions
      .filter(
        (e) =>
          e.sourceId === example.ref.id &&
          e.contextSignature === context.signature,
      )
      .map((e) => words(e.passage))
      .filter((w) => w.length > 0);
    const protectedPairs = new Set<number>();
    for (const passage of allowed) {
      if (passage.length > source.length || passage.length > candidate.length)
        continue;
      const sourceOffsets: number[] = [],
        candidateOffsets: number[] = [];
      for (let j = 0; j + passage.length <= source.length; j++)
        if (equalAt(source, passage, j)) sourceOffsets.push(j);
      for (let i = 0; i + passage.length <= candidate.length; i++)
        if (equalAt(candidate, passage, i)) candidateOffsets.push(i);
      for (const i of candidateOffsets)
        for (const j of sourceOffsets)
          for (let k = 0; k < passage.length; k++)
            protectedPairs.add((i + k) * source.length + j + k);
    }
    const shortExempt = allowed.some(
      (w) => w.length === source.length && equalAt(source, w, 0),
    );
    let previous = new Uint32Array(source.length + 1);
    let previousUnprotected = new Uint32Array(source.length + 1);
    let violation = false;
    for (let i = 0; i < candidate.length && !violation; i++) {
      const current = new Uint32Array(source.length + 1);
      const unprotected = new Uint32Array(source.length + 1);
      for (let j = 0; j < source.length && !violation; j++) {
        if (candidate[i] !== source[j]) continue;
        current[j + 1] = previous[j] + 1;
        unprotected[j + 1] = protectedPairs.has(i * source.length + j)
          ? 0
          : previousUnprotected[j] + 1;
        if (
          unprotected[j + 1] >= 12 ||
          (source.length <= 11 &&
            j === source.length - 1 &&
            current[j + 1] >= source.length &&
            !shortExempt)
        )
          violation = true;
      }
      previous = current;
      previousUnprotected = unprotected;
    }
    if (violation)
      findings.push({ code: "SOURCE_COPY", sourceId: example.ref.id });
  }
  return findings;
}

export function localChecks(
  context: Context,
  rawText: string,
  allowedUrls: readonly string[] = [],
  exceptions: readonly CopyException[] = [],
): Finding[] {
  const text = textBody(rawText);
  const findings: Finding[] = [];
  if (!text.trim()) findings.push({ code: "EMPTY_TEXT" });
  if (codePoints(text) > 12000) findings.push({ code: "STORAGE_LIMIT" });
  if (codePoints(text) > cap(context.brief.platform))
    findings.push({ code: "LENGTH_LIMIT" });
  if (findings.length) return findings;
  if (
    Array.from(text).some((c) => {
      const point = c.codePointAt(0) ?? 0;
      return (
        (point < 32 && point !== 9 && point !== 10) ||
        point === 127 ||
        (point >= 0xd800 && point <= 0xdfff)
      );
    })
  )
    findings.push({ code: "INVALID_TEXT_CHARACTERS" });
  if (
    /\{\{\s*(brand|product|audience|cta|insert)[^}]*\}\}|\[INSERT_[A-Z_]+\]/iu.test(
      text,
    )
  )
    findings.push({ code: "UNRESOLVED_TEMPLATE" });
  for (const rule of context.rules) {
    if (!rule.mandatory || rule.enforcement === "semantic") continue;
    if (!rule.literal)
      findings.push({
        code: "MANDATORY_RULE_UNAVAILABLE",
        sourceId: rule.ref.id,
      });
    else if (
      (rule.enforcement === "require_literal") !==
      text.includes(rule.literal)
    )
      findings.push({ code: "MANDATORY_RULE", sourceId: rule.ref.id });
  }
  const urls = text.match(/\bhttps?:\/\/[^\s<>]+/giu) ?? [];
  for (const url of urls) {
    if (!allowedUrls.includes(url))
      findings.push({ code: "URL_NOT_PERMITTED" });
  }
  return [...findings, ...copied(context, text, exceptions)];
}

export function modelFindings(
  context: Context,
  rawText: string,
  rawResult: ModelValidation,
): Finding[] {
  const result = validationSchema.parse(rawResult);
  const text = Array.from(textBody(rawText));
  const findings: Finding[] = [];
  for (const claim of result.claims) {
    if (
      claim.end <= claim.start ||
      claim.end > text.length ||
      text.slice(claim.start, claim.end).join("") !== claim.quote
    )
      throw new SocialPostError("INVALID_CLAIM_SPAN", 422);
    const facts = claim.factIds.map((id) =>
      context.facts.find((f) => f.ref.id === id),
    );
    if (facts.some((f) => !f) || !uniqueIds(claim.factIds))
      throw new SocialPostError("INVALID_FACT_REFERENCE", 422);
    if (
      claim.verdict === "supported" &&
      (!facts.length ||
        facts.some(
          (f) => f && canonical(f.subject) !== canonical(claim.subject),
        ))
    )
      findings.push({ code: "CLAIM_SCOPE_MISMATCH" });
    if (["unsupported", "uncertain"].includes(claim.verdict))
      findings.push({ code: "UNSUPPORTED_CLAIM" });
  }
  const semanticRules = context.rules.filter(
    (r) => r.enforcement === "semantic" && r.externalText !== null,
  );
  if (
    !uniqueIds(result.rules.map((r) => r.ruleId)) ||
    result.rules.some(
      (r) => !semanticRules.some((known) => known.ref.id === r.ruleId),
    ) ||
    semanticRules.some(
      (r) => r.mandatory && !result.rules.some((x) => x.ruleId === r.ref.id),
    )
  )
    throw new SocialPostError("INCOMPLETE_RULE_CHECK", 422);
  for (const verdict of result.rules) {
    if (
      semanticRules.some((r) => r.ref.id === verdict.ruleId && r.mandatory) &&
      verdict.verdict !== "pass"
    )
      findings.push({ code: "MANDATORY_RULE", sourceId: verdict.ruleId });
  }
  if (
    !uniqueIds(result.originality.map((r) => r.exampleId)) ||
    result.originality.length !== context.examples.length ||
    result.originality.some(
      (r) => !context.examples.some((e) => e.ref.id === r.exampleId),
    )
  )
    throw new SocialPostError("INCOMPLETE_ORIGINALITY_CHECK", 422);
  for (const verdict of result.originality)
    if (verdict.verdict !== "distinct")
      findings.push({
        code: "SEMANTIC_SOURCE_COPY",
        sourceId: verdict.exampleId,
      });
  if (result.structure.score < 0.8 || result.structure.notes.length)
    findings.push({ code: "STRUCTURE_FIDELITY_FAILED" });
  if (context.referenceAdaptation) {
    const expected = context.referenceAdaptation.structure;
    const actual = result.structure.sections ?? [];
    const points = Array.from(textBody(rawText));
    let cursor = 0;
    const exact =
      actual.length === expected.length &&
      actual.every((section, index) => {
        const valid =
          section.role === expected[index].role &&
          section.format === expected[index].format &&
          section.purpose === expected[index].purpose &&
          section.start >= cursor &&
          section.end > section.start &&
          section.end <= points.length &&
          points.slice(section.start, section.end).join("") === section.quote;
        if (valid) cursor = section.end;
        return valid;
      });
    if (!exact) findings.push({ code: "STRUCTURE_MAPPING_FAILED" });
    if (
      context.referenceAdaptation.formatting &&
      canonical(postFormatting(rawText)) !==
        canonical(context.referenceAdaptation.formatting)
    )
      findings.push({ code: "STRUCTURE_FORMATTING_FAILED" });
  }
  return findings;
}
export function validationSignature(
  context: Context,
  text: string,
  checkerPolicy: string,
): string {
  return hash({
    context: context.signature,
    text: textBody(text),
    checkerPolicy,
  });
}

// Models can quote accurately while miscounting Unicode offsets. Repair only
// uniquely identifiable exact quotations; all ambiguous/invented spans still fail.
export function groundModelValidationSpans(
  text: string,
  result: ModelValidation,
): ModelValidation {
  const points = Array.from(textBody(text));
  const ground = <T extends { start: number; end: number; quote: string }>(
    span: T,
  ): T => {
    if (
      span.start >= 0 &&
      span.end > span.start &&
      span.end <= points.length &&
      points.slice(span.start, span.end).join("") === span.quote
    )
      return span;
    const quote = Array.from(span.quote);
    if (!quote.length) return span;
    const matches: number[] = [];
    for (let i = 0; i + quote.length <= points.length; i++) {
      if (points.slice(i, i + quote.length).join("") === span.quote)
        matches.push(i);
    }
    return matches.length === 1
      ? { ...span, start: matches[0], end: matches[0] + quote.length }
      : span;
  };
  return {
    ...result,
    claims: result.claims.map(ground),
    structure: {
      ...result.structure,
      ...(result.structure.sections
        ? { sections: result.structure.sections.map(ground) }
        : {}),
    },
  };
}
