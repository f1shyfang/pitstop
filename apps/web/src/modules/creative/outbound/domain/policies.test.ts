import { describe, expect, it } from "vitest";
import type {
  Acceptance,
  Context,
  Draft,
  TextRevision,
  ValidationResult,
} from "./model";
import {
  acceptanceEligibility,
  acceptRevision,
  adoptContext,
  canonicalGenerationFingerprint,
  canonicalValidationIdentity,
  checkGenerationShape,
  codePointCount,
  completionDecision,
  confirmContext,
  detectStructuredConflicts,
  exportText,
  generationFingerprint,
  normalizeText,
  providerContext,
  resolveContext,
  selectRevision,
  structuralFindings,
  validationIdentity,
} from "./policies";
import {
  briefSchema,
  contextSchema,
  factSchema,
  generationFingerprintSchema,
  prospectSchema,
  savedTextSchema,
  semanticReviewSchema,
  validationResultSchema,
} from "./schemas";

const manualFields = {
  sender: "Alex",
  offer: "Developer docs",
  audience: "Engineers",
  cta: "Compare workflows?",
  tone: "professional",
  recipient_name: "Sam",
  recipient_role: "CTO",
  recipient_company: "Example",
};
const manualFacts = Object.entries(manualFields).map(
  ([attribute, text], index) => ({
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
    subject: "manual",
    attribute,
    text,
    classification: "confirmed" as const,
  }),
);
const context: Context = {
  id: "ctx",
  workspaceId: "ws",
  prospectId: "p",
  briefRevisionId: "b1",
  prospectRevisionId: "p1",
  briefSnapshot: {
    sender: "Alex",
    offer: "Developer docs",
    audience: "Engineers",
    cta: "Compare workflows?",
    tone: "professional",
    language: "en",
    facts: [],
  },
  prospectSnapshot: { name: "Sam", role: "CTO", company: "Example", facts: [] },
  requiredFactIds: manualFacts.map((f) => f.id),
  fieldBindings: Object.fromEntries(
    manualFacts.map((f) => [f.attribute, f.id]),
  ),
  reviewVersion: 1,
  reviewerVersion: "r1",
  status: "clear",
  confirmedReviewVersion: 1,
  facts: manualFacts,
  conflicts: [],
};
const revision = (
  slot: TextRevision["slot"],
  id: string = slot,
): TextRevision => ({
  id,
  candidateId: `candidate-${id}`,
  draftId: "d",
  slot,
  text: `  Hello ${slot}\n`,
});
const draft: Draft = {
  id: "d",
  workspaceId: "ws",
  prospectId: "p",
  mode: "existing_connection",
  version: 1,
  contextId: "ctx",
  contextEpoch: 1,
  selected: {
    initial: revision("initial"),
    follow_up_1: revision("follow_up_1"),
    follow_up_2: revision("follow_up_2"),
  },
  acceptances: {},
};
function acceptedDraft(): {
  draft: Draft;
  validations: Partial<Record<TextRevision["slot"], ValidationResult>>;
} {
  const validations: Partial<Record<TextRevision["slot"], ValidationResult>> =
    {};
  const acceptances: Partial<Record<TextRevision["slot"], Acceptance>> = {};
  for (const slot of ["initial", "follow_up_1", "follow_up_2"] as const) {
    const identity = validationIdentity(draft, context, slot, "v1");
    validations[slot] = {
      id: `v-${slot}`,
      identity,
      status: "pass",
      findings: [],
      mappings: [],
    };
    acceptances[slot] = {
      id: `a-${slot}`,
      identity,
      validationId: `v-${slot}`,
      acknowledgedWarningIds: [],
    };
  }
  return { draft: { ...draft, acceptances }, validations };
}
describe("outbound text and shape contracts", () => {
  it("counts normalized Unicode code points and preserves whitespace/combining marks", () => {
    expect(normalizeText(" x\r\ny\rz ")).toBe(" x\ny\nz ");
    expect(codePointCount("😀e\u0301\r\n")).toBe(4);
    expect(savedTextSchema.parse(" \r\nx ")).toBe(" \nx ");
    expect(structuralFindings("😀".repeat(200), "note")).toEqual([]);
    expect(structuralFindings("😀".repeat(201), "note")[0].code).toBe(
      "OVER_LIMIT",
    );
    expect(savedTextSchema.safeParse("x".repeat(10000)).success).toBe(true);
    expect(savedTextSchema.safeParse("x".repeat(10001)).success).toBe(false);
    expect(structuralFindings(" \n", "initial")[0].code).toBe("EMPTY");
    for (const text of [
      "{{name}}",
      "{{x}}",
      "[Company]",
      "[First Name]",
      "$" + "{recipient}",
      "<recipient>",
    ])
      expect(structuralFindings(text, "note")[0].code).toBe("PLACEHOLDER");
  });
  it("enforces both exact mode sets and selective regeneration", () => {
    const note = { slot: "note" as const, text: "Hi Alex", factIds: [] };
    expect(() =>
      checkGenerationShape("connection_request", [note, note, note], context),
    ).not.toThrow();
    expect(() =>
      checkGenerationShape("connection_request", [note], context),
    ).toThrow();
    expect(() =>
      checkGenerationShape("connection_request", [note], context, "note"),
    ).not.toThrow();
    expect(() =>
      checkGenerationShape("existing_connection", [note], context, "note"),
    ).toThrow();
    const sequence = (["initial", "follow_up_1", "follow_up_2"] as const).map(
      (slot) => ({ slot, text: "Hi", factIds: [] }),
    );
    expect(() =>
      checkGenerationShape("existing_connection", sequence, context),
    ).not.toThrow();
    expect(() =>
      checkGenerationShape(
        "existing_connection",
        sequence.slice().reverse(),
        context,
      ),
    ).toThrow();
    expect(() =>
      checkGenerationShape(
        "connection_request",
        [{ ...note, factIds: ["invented"] }],
        context,
        "note",
      ),
    ).toThrow();
  });
  it("validates manual context without a Brand dependency and strict input budgets", () => {
    expect(
      briefSchema.safeParse({
        sender: "Alex",
        offer: "Developer docs",
        audience: "Engineers",
        cta: "Compare workflows?",
        tone: "professional",
        language: "en",
        facts: [],
      }).success,
    ).toBe(true);
    expect(
      prospectSchema.safeParse({
        name: "Sam",
        role: "",
        company: "",
        facts: [],
      }).success,
    ).toBe(false);
    expect(
      prospectSchema.safeParse({
        name: "Sam",
        role: "CTO",
        company: "",
        facts: [],
        profileUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      factSchema.safeParse({
        id: "00000000-0000-4000-8000-000000000001",
        subject: "product",
        text: "x".repeat(1001),
        classification: "confirmed",
      }).success,
    ).toBe(false);
    expect(
      semanticReviewSchema.safeParse({
        conflicts: [],
        findings: [],
        mappings: [],
        injected: true,
      }).success,
    ).toBe(false);
  });
});
describe("context and revision contracts", () => {
  const facts = [
    {
      id: "a",
      subject: "product",
      attribute: "price",
      text: "$10",
      classification: "confirmed" as const,
    },
    {
      id: "b",
      subject: "product",
      attribute: "price",
      text: "$20",
      classification: "confirmed" as const,
    },
  ];
  it("detects contradictions without precedence and supports every explicit resolution", () => {
    const conflicts = detectStructuredConflicts(facts);
    expect(conflicts).toHaveLength(1);
    const conflicted = {
      ...context,
      status: "blocked" as const,
      facts: [...context.facts, ...facts],
      conflicts,
    };
    expect(() => confirmContext(conflicted, 1)).toThrow();
    expect(() => resolveContext(conflicted, [], "new")).toThrow();
    const selected = resolveContext(
      conflicted,
      [{ conflictId: conflicts[0].id, choice: "select", selectedFactId: "a" }],
      "new",
    );
    expect(selected.status).toBe("pending");
    expect(selected.facts.slice(-2).map((f) => f.classification)).toEqual([
      "confirmed",
      "excluded",
    ]);
    expect(conflicted.facts.at(-1)?.classification).toBe("confirmed");
    expect(
      resolveContext(
        conflicted,
        [{ conflictId: conflicts[0].id, choice: "exclude_all" }],
        "new",
      )
        .facts.slice(-2)
        .every((f) => f.classification === "excluded"),
    ).toBe(true);
    expect(
      resolveContext(
        conflicted,
        [
          {
            conflictId: conflicts[0].id,
            choice: "replace",
            replacement: { ...facts[0], id: "c", text: "Price pending" },
          },
        ],
        "new",
      ).facts.at(-1)?.text,
    ).toBe("Price pending");
    expect(
      detectStructuredConflicts([
        facts[0],
        { ...facts[1], classification: "hypothesis" },
      ]),
    ).toEqual([]);
    expect(
      detectStructuredConflicts([
        ...selected.facts,
        { ...facts[1], id: "new-contradiction" },
      ]),
    ).toHaveLength(1);
    const incomplete = resolveContext(
      { ...conflicted, requiredFactIds: ["a"] },
      [{ conflictId: conflicts[0].id, choice: "exclude_all" }],
      "incomplete",
    );
    expect(incomplete.status).toBe("incomplete");
    expect(() =>
      confirmContext({ ...incomplete, status: "clear" }, 1),
    ).toThrow();
    expect(
      acceptanceEligibility(
        draft,
        {
          ...incomplete,
          id: "ctx",
          status: "clear",
          confirmedReviewVersion: 1,
        },
        "initial",
        "v1",
        undefined,
        [],
      ).eligible,
    ).toBe(false);
  });
  it("invalidates the exact downstream set while preserving text and preceding acceptance", () => {
    const accepted = acceptedDraft().draft;
    const initialChanged = selectRevision(
      accepted,
      revision("initial", "new-initial"),
      1,
    );
    expect(initialChanged.acceptances).toEqual({});
    expect(initialChanged.selected.follow_up_1).toEqual(
      accepted.selected.follow_up_1,
    );
    const firstChanged = selectRevision(
      accepted,
      revision("follow_up_1", "new-first"),
      1,
    );
    expect(Object.keys(firstChanged.acceptances)).toEqual(["initial"]);
    const lastChanged = selectRevision(
      accepted,
      revision("follow_up_2", "new-last"),
      1,
    );
    expect(Object.keys(lastChanged.acceptances)).toEqual([
      "initial",
      "follow_up_1",
    ]);
    expect(() => selectRevision(accepted, revision("initial"), 0)).toThrow();
    expect(() =>
      adoptContext(accepted, { ...context, prospectId: "other" }, 1),
    ).toThrow();
    expect(adoptContext(accepted, context, 1).acceptances).toEqual({});
  });
  it("remaps required fields to explicit selected or clarified assertions without leaking original snapshots", () => {
    const offer = context.facts.find((f) => f.attribute === "offer");
    if (!offer) throw new Error("Missing fixture offer.");
    const alternate = {
      ...offer,
      id: "00000000-0000-4000-8000-000000000201",
      text: "Revised offer",
    };
    const conflict = {
      id: "offer-conflict",
      factIds: [offer.id, alternate.id],
      reason: "Different offer descriptions",
    };
    const conflicted: Context = {
      ...context,
      facts: [...context.facts, alternate],
      conflicts: [conflict],
      status: "blocked",
    };
    const selected = resolveContext(
      conflicted,
      [
        {
          conflictId: conflict.id,
          choice: "select",
          selectedFactId: alternate.id,
        },
      ],
      "selected",
    );
    expect(selected.status).toBe("pending");
    expect(selected.fieldBindings.offer).toBe(alternate.id);
    expect(selected.requiredFactIds).toContain(alternate.id);
    expect(selected.requiredFactIds).not.toContain(offer.id);
    const selectedInput = providerContext(
      confirmContext({ ...selected, status: "clear" }, 1),
    );
    expect(selectedInput.brief.offer).toBe("Revised offer");
    expect(selectedInput.facts.some((f) => f.id === offer.id)).toBe(false);
    expect(selected.briefSnapshot.offer).toBe("Developer docs");
    const clarified = resolveContext(
      conflicted,
      [
        {
          conflictId: conflict.id,
          choice: "replace",
          replacement: {
            ...alternate,
            id: "00000000-0000-4000-8000-000000000202",
            text: "Clarified offer",
          },
        },
      ],
      "clarified",
    );
    expect(clarified.status).toBe("pending");
    expect(
      providerContext(confirmContext({ ...clarified, status: "clear" }, 1))
        .brief.offer,
    ).toBe("Clarified offer");
    const excluded = resolveContext(
      conflicted,
      [{ conflictId: conflict.id, choice: "exclude_all" }],
      "excluded",
    );
    expect(excluded.status).toBe("incomplete");
  });
  it("rejects inconsistent overlapping conflict resolutions independently of iteration order", () => {
    const [a, b, c] = context.facts;
    const conflicts = [
      { id: "ab", factIds: [a.id, b.id], reason: "first" },
      { id: "ac", factIds: [a.id, c.id], reason: "second" },
    ];
    const resolutions = [
      { conflictId: "ab", choice: "select" as const, selectedFactId: a.id },
      { conflictId: "ac", choice: "select" as const, selectedFactId: c.id },
    ];
    for (const conflictOrder of [conflicts, conflicts.slice().reverse()])
      for (const resolutionOrder of [
        resolutions,
        resolutions.slice().reverse(),
      ])
        expect(() =>
          resolveContext(
            { ...context, conflicts: conflictOrder },
            resolutionOrder,
            "new",
          ),
        ).toThrow(/Overlapping/);
  });
  it("requires exact current dependency identity, validator version and warnings", () => {
    const { draft: accepted, validations } = acceptedDraft();
    const validation = validations.follow_up_2 as ValidationResult;
    expect(
      acceptanceEligibility(
        accepted,
        context,
        "follow_up_2",
        "v1",
        validation,
        [],
      ).eligible,
    ).toBe(true);
    expect(
      acceptanceEligibility(
        accepted,
        context,
        "follow_up_2",
        "v2",
        validation,
        [],
      ).eligible,
    ).toBe(false);
    expect(
      acceptanceEligibility(
        accepted,
        { ...context, reviewVersion: 2 },
        "follow_up_2",
        "v1",
        validation,
        [],
      ).eligible,
    ).toBe(false);
    const warned = {
      ...validation,
      findings: [
        {
          id: "generic",
          code: "GENERIC",
          severity: "advisory" as const,
          message: "Sparse context",
        },
      ],
    };
    expect(
      acceptanceEligibility(accepted, context, "follow_up_2", "v1", warned, [])
        .eligible,
    ).toBe(false);
    expect(
      acceptanceEligibility(accepted, context, "follow_up_2", "v1", warned, [
        "generic",
      ]).eligible,
    ).toBe(true);
    expect(
      acceptanceEligibility(
        accepted,
        context,
        "follow_up_2",
        "v1",
        { ...validation, status: "unavailable" },
        [],
      ).eligible,
    ).toBe(false);
    expect(exportText(accepted, context, "v1", validations, "sequence")).toBe(
      "  Hello initial\n\n\n  Hello follow_up_1\n\n\n  Hello follow_up_2\n",
    );
    expect(() =>
      exportText(
        selectRevision(accepted, revision("initial", "new"), 1),
        context,
        "v1",
        validations,
        "sequence",
      ),
    ).toThrow();
    expect(canonicalValidationIdentity(validation.identity)).not.toBe(
      canonicalValidationIdentity({
        ...validation.identity,
        precedingRevisionIds: [
          ...validation.identity.precedingRevisionIds,
        ].reverse(),
      }),
    );
  });
  it("rejects fabricated and hypothetical review citations even when marked pass", () => {
    const { validations } = acceptedDraft();
    const validation = validations.initial as ValidationResult;
    const mapped = {
      ...validation,
      mappings: [{ claim: "Saved 50%", factIds: ["hypothesis"] }],
    };
    expect(
      acceptanceEligibility(draft, context, "initial", "v1", mapped, [])
        .eligible,
    ).toBe(false);
    expect(
      acceptanceEligibility(
        draft,
        {
          ...context,
          facts: [
            {
              id: "hypothesis",
              subject: "offer",
              text: "Maybe saves 50%",
              classification: "hypothesis",
            },
          ],
        },
        "initial",
        "v1",
        mapped,
        [],
      ).eligible,
    ).toBe(false);
    expect(() =>
      acceptRevision(draft, context, "initial", "v1", mapped, [], "a", 1),
    ).toThrow();
  });
  it("exports only the selected accepted note and preserves exact text", () => {
    const note = revision("note");
    const notes: Draft = {
      ...draft,
      mode: "connection_request",
      selected: { note },
      acceptances: {},
    };
    const result: ValidationResult = {
      id: "vn",
      identity: validationIdentity(notes, context, "note", "v1"),
      status: "pass",
      findings: [],
      mappings: [],
    };
    const accepted = acceptRevision(
      notes,
      context,
      "note",
      "v1",
      result,
      [],
      "an",
      1,
    );
    expect(
      exportText(accepted, context, "v1", { note: result }, "selected_note"),
    ).toBe(note.text);
    expect(() =>
      exportText(accepted, context, "v1", { note: result }, "sequence"),
    ).toThrow();
    expect(() =>
      acceptRevision(notes, context, "note", "v1", result, [], "an", 0),
    ).toThrow();
  });
  it("projects only confirmed facts to generation without resolution/history contents", () => {
    const hypothesis = {
      id: "00000000-0000-4000-8000-000000000001",
      subject: "recipient",
      text: "Maybe migrating",
      classification: "hypothesis" as const,
    };
    const excluded = {
      ...hypothesis,
      id: "00000000-0000-4000-8000-000000000002",
      classification: "excluded" as const,
    };
    const projected = providerContext({
      ...context,
      facts: [...context.facts, hypothesis, excluded],
      prospectSnapshot: {
        ...context.prospectSnapshot,
        facts: [hypothesis, excluded],
      },
    });
    expect(projected.facts).toEqual(context.facts);
    expect(projected.prospect.facts).toEqual([]);
    expect("resolutions" in projected).toBe(false);
    expect(() => providerContext({ ...context, status: "pending" })).toThrow();
  });
  it("strictly parses persisted DTOs and fails closed on foreign fields/references", () => {
    const uid = "00000000-0000-4000-8000-000000000001";
    const persisted = {
      ...context,
      id: uid,
      workspaceId: uid,
      prospectId: uid,
      briefRevisionId: uid,
      prospectRevisionId: uid,
    };
    expect(contextSchema.safeParse(persisted).success).toBe(true);
    expect(
      contextSchema.safeParse({ ...persisted, extra: "payload" }).success,
    ).toBe(false);
    expect(
      contextSchema.safeParse({
        ...persisted,
        requiredFactIds: ["00000000-0000-4000-8000-999999999999"],
      }).success,
    ).toBe(false);
    expect(
      validationResultSchema.safeParse({
        id: uid,
        identity: {
          workspaceId: uid,
          draftId: uid,
          slot: "initial",
          textRevisionId: uid,
          contextId: uid,
          contextReviewVersion: 1,
          precedingRevisionIds: [],
          validatorVersion: "v1",
        },
        status: "pass",
        findings: [],
        mappings: [],
      }).success,
    ).toBe(true);
  });
});
describe("generation completion and charge matrix", () => {
  const captured = generationFingerprint(draft, context, "g1", ["follow_up_1"]);
  it("rejects partial sequences and stored fingerprints missing their exact predecessors", () => {
    expect(() =>
      generationFingerprint(draft, context, "g1", [
        "follow_up_1",
        "follow_up_2",
      ]),
    ).toThrow("Invalid generation dependencies");
    const uid = "00000000-0000-4000-8000-000000000001";
    const persisted = {
      ...captured,
      draftId: uid,
      prospectId: uid,
      contextId: uid,
      slots: ["follow_up_1"],
      targetRevisionIds: [null],
      precedingRevisionIds: [uid],
    };
    const full = {
      ...persisted,
      slots: ["initial", "follow_up_1", "follow_up_2"],
      targetRevisionIds: [null, null, null],
      precedingRevisionIds: [],
    };
    for (const valid of [
      persisted,
      full,
      {
        ...persisted,
        mode: "connection_request",
        slots: ["note"],
        precedingRevisionIds: [],
      },
    ])
      expect(generationFingerprintSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [
      { ...persisted, precedingRevisionIds: [] },
      { ...persisted, mode: "connection_request" },
      { ...full, slots: full.slots.slice().reverse() },
      { ...full, slots: full.slots.slice(1), targetRevisionIds: [null, null] },
      { ...full, precedingRevisionIds: [uid] },
    ])
      expect(generationFingerprintSchema.safeParse(invalid).success).toBe(
        false,
      );
  });
  const base = {
    captured,
    current: captured,
    deleted: false,
    access: true,
    conflict: false,
    outputValid: true,
    billing: "reserved" as const,
  };
  it("does not treat unrelated acceptance/history/last-step changes as obsolescence", () => {
    const changed = selectRevision(draft, revision("follow_up_2", "later"), 1);
    expect(
      canonicalGenerationFingerprint(
        generationFingerprint(changed, context, "g1", ["follow_up_1"]),
      ),
    ).toBe(canonicalGenerationFingerprint(captured));
    expect(completionDecision(base)).toMatchObject({
      disposition: "publish",
      charge: "quoted_once",
      next: "settle",
    });
    expect(completionDecision({ ...base, billing: "debited" }).next).toBe(
      "publish",
    );
    for (const billing of ["released", "reversed"] as const)
      expect(completionDecision({ ...base, billing })).toMatchObject({
        disposition: "failed",
        terminalState: "failed",
        charge: "zero",
        next: "finish",
      });
  });
  it.each([
    ["discard_deleted", { deleted: true }],
    ["discard_access_revoked", { access: false }],
    ["blocked", { conflict: true }],
    ["failed", { outputValid: false }],
    ["discard_obsolete_context", { current: { ...captured, contextEpoch: 3 } }],
    [
      "discard_obsolete_context",
      { current: { ...captured, generatorVersion: "g2" } },
    ],
    [
      "discard_obsolete_text",
      { current: { ...captured, targetRevisionIds: ["new"] } },
    ],
    [
      "discard_obsolete_text",
      { current: { ...captured, precedingRevisionIds: ["new"] } },
    ],
  ] as const)(
    "%s yields zero user charge and cleanup",
    (disposition, change) => {
      expect(completionDecision({ ...base, ...change })).toMatchObject({
        disposition,
        charge: "zero",
        next: "release",
      });
      expect(
        completionDecision({ ...base, ...change, billing: "debited" }).next,
      ).toBe("reverse");
      expect(
        completionDecision({ ...base, ...change, billing: "settle_unknown" })
          .next,
      ).toBe("reconcile_settle");
    },
  );
  it("context switch away/back cannot revive an old generation", () => {
    const away = adoptContext(draft, { ...context, id: "ctx2" }, 1);
    const back = adoptContext(away, context, 2);
    expect(
      completionDecision({
        ...base,
        current: generationFingerprint(back, context, "g1", ["follow_up_1"]),
      }).disposition,
    ).toBe("discard_obsolete_context");
  });
});

describe("semantic resolution field boundaries", () => {
  it("does not turn an unrelated selected assertion into a missing required field", () => {
    const offer = context.facts.find((f) => f.attribute === "offer");
    if (!offer) throw new Error("Missing offer fixture");
    const unrelated = {
      ...offer,
      id: "00000000-0000-4000-8000-000000000999",
      subject: "recipient",
      attribute: "metric",
      text: "Ten engineers",
    };
    const resolved = resolveContext(
      {
        ...context,
        status: "blocked",
        facts: [...context.facts, unrelated],
        conflicts: [
          {
            id: "semantic",
            factIds: [offer.id, unrelated.id],
            reason: "Contradictory scope",
          },
        ],
      },
      [
        {
          conflictId: "semantic",
          choice: "select",
          selectedFactId: unrelated.id,
        },
      ],
      "resolved-other-field",
    );
    expect(resolved.status).toBe("incomplete");
    expect(resolved.fieldBindings.offer).toBe(offer.id);
    expect(() => confirmContext({ ...resolved, status: "clear" }, 1)).toThrow();
  });
});

describe("minimum manual brief", () => {
  it("does not require optional tone/proof or a second target description", () => {
    const minimal = briefSchema.parse({
      sender: "Sam",
      offer: "Deployment review tooling",
      cta: "May I share an overview?",
    });
    expect(minimal.tone).toBe("concise, professional, conversational");
    expect(minimal.facts).toEqual([]);
    expect(
      prospectSchema.parse({ name: "Jordan", role: "Engineering lead" })
        .company,
    ).toBe("");
    expect(prospectSchema.safeParse({ name: "Jordan" }).success).toBe(false);
  });
});
