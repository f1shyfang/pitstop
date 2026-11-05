import { describe, expect, it } from "vitest";
import {
  clean,
  context,
  contextInput,
  live,
  now,
  operation,
  ref,
} from "../testing/fixtures";
import {
  assertLive,
  canonical,
  confirmedContext,
  hash,
  relevantExamples,
  textHash,
  validateCandidates,
} from "./context";
import {
  admitStep,
  commitCheck,
  publishGenerated,
  recordAttemptOutcome,
  terminate,
} from "./operations";
import {
  acceptRevision,
  adoptRecovery,
  copyEligible,
  editRevision,
  type Revision,
  resolveReplay,
  type Selection,
  type ValidationRecord,
} from "./revisions";
import {
  copied,
  localChecks,
  modelFindings,
  postFormatting,
  validationSignature,
} from "./validation";

describe("confirmed context and source fences", () => {
  it("allows one explicitly pinned reference adaptation while ordinary RAG still requires two anchors", () => {
    const input = contextInput();
    const anchor = input.examples[0]!;
    const adaptation = {
      ...input,
      mode: "reference_adaptation" as const,
      examples: [anchor],
      referenceAdaptation: {
        anchorId: anchor.ref.id,
        analysisId: "analysis-1",
        analysisVersion: 1,
        taxonomyVersion: "post-library-v1",
        structure: [
          {
            role: "hook" as const,
            format: "line" as const,
            purpose: "Open with the point.",
          },
        ],
      },
    };
    expect(
      confirmedContext(adaptation).referenceAdaptation?.analysisVersion,
    ).toBe(1);
    expect(() => confirmedContext({ ...input, examples: [anchor] })).toThrow(
      "INSUFFICIENT_EXAMPLES",
    );
  });
  it("canonicalizes keys, retains line breaks and freezes private snapshots", () => {
    expect(hash({ b: 1, a: 2 })).toBe(hash({ a: 2, b: 1 }));
    expect(textHash("one\r\ntwo")).toBe(textHash("one\ntwo"));
    const input = contextInput(),
      c = confirmedContext(input);
    input.facts[0].statement = "Changed";
    expect(c.facts[0].statement).toBe("Fastlane");
    expect(Object.isFrozen(c.facts[0])).toBe(true);
    expect(() => canonical({ bad: undefined })).toThrow(
      "INVALID_CANONICAL_INPUT",
    );
  });
  it("requires actual Brand context, relevant examples and explicit brand-only mode", () => {
    expect(() => context({ examples: [] })).toThrow("INSUFFICIENT_EXAMPLES");
    expect(context({ mode: "brand_only", examples: [] }).examples).toEqual([]);
    expect(() => context({ facts: [contextInput().facts[0]] })).toThrow(
      "BRAND_CONTEXT_REQUIRED",
    );
    expect(() =>
      context({
        examples: [
          { ...contextInput().examples[0], platform: "linkedin" },
          contextInput().examples[1],
        ],
      }),
    ).toThrow("INVALID_EXAMPLE");
  });
  it("detects newly applicable rules without an invalidation event", () => {
    const c = context(),
      state = live(c);
    expect(() => assertLive(c, state, now, true)).not.toThrow();
    state.mandatoryRuleFingerprint = "a-new-mandatory-rule";
    expect(() => assertLive(c, state, now)).toThrow("CONTEXT_STALE");
  });
  it("separates brief/admission freshness from exact saved draft eligibility", () => {
    const c = context(),
      state = live(c);
    state.briefRevision = "brief-r2";
    state.briefHeadVersion = 2;
    expect(() => assertLive(c, state, now, true)).toThrow("CONTEXT_STALE");
    expect(() => assertLive(c, state, now + 31 * 60_000)).not.toThrow();
    expect(() => assertLive(c, live(c), now + 31 * 60_000, true)).toThrow(
      "CONTEXT_EXPIRED",
    );
  });
  it("quarantines revoked or superseded inspiration, but stales permitted fact changes", () => {
    const c = context(),
      a = live(c),
      b = live(c),
      d = live(c);
    a.examples[0].ref.revision = "r2";
    b.facts[0].ref.revision = "r2";
    d.facts[0].permitted = false;
    expect(() => assertLive(c, a, now)).toThrow("SOURCE_QUARANTINED");
    expect(() => assertLive(c, b, now)).toThrow("CONTEXT_STALE");
    expect(() => assertLive(c, d, now)).toThrow("SOURCE_QUARANTINED");
    expect(() =>
      assertLive(c, { ...live(c), workspaceId: "foreign" }, now),
    ).toThrow("NOT_FOUND");
  });
  it("rejects expired claims and unusable mandatory handlers", () => {
    const input = contextInput();
    input.facts[1].validUntil = new Date(now).toISOString();
    expect(() =>
      assertLive(confirmedContext(input), live(confirmedContext(input)), now),
    ).toThrow("FACT_EXPIRED");
    expect(() =>
      context({
        rules: [
          {
            ref: ref("secret"),
            mandatory: true,
            enforcement: "semantic",
            literal: "secret",
            externalText: null,
          },
        ],
      }),
    ).toThrow("MANDATORY_RULE_UNAVAILABLE");
  });
  it("checks independent relevance, complete coverage and reference allowlists", () => {
    const result = {
      conflictsCompleted: true as const,
      relevanceCompleted: true as const,
      conflicts: [],
      relevance: [
        {
          exampleId: "p",
          topic: "direct" as const,
          audience: "unrelated" as const,
          objective: "unrelated" as const,
        },
      ],
    };
    expect(relevantExamples(result, ["p"], [])).toEqual([]);
    expect(() => relevantExamples(result, ["other"], [])).toThrow(
      "INVALID_PREPARATION_REFERENCES",
    );
  });
  it("requires complete distinct output sets and disallows invented fact references", () => {
    const candidate = {
      slot: 1,
      text: "A clear idea.",
      angle: "lesson",
      rationale: "Useful",
      proposedFactRefs: [],
      proposedPatternRefs: [],
    };
    expect(() =>
      validateCandidates(
        { schemaVersion: 1, variants: [candidate] },
        context(),
      ),
    ).toThrow("INVALID_OUTPUT_SET");
    expect(
      validateCandidates(
        { schemaVersion: 1, variants: [candidate] },
        context(),
        1,
      ),
    ).toHaveLength(1);
    expect(() =>
      validateCandidates(
        {
          schemaVersion: 1,
          variants: [
            candidate,
            { ...candidate, slot: 2 },
            { ...candidate, slot: 3 },
          ],
        },
        context(),
      ),
    ).toThrow("DUPLICATE_OUTPUT");
    expect(() =>
      validateCandidates(
        {
          schemaVersion: 1,
          variants: [{ ...candidate, proposedFactRefs: ["invented"] }],
        },
        context(),
        1,
      ),
    ).toThrow("INVALID_OUTPUT_REFERENCE");
  });
});

describe("local and independent model validation", () => {
  it("counts code points and permits technical braces while blocking real placeholders", () => {
    expect(localChecks(context(), "😀".repeat(280))).toEqual([]);
    expect(localChecks(context(), "😀".repeat(281))).toContainEqual({
      code: "LENGTH_LIMIT",
    });
    expect(localChecks(context(), "const x = { foo: 1 };")).toEqual([]);
    expect(localChecks(context(), "{{brand}}")).toContainEqual({
      code: "UNRESOLVED_TEMPLATE",
    });
  });
  it("enforces mandatory local policy without using a secret as a negative prompt", () => {
    const c = context({
      rules: [
        {
          ref: ref("local-secret"),
          mandatory: true,
          enforcement: "forbid_literal",
          literal: "private-value",
          externalText: null,
        },
      ],
    });
    expect(localChecks(c, "Keep private-value confidential.")).toContainEqual({
      code: "MANDATORY_RULE",
      sourceId: "local-secret",
    });
  });
  it("handles short-source and 12-token copy boundaries with scoped exceptions", () => {
    const input = contextInput();
    input.examples[0].body =
      "one two three four five six seven eight nine ten eleven twelve thirteen";
    const c = confirmedContext(input);
    expect(
      copied(c, "one two three four five six seven eight nine ten eleven"),
    ).toEqual([]);
    expect(
      copied(
        c,
        "one two three four five six seven eight nine ten eleven twelve",
      ),
    ).toContainEqual({ code: "SOURCE_COPY", sourceId: "post-1" });
    const short = contextInput();
    short.examples[0].body = "a short source post";
    const sc = confirmedContext(short);
    expect(copied(sc, "I wrote a short source post yesterday.")).toHaveLength(
      1,
    );
    const exception = {
      sourceId: "post-1",
      contextSignature: sc.signature,
      passage: "a short source post",
    };
    expect(copied(sc, "a short source post", [exception])).toEqual([]);
    expect(
      copied(sc, "a short source post", [
        { ...exception, contextSignature: "other" },
      ]),
    ).toHaveLength(1);
  });
  it("does not accept unsupported claim IDs, altered qualifiers or incomplete comparison coverage", () => {
    const c = context(),
      result = clean(c),
      text = "Twice as fast.";
    result.claims = [
      {
        start: 0,
        end: 14,
        quote: text,
        subject: c.brief.subject,
        factIds: ["summary"],
        verdict: "unsupported",
        reason: "Tools for writing does not support a speed claim.",
      },
    ];
    expect(modelFindings(c, text, result)).toContainEqual({
      code: "UNSUPPORTED_CLAIM",
    });
    result.claims[0].factIds = ["invented"];
    expect(() => modelFindings(c, text, result)).toThrow(
      "INVALID_FACT_REFERENCE",
    );
    expect(() =>
      modelFindings(c, text, { ...clean(c), originality: [] }),
    ).toThrow("INCOMPLETE_ORIGINALITY_CHECK");
  });
  it("binds exact claim spans and semantic mandatory rules", () => {
    const c = context({
      rules: [
        {
          ref: ref("rule"),
          mandatory: true,
          literal: null,
          externalText: "No guarantees",
          enforcement: "semantic",
        },
      ],
    });
    expect(() => modelFindings(c, "Hello", clean(c))).toThrow(
      "INCOMPLETE_RULE_CHECK",
    );
    const result = clean(c);
    result.rules = [
      { ruleId: "rule", verdict: "uncertain", reason: "Unclear" },
    ];
    expect(modelFindings(c, "Hello", result)).toContainEqual({
      code: "MANDATORY_RULE",
      sourceId: "rule",
    });
    result.claims = [
      {
        start: 0,
        end: 4,
        quote: "other",
        subject: c.brief.subject,
        factIds: [],
        verdict: "opinion",
        reason: "Opinion",
      },
    ];
    expect(() => modelFindings(c, "Hello", result)).toThrow(
      "INVALID_CLAIM_SPAN",
    );
  });
  it.each([
    ["A\nB", "C\nD", "C D"],
    ["A\n\nB", "C\n\nD", "C\nD"],
    ["1. A\n2. B", "1. C\n2. D", "C\nD"],
    ["- A\n- B", "- C\n- D", "• C\n• D"],
  ])(
    "checks actual formatting independently of checker labels: %s",
    (source, matching, flattened) => {
      const base = contextInput();
      const anchor = base.examples[0];
      const c = confirmedContext({
        ...base,
        mode: "reference_adaptation",
        examples: [anchor],
        referenceAdaptation: {
          anchorId: anchor.ref.id,
          analysisId: "analysis-1",
          analysisVersion: 1,
          taxonomyVersion: "post-library-v1",
          formatting: postFormatting(source),
          structure: [{ role: "hook", format: "paragraph", purpose: "Open" }],
        },
      });
      const validation = (text: string) => {
        const result = clean(c);
        result.structure.sections = [
          {
            role: "hook",
            format: "paragraph",
            purpose: "Open",
            start: 0,
            end: Array.from(text).length,
            quote: text,
          },
        ];
        return result;
      };
      expect(
        modelFindings(c, matching, validation(matching)),
      ).not.toContainEqual({ code: "STRUCTURE_FORMATTING_FAILED" });
      expect(modelFindings(c, flattened, validation(flattened))).toContainEqual(
        { code: "STRUCTURE_FORMATTING_FAILED" },
      );
    },
  );

  it("requires exact ordered draft passages for every reference role", () => {
    const base = contextInput();
    const anchor = base.examples[0]!;
    const c = confirmedContext({
      ...base,
      mode: "reference_adaptation",
      examples: [anchor],
      referenceAdaptation: {
        anchorId: anchor.ref.id,
        analysisId: "analysis-1",
        analysisVersion: 1,
        taxonomyVersion: "post-library-v1",
        structure: [
          { role: "hook", format: "line", purpose: "Open with the point." },
          { role: "takeaway", format: "paragraph", purpose: "Leave a lesson." },
        ],
      },
    });
    const result = clean(c);
    result.structure.sections = [
      {
        role: "hook",
        format: "line",
        purpose: "Open with the point.",
        start: 0,
        end: 5,
        quote: "Hello",
      },
      {
        role: "takeaway",
        format: "paragraph",
        purpose: "Leave a lesson.",
        start: 6,
        end: 11,
        quote: "world",
      },
    ];
    expect(modelFindings(c, "Hello world", result)).not.toContainEqual({
      code: "STRUCTURE_MAPPING_FAILED",
    });
    result.structure.sections = [
      { ...result.structure.sections[1]!, start: 0, end: 5, quote: "Hello" },
      { ...result.structure.sections[0]!, start: 6, end: 11, quote: "world" },
    ];
    expect(modelFindings(c, "Hello world", result)).toContainEqual({
      code: "STRUCTURE_MAPPING_FAILED",
    });
    result.structure.sections = [
      {
        role: "hook",
        format: "line",
        purpose: "Open with the point.",
        start: 0,
        end: 5,
        quote: "other",
      },
      {
        role: "takeaway",
        format: "paragraph",
        purpose: "Leave a lesson.",
        start: 6,
        end: 11,
        quote: "world",
      },
    ];
    expect(modelFindings(c, "Hello world", result)).toContainEqual({
      code: "STRUCTURE_MAPPING_FAILED",
    });
  });
});

describe("runner transitions", () => {
  it("keeps generated output active until all initial checks finish", () => {
    const start = operation();
    let admitted = admitStep(start, {
      expectedVersion: 1,
      lease: start.lease,
      step: "generator:full",
      kind: "generator",
      recovery: false,
      safeToRetry: false,
      now,
    });
    admitted = recordAttemptOutcome(admitted, {
      step: "generator:full",
      attempt: 1,
      outcome: "response",
      expectedVersion: admitted.version,
      lease: admitted.lease,
    });
    let checked = publishGenerated(
      admitted,
      ["a", "b", "c"],
      admitted.version,
      admitted.lease,
      now,
    );
    expect(() => terminate(checked, "complete", checked.version, now)).toThrow(
      "CHECKS_INCOMPLETE",
    );
    for (const id of ["a", "b", "c"])
      checked = commitCheck(
        checked,
        id,
        id === "b" ? "blocked" : "valid",
        checked.version,
        checked.lease,
        now,
      );
    expect(terminate(checked, "complete", checked.version, now).phase).toBe(
      "completed",
    );
  });
  it("preserves completed siblings, fences late results, and resolves unfinished checks on cancel/expiry", () => {
    const start = {
      ...operation(),
      phase: "validating" as const,
      checks: {
        a: "valid" as const,
        b: "running" as const,
        c: "pending" as const,
      },
    };
    const cancelled = terminate(start, "cancel", start.version, now);
    expect(cancelled.checks).toEqual({
      a: "valid",
      b: "cancelled",
      c: "cancelled",
    });
    expect(() =>
      commitCheck(
        cancelled,
        "b",
        "valid",
        cancelled.version,
        cancelled.lease,
        now,
      ),
    ).toThrow("STALE_CHECK_RESULT");
    const expired = terminate(start, "expire", start.version, start.deadline);
    expect(expired.checks).toEqual({
      a: "valid",
      b: "unavailable",
      c: "unavailable",
    });
    expect(terminate(cancelled, "complete", cancelled.version, now)).toEqual(
      cancelled,
    );
  });
  it("does not authorize retries of unknown submissions or recovery embeddings", () => {
    const o = operation("prepare");
    const first = admitStep(o, {
      expectedVersion: o.version,
      lease: o.lease,
      step: "embedding:query",
      kind: "embedding",
      recovery: false,
      safeToRetry: false,
      now,
    });
    expect(() =>
      admitStep(first, {
        expectedVersion: first.version,
        lease: first.lease,
        step: "embedding:query",
        kind: "embedding",
        recovery: true,
        safeToRetry: false,
        now,
      }),
    ).toThrow("UNSAFE_REDISPATCH");
    expect(() =>
      admitStep(operation("recovery_prepare"), {
        expectedVersion: 1,
        lease: "lease-1",
        step: "embedding:query",
        kind: "embedding",
        recovery: false,
        safeToRetry: false,
        now,
      }),
    ).toThrow("ENVELOPE_EXHAUSTED");
  });
  it("allows only one shared checker recovery for a full set", () => {
    let o = {
      ...operation(),
      phase: "validating" as const,
      checks: {
        a: "pending" as const,
        b: "pending" as const,
        c: "pending" as const,
      },
    };
    for (const step of ["checker:a", "checker:b"])
      o = admitStep(o, {
        expectedVersion: o.version,
        lease: o.lease,
        step,
        kind: "checker",
        recovery: false,
        safeToRetry: false,
        now,
      }) as typeof o;
    for (const step of ["checker:a", "checker:b"])
      o = recordAttemptOutcome(o, {
        step,
        attempt: 1,
        outcome: "known_invalid_response",
        expectedVersion: o.version,
        lease: o.lease,
      }) as typeof o;
    o = admitStep(o, {
      expectedVersion: o.version,
      lease: o.lease,
      step: "checker:a",
      kind: "checker",
      recovery: true,
      safeToRetry: true,
      now,
    }) as typeof o;
    expect(() =>
      admitStep(o, {
        expectedVersion: o.version,
        lease: o.lease,
        step: "checker:b",
        kind: "checker",
        recovery: true,
        safeToRetry: true,
        now,
      }),
    ).toThrow("ENVELOPE_EXHAUSTED");
    expect(() =>
      admitStep(o, {
        expectedVersion: o.version,
        lease: "stale",
        step: "checker:c",
        kind: "checker",
        recovery: false,
        safeToRetry: false,
        now,
      }),
    ).toThrow("STALE_OPERATION");
  });
  it("requires a recorded safe outcome, not just a caller retry flag", () => {
    const o = operation();
    const first = admitStep(o, {
      expectedVersion: o.version,
      lease: o.lease,
      step: "generator:full",
      kind: "generator",
      recovery: false,
      safeToRetry: false,
      now,
    });
    const retry = {
      expectedVersion: first.version,
      lease: first.lease,
      step: "generator:full",
      kind: "generator" as const,
      recovery: true,
      safeToRetry: true,
      now,
    };
    expect(() => admitStep(first, retry)).toThrow("UNSAFE_REDISPATCH");
    const unknown = recordAttemptOutcome(first, {
      expectedVersion: first.version,
      lease: first.lease,
      step: "generator:full",
      attempt: 1,
      outcome: "provider_unknown",
    });
    expect(() =>
      admitStep(unknown, { ...retry, expectedVersion: unknown.version }),
    ).toThrow("UNSAFE_REDISPATCH");
    const invalid = recordAttemptOutcome(first, {
      expectedVersion: first.version,
      lease: first.lease,
      step: "generator:full",
      attempt: 1,
      outcome: "known_invalid_response",
    });
    expect(
      admitStep(invalid, { ...retry, expectedVersion: invalid.version })
        .admitted,
    ).toHaveLength(2);
  });
});

describe("exact revision acceptance and historical recovery", () => {
  function records() {
    const c = context();
    const revision: Revision = {
      id: "r1",
      workspaceId: c.brief.workspaceId,
      setId: "set",
      variantId: "variant",
      parentId: null,
      context: c,
      body: "Write one clear idea.",
      origin: "generated",
    };
    const selection: Selection = {
      setId: "set",
      version: 1,
      variantId: "variant",
      revisionId: "r1",
    };
    const validation: ValidationRecord = {
      id: "validation",
      revisionId: revision.id,
      contextSignature: c.signature,
      checkerPolicy: "check-1",
      signature: validationSignature(c, revision.body, "check-1"),
      state: "valid",
      warningIds: [],
    };
    return { c, revision, selection, validation };
  }
  it("copies only the exact accepted selection and never falls back after edit", () => {
    const { c, revision, selection, validation } = records();
    const input = {
      expectedSelectionVersion: 1,
      acceptanceId: "a1",
      acknowledgements: [],
      requiredCheckerPolicy: "check-1",
      live: live(c),
      now,
    };
    const accepted = acceptRevision(revision, selection, validation, input);
    expect(copyEligible(revision, selection, validation, accepted, input)).toBe(
      revision.body,
    );
    const edited = editRevision(revision, selection, {
      expectedRevision: "r1",
      expectedSelectionVersion: 1,
      revisionId: "r2",
      body: "A better idea.",
    });
    expect(() =>
      copyEligible(edited.revision, edited.selection, validation, accepted, {
        ...input,
        expectedSelectionVersion: 2,
      }),
    ).toThrow("VALIDATION_REQUIRED");
    expect(() =>
      copyEligible(revision, selection, validation, accepted, {
        ...input,
        requiredCheckerPolicy: "check-2",
      }),
    ).toThrow("VALIDATION_REQUIRED");
  });
  it("preserves an accepted selection when editing a different sibling", () => {
    const { revision, selection } = records();
    const sibling = { ...revision, id: "sibling-r", variantId: "sibling" };
    expect(
      editRevision(sibling, selection, {
        expectedRevision: "sibling-r",
        expectedSelectionVersion: 1,
        revisionId: "sibling-r2",
        body: "Changed",
      }).selection,
    ).toBe(selection);
  });
  it("recovers saved brief v1 after the editor moves to v2, without granting generation authority", () => {
    const { c, revision, selection } = records();
    const changed = contextInput();
    changed.facts[1].ref.revision = "r2";
    changed.facts[1].statement = "Writing tools for teams.";
    const recovery = confirmedContext({
      ...changed,
      id: "recovery",
      use: "revision_recovery",
      generationAdmissionUntil: null,
      target: {
        variantId: revision.variantId,
        revisionId: revision.id,
        textHash: textHash(revision.body),
        selectionVersion: 1,
      },
    });
    const oldLive = live(c);
    oldLive.briefRevision = "brief-r2";
    oldLive.briefHeadVersion = 2;
    oldLive.facts[1].ref.revision = "r2";
    const newLive = {
      ...live(recovery),
      briefRevision: "brief-r2",
      briefHeadVersion: 2,
    };
    const adopted = adoptRecovery(revision, selection, recovery, {
      expectedRevision: "r1",
      expectedSelectionVersion: 1,
      revisionId: "r2",
      oldLive,
      newLive,
      now,
    });
    expect(adopted.revision.body).toBe(revision.body);
    expect(adopted.revision.context.brief.revision).toBe("brief-r1");
    expect(adopted.selection.version).toBe(2);
    expect(() => assertLive(recovery, newLive, now, true)).toThrow(
      "CONTEXT_USE_MISMATCH",
    );
    expect(() =>
      adoptRecovery(revision, selection, recovery, {
        expectedRevision: "r1",
        expectedSelectionVersion: 1,
        revisionId: "r2",
        oldLive: { ...oldLive, lineageQuarantined: true },
        newLive,
        now,
      }),
    ).toThrow("SOURCE_QUARANTINED");
    expect(() =>
      adoptRecovery(revision, { ...selection, version: 2 }, recovery, {
        expectedRevision: "r1",
        expectedSelectionVersion: 1,
        revisionId: "r2",
        oldLive,
        newLive,
        now,
      }),
    ).toThrow("SELECTION_CONFLICT");
  });
  it("keeps replay protection after erasure instead of redispatching", () => {
    const input = { context: "c1", purpose: "full" },
      tombstone = { inputHash: hash(input), operationId: "op", erased: true };
    expect(() => resolveReplay(input, tombstone)).toThrow("ERASED_OPERATION");
    expect(() => resolveReplay({ ...input, context: "c2" }, tombstone)).toThrow(
      "IDEMPOTENCY_CONFLICT",
    );
    expect(
      resolveReplay(input, { ...tombstone, erased: false }).operationId,
    ).toBe("op");
  });
});
