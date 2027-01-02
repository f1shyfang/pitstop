import { describe, expect, it } from "vitest";
import {
  answerDraftSchema,
  answerRequestSchema,
  csv,
  DatasetError,
  diversify,
  eligible,
  extractionSchema,
  filterSchema,
  frameSchema,
  id,
  inspiration,
  metricSchema,
  observationSchema,
  patchSchema,
  patternSchema,
  permissionSchema,
  permits,
  relayPlanSchema,
  reviewSchema,
  searchSchema,
  uploadSchema,
} from "./index";

describe("dataset invariants", () => {
  it("requires every positive gate and excludes every negative gate", () => {
    const good = {
      approved: true,
      current: true,
      complete: true,
      canonical: true,
      suspended: false,
      deleted: false,
      evidence: true,
      permitted: true,
      classified: true,
      openDuplicates: false,
    };
    expect(eligible(good)).toBe(true);
    for (const field of Object.keys(good) as Array<keyof typeof good>)
      expect(eligible({ ...good, [field]: !good[field] })).toBe(false);
  });
  it("enforces cumulative roles", () => {
    expect(permits("consumer", "reviewer")).toBe(false);
    expect(permits("administrator", "curator")).toBe(true);
  });
  it("protects CSV formulas and preserves quotes, nulls and line breaks", () => {
    const result = csv([
      {
        author: ' =HYPERLINK("bad")',
        body: "line one\nline two",
        handle: null,
        creativePatterns: { hook: "question" },
      },
    ]);
    expect(result).toContain("' =HYPERLINK");
    expect(result).toContain('"line one\nline two"');
    expect(result).toContain('"\\N"');
    expect(result).toContain('""hook""');
  });
  it("diversifies authors without merging all unknown authors", () => {
    const records = [
      { id: "1", author: "a" },
      { id: "2", author: "a" },
      { id: "3", author: "a" },
      { id: "4", author: null },
      { id: "5", author: null },
    ];
    expect(diversify(records, 10).map((r) => r.id)).toEqual([
      "1",
      "2",
      "4",
      "5",
    ]);
  });
});

const uuid = "123e4567-e89b-42d3-a456-426614174000";

const validMetric = {
  kind: "likes",
  raw: "12",
  value: 12,
  precision: "exact",
};

const validObservation = {
  platform: "x",
  postType: "text",
  platformId: "post-1",
  author: "alice",
  handle: "@alice",
  body: "hello world",
  publicationLabel: "2h",
  hashtags: ["#launch"],
  links: ["https://example.com"],
  metrics: [validMetric],
  mediaType: "none",
  completeness: "complete",
  incompleteReasons: [],
  threadComplete: null,
  relationship: null,
  evidence: [
    {
      frameId: "frame-1",
      field: "body",
      confidence: 0.9,
      box: { x: 0, y: 0, width: 0.5, height: 0.5 },
    },
  ],
};

const validPatterns = {
  hook: "question",
  topic: null,
  niche: null,
  audience: null,
  tone: null,
  narrative: null,
  emotion: null,
  cta: null,
  format: null,
  persuasion: null,
  explanation: "opens with a question",
};

function failureMessages(result: {
  success: boolean;
  error?: { issues: { message: string }[] };
}) {
  if (result.success || !result.error)
    throw new Error("expected a schema failure");
  return result.error.issues.map((issue) => issue.message);
}

describe("permits", () => {
  it("forms a cumulative 4x4 matrix over all roles, including equal roles", () => {
    const roleOrder = [
      "consumer",
      "curator",
      "reviewer",
      "administrator",
    ] as const;
    const expected = [
      [true, false, false, false],
      [true, true, false, false],
      [true, true, true, false],
      [true, true, true, true],
    ];
    for (const [i, actual] of roleOrder.entries())
      for (const [j, required] of roleOrder.entries())
        expect(permits(actual, required)).toBe(expected[i][j]);
  });
});

describe("DatasetError", () => {
  it("carries code, status and message with retryable defaulting to false", () => {
    const err = new DatasetError("E_TEST", 503, "try later");
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("E_TEST");
    expect(err.status).toBe(503);
    expect(err.message).toBe("try later");
    expect(err.retryable).toBe(false);
  });
  it("accepts an explicit retryable flag", () => {
    const err = new DatasetError("E_TEST", 500, "boom", true);
    expect(err.retryable).toBe(true);
    expect(err).toBeInstanceOf(Error);
  });
});

describe("metricSchema refinements", () => {
  it("accepts exact or approximate precision with a value and unknown without one", () => {
    expect(metricSchema.parse(validMetric).value).toBe(12);
    expect(
      metricSchema.parse({ ...validMetric, precision: "approximate" })
        .precision,
    ).toBe("approximate");
    expect(
      metricSchema.parse({ ...validMetric, precision: "unknown", value: null })
        .precision,
    ).toBe("unknown");
  });
  it("rejects unknown precision carrying an inferred numeric value", () => {
    const result = metricSchema.safeParse({
      ...validMetric,
      precision: "unknown",
    });
    expect(failureMessages(result)).toContain(
      "Unknown metrics cannot carry an inferred numeric value.",
    );
  });
  it("rejects exact or approximate precision without a value", () => {
    for (const precision of ["exact", "approximate"] as const) {
      const result = metricSchema.safeParse({
        ...validMetric,
        precision,
        value: null,
      });
      expect(failureMessages(result)).toContain(
        "A numeric interpretation requires a value.",
      );
    }
  });
});

describe("observationSchema refinements", () => {
  it("accepts a fully valid complete observation", () => {
    const parsed = observationSchema.parse(validObservation);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.evidence).toHaveLength(1);
  });
  it("rejects complete observations with empty or whitespace-only bodies", () => {
    for (const body of ["", "   "]) {
      const result = observationSchema.safeParse({ ...validObservation, body });
      expect(failureMessages(result)).toContain(
        "Complete bodies must be readable; article previews are partial.",
      );
    }
  });
  it("rejects complete article previews even when a body is present", () => {
    const result = observationSchema.safeParse({
      ...validObservation,
      postType: "article_preview",
    });
    expect(failureMessages(result)).toContain(
      "Complete bodies must be readable; article previews are partial.",
    );
  });
  it("allows partial observations without a body", () => {
    const parsed = observationSchema.parse({
      ...validObservation,
      completeness: "partial",
      body: null,
    });
    expect(parsed.body).toBeNull();
  });
  it("rejects duplicate metric kinds in one observation", () => {
    const likes = { kind: "likes", raw: "1", value: 1, precision: "exact" };
    const result = observationSchema.safeParse({
      ...validObservation,
      metrics: [likes, { ...likes, raw: "2" }],
    });
    expect(failureMessages(result)).toContain(
      "Duplicate metric kinds in one observation.",
    );
  });
});

describe("observationSchema nested constraints", () => {
  const withEvidence = (evidence: unknown) => ({
    ...validObservation,
    evidence,
  });
  const evidenceEntry = {
    frameId: "f",
    field: "body",
    confidence: 0.5,
    box: { x: 0, y: 0, width: 0.5, height: 0.5 },
  };
  it("requires between 1 and 200 evidence entries", () => {
    expect(observationSchema.safeParse(withEvidence([])).success).toBe(false);
    const many = Array.from({ length: 201 }, (_, i) => ({
      ...evidenceEntry,
      frameId: `f${i}`,
    }));
    expect(observationSchema.safeParse(withEvidence(many)).success).toBe(false);
    const max = many.slice(0, 200);
    expect(observationSchema.safeParse(withEvidence(max)).success).toBe(true);
  });
  it("bounds evidence confidence to 0..1 and box geometry to positive sizes within 0..1", () => {
    expect(
      observationSchema.safeParse(
        withEvidence([{ ...evidenceEntry, confidence: 0 }]),
      ).success,
    ).toBe(true);
    expect(
      observationSchema.safeParse(
        withEvidence([{ ...evidenceEntry, confidence: 1 }]),
      ).success,
    ).toBe(true);
    expect(
      observationSchema.safeParse(
        withEvidence([{ ...evidenceEntry, confidence: 1.5 }]),
      ).success,
    ).toBe(false);
    expect(
      observationSchema.safeParse(
        withEvidence([{ ...evidenceEntry, confidence: -0.1 }]),
      ).success,
    ).toBe(false);
    expect(
      observationSchema.safeParse(
        withEvidence([{ ...evidenceEntry, box: null }]),
      ).success,
    ).toBe(true);
    const badBoxes = [
      { x: -0.1, y: 0, width: 0.5, height: 0.5 },
      { x: 0, y: 1.5, width: 0.5, height: 0.5 },
      { x: 0, y: 0, width: 0, height: 0.5 },
      { x: 0, y: 0, width: 0.5, height: -1 },
      { x: 0, y: 0, width: 2, height: 0.5 },
      { x: 0, y: 0, width: 0.5, height: 1.5 },
    ];
    for (const box of badBoxes)
      expect(
        observationSchema.safeParse(withEvidence([{ ...evidenceEntry, box }]))
          .success,
      ).toBe(false);
  });
  it("caps hashtags, links and metrics and rejects unknown keys", () => {
    expect(
      observationSchema.safeParse({
        ...validObservation,
        hashtags: Array.from({ length: 101 }, (_, i) => `t${i}`),
      }).success,
    ).toBe(false);
    expect(
      observationSchema.safeParse({
        ...validObservation,
        hashtags: Array.from({ length: 100 }, (_, i) => `t${i}`),
      }).success,
    ).toBe(true);
    expect(
      observationSchema.safeParse({
        ...validObservation,
        hashtags: ["x".repeat(301)],
      }).success,
    ).toBe(false);
    expect(
      observationSchema.safeParse({
        ...validObservation,
        links: Array.from({ length: 101 }, () => "https://example.com"),
      }).success,
    ).toBe(false);
    const kinds = ["likes", "comments", "reposts", "views"];
    const five = Array.from({ length: 5 }, (_, i) => ({
      kind: kinds[i % 4],
      raw: "1",
      value: 1,
      precision: "exact",
    }));
    // A fifth metric necessarily repeats a kind. Check the array limit itself.
    const overflow = observationSchema.safeParse({
      ...validObservation,
      metrics: five,
    });
    expect(overflow.error?.issues).toContainEqual(
      expect.objectContaining({
        code: "too_big",
        path: ["metrics"],
        maximum: 4,
      }),
    );
    expect(
      observationSchema.safeParse({
        ...validObservation,
        metrics: five.slice(0, 4),
      }).success,
    ).toBe(true);
    expect(
      observationSchema.safeParse({ ...validObservation, unknownKey: 1 })
        .success,
    ).toBe(false);
    expect(
      observationSchema.safeParse({ ...validObservation, platform: "tiktok" })
        .success,
    ).toBe(false);
  });
});

describe("inspiration", () => {
  it("embeds the observed body followed by the serialized patterns", () => {
    const observed = observationSchema.parse(validObservation);
    const patterns = patternSchema.parse(validPatterns);
    expect(inspiration(observed, patterns)).toBe(
      `hello world\n${JSON.stringify(patterns)}`,
    );
  });
  it("falls back to an empty body when body is null", () => {
    const observed = observationSchema.parse({
      ...validObservation,
      completeness: "partial",
      body: null,
    });
    const patterns = patternSchema.parse(validPatterns);
    expect(inspiration(observed, patterns)).toBe(
      `\n${JSON.stringify(patterns)}`,
    );
  });
});

describe("exported schemas", () => {
  it("validates uuid ids", () => {
    expect(id.parse(uuid)).toBe(uuid);
    expect(id.safeParse("not-a-uuid").success).toBe(false);
  });
  it("validates permission tri-state objects strictly", () => {
    const ok = {
      internalReview: "allowed",
      externalModel: "denied",
      downstreamUse: "unknown",
    };
    expect(permissionSchema.parse(ok)).toEqual(ok);
    expect(
      permissionSchema.safeParse({ ...ok, internalReview: "yes" }).success,
    ).toBe(false);
    expect(permissionSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
  it("validates pattern labels (max 300, nullable) and explanation (max 2000)", () => {
    expect(patternSchema.parse(validPatterns).hook).toBe("question");
    expect(
      patternSchema.parse({ ...validPatterns, hook: null }).hook,
    ).toBeNull();
    expect(
      patternSchema.safeParse({ ...validPatterns, hook: "x".repeat(301) })
        .success,
    ).toBe(false);
    expect(
      patternSchema.safeParse({
        ...validPatterns,
        explanation: "x".repeat(2001),
      }).success,
    ).toBe(false);
    expect(
      patternSchema.safeParse({ ...validPatterns, extra: "no" }).success,
    ).toBe(false);
  });
  it("caps extraction posts at 40", () => {
    const posts = Array.from({ length: 40 }, () => validObservation);
    expect(extractionSchema.parse({ posts }).posts).toHaveLength(40);
    expect(
      extractionSchema.safeParse({ posts: [...posts, validObservation] })
        .success,
    ).toBe(false);
  });
  it("requires nonnegative integer frame timestamps", () => {
    expect(
      frameSchema.parse({ id: "f", key: "k", timestampMs: 0 }).timestampMs,
    ).toBe(0);
    expect(
      frameSchema.safeParse({ id: "f", key: "k", timestampMs: -1 }).success,
    ).toBe(false);
    expect(
      frameSchema.safeParse({ id: "f", key: "k", timestampMs: 1.5 }).success,
    ).toBe(false);
  });
  it("validates uploads including byte bounds and offset datetimes", () => {
    const base = {
      workspaceId: uuid,
      filename: "clip.mp4",
      bytes: 1024,
      mediaType: "video/mp4",
      declaration: "recorded with consent",
    };
    expect(uploadSchema.parse(base).bytes).toBe(1024);
    expect(uploadSchema.parse(base).capturedAt).toBeUndefined();
    expect(uploadSchema.parse({ ...base, bytes: 1024 ** 3 }).bytes).toBe(
      1024 ** 3,
    );
    expect(
      uploadSchema.safeParse({ ...base, bytes: 1024 ** 3 + 1 }).success,
    ).toBe(false);
    expect(uploadSchema.safeParse({ ...base, bytes: 0 }).success).toBe(false);
    expect(uploadSchema.safeParse({ ...base, bytes: -1 }).success).toBe(false);
    expect(uploadSchema.safeParse({ ...base, bytes: 2.5 }).success).toBe(false);
    expect(
      uploadSchema.parse({ ...base, capturedAt: "2024-01-01T00:00:00Z" })
        .capturedAt,
    ).toBe("2024-01-01T00:00:00Z");
    expect(
      uploadSchema.parse({ ...base, capturedAt: "2024-01-01T00:00:00+02:00" })
        .capturedAt,
    ).toBe("2024-01-01T00:00:00+02:00");
    expect(
      uploadSchema.parse({ ...base, capturedAt: null }).capturedAt,
    ).toBeNull();
    expect(
      uploadSchema.safeParse({ ...base, capturedAt: "2024-01-01T00:00:00" })
        .success,
    ).toBe(false);
    expect(
      uploadSchema.safeParse({ ...base, capturedAt: "yesterday" }).success,
    ).toBe(false);
    expect(
      uploadSchema.safeParse({ ...base, mediaType: "image/png" }).success,
    ).toBe(false);
    expect(
      uploadSchema.safeParse({ ...base, workspaceId: "nope" }).success,
    ).toBe(false);
    expect(
      uploadSchema.safeParse({ ...base, declaration: "short" }).success,
    ).toBe(false);
    expect(
      uploadSchema.safeParse({ ...base, declaration: "x".repeat(4001) })
        .success,
    ).toBe(false);
  });
  it("validates patches with nullable patterns", () => {
    const observed = observationSchema.parse(validObservation);
    const base = { expectedRevision: uuid, observed, patterns: null };
    expect(patchSchema.parse(base).patterns).toBeNull();
    expect(
      patchSchema.parse({ ...base, patterns: validPatterns }).patterns,
    ).toEqual(validPatterns);
    expect(
      patchSchema.safeParse({
        ...base,
        patterns: { ...validPatterns, hook: 1 },
      }).success,
    ).toBe(false);
  });
  it("defaults review reasons to an empty string", () => {
    expect(
      reviewSchema.parse({ expectedRevision: uuid, action: "approve" }).reason,
    ).toBe("");
    expect(
      reviewSchema.parse({
        expectedRevision: uuid,
        action: "reject",
        reason: "no",
      }).reason,
    ).toBe("no");
    expect(
      reviewSchema.safeParse({ expectedRevision: uuid, action: "delete" })
        .success,
    ).toBe(false);
    expect(
      reviewSchema.safeParse({
        expectedRevision: uuid,
        action: "approve",
        reason: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });
  it("allows empty filters and applies search defaults with limit bounds 1..50", () => {
    expect(filterSchema.parse({})).toEqual({});
    expect(filterSchema.parse({ platform: "x", topic: "ai" })).toEqual({
      platform: "x",
      topic: "ai",
    });
    expect(filterSchema.safeParse({ platform: "tiktok" }).success).toBe(false);
    const parsed = searchSchema.parse({ workspaceId: uuid });
    expect(parsed).toMatchObject({
      query: "",
      mode: "keyword",
      filters: {},
      limit: 10,
    });
    expect(searchSchema.parse({ workspaceId: uuid, limit: 1 }).limit).toBe(1);
    expect(searchSchema.parse({ workspaceId: uuid, limit: 50 }).limit).toBe(50);
    expect(
      searchSchema.safeParse({ workspaceId: uuid, limit: 0 }).success,
    ).toBe(false);
    expect(
      searchSchema.safeParse({ workspaceId: uuid, limit: 51 }).success,
    ).toBe(false);
    expect(
      searchSchema.safeParse({ workspaceId: uuid, limit: 2.5 }).success,
    ).toBe(false);
  });
  it("trims answer questions and defaults platform and mode", () => {
    const parsed = answerRequestSchema.parse({
      workspaceId: uuid,
      question: "  hi there  ",
    });
    expect(parsed.question).toBe("hi there");
    expect(parsed.platform).toBe("x");
    expect(parsed.mode).toBe("keyword");
    expect(
      answerRequestSchema.safeParse({ workspaceId: uuid, question: "   " })
        .success,
    ).toBe(false);
    expect(
      answerRequestSchema.safeParse({
        workspaceId: uuid,
        question: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });
  it("bounds answer draft statements and source ids", () => {
    const statement = { text: "  claim  ", sourceIds: ["s1"] };
    const parsed = answerDraftSchema.parse({
      status: "answered",
      statements: [statement],
    });
    expect(parsed.statements[0].text).toBe("claim");
    const six = Array.from({ length: 6 }, () => statement);
    expect(
      answerDraftSchema.parse({
        status: "insufficient_evidence",
        statements: six,
      }).statements,
    ).toHaveLength(6);
    expect(
      answerDraftSchema.safeParse({
        status: "answered",
        statements: [...six, statement],
      }).success,
    ).toBe(false);
    expect(
      answerDraftSchema.safeParse({
        status: "answered",
        statements: [{ text: "c", sourceIds: [] }],
      }).success,
    ).toBe(false);
    expect(
      answerDraftSchema.safeParse({
        status: "answered",
        statements: [
          {
            text: "c",
            sourceIds: Array.from({ length: 6 }, (_, i) => `s${i}`),
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      answerDraftSchema.safeParse({
        status: "answered",
        statements: [{ text: "  ", sourceIds: ["s1"] }],
      }).success,
    ).toBe(false);
  });
  it("validates relay plans", () => {
    const plan = {
      intent: "general",
      response: "r",
      query: "q",
      purpose: "answer",
      reusePrevious: false,
    };
    expect(relayPlanSchema.parse(plan)).toEqual(plan);
    expect(
      relayPlanSchema.safeParse({ ...plan, intent: "other" }).success,
    ).toBe(false);
    expect(
      relayPlanSchema.safeParse({ ...plan, response: "x".repeat(6001) })
        .success,
    ).toBe(false);
  });
});

describe("csv edge cases", () => {
  const header =
    "schemaVersion,generatedAt,workspaceId,postId,revisionId,platform,postType,author,handle,body,publicationLabel,completeness,engagementObservations,creativePatterns,modelVersions,provenance";
  it("emits a header-only document for an empty record set", () => {
    expect(csv([])).toBe(`${header}\r\n\r\n`);
  });
  it("serializes objects as JSON and nullish cells as \\N", () => {
    const result = csv([
      {
        creativePatterns: { hook: "q" },
        handle: null,
        body: undefined,
        schemaVersion: 1,
      },
    ]);
    expect(result).toContain('"{""hook"":""q""}"');
    expect(result).toContain('"\\N"');
    expect(result).toContain('"1"');
  });
  it("escapes backslashes before quoting", () => {
    expect(csv([{ body: "a\\b" }])).toContain('"a\\\\b"');
  });
  it("prefixes formula-like strings for =, +, - and @ even with leading whitespace", () => {
    for (const prefix of ["=1+1", "+2", "-3", "@cmd", "  =spaced", "\t-1"]) {
      const result = csv([{ body: prefix }]);
      expect(result).toContain(`"'${prefix}"`);
    }
  });
  it("does not prefix non-string cells that look like formulas", () => {
    const result = csv([{ author: -5 }]);
    expect(result).toContain('"-5"');
    expect(result).not.toContain("'-5");
  });
  it("doubles embedded quotes", () => {
    expect(csv([{ body: 'say "hi"' }])).toContain('"say ""hi"""');
  });
});

describe("diversify grouping and limits", () => {
  it("groups by threadId first, then canonicalId, then id", () => {
    const rows = [
      { id: "1", author: "a", threadId: "t1", canonicalId: "c0" },
      { id: "2", author: "b", threadId: "t1" },
      { id: "3", author: "c", threadId: null, canonicalId: "c1" },
      { id: "4", author: "d", threadId: null, canonicalId: "c1" },
      { id: "5", author: "e", threadId: "t2", canonicalId: "c1" },
      { id: "6", author: "f" },
    ];
    expect(diversify(rows, 10).map((r) => r.id)).toEqual(["1", "3", "5", "6"]);
  });
  it("caps each author at two rows and never counts null authors", () => {
    const rows = [
      { id: "1", author: "a" },
      { id: "2", author: "a" },
      { id: "3", author: "a" },
      { id: "4", author: null },
      { id: "5", author: null },
      { id: "6", author: null },
    ];
    expect(diversify(rows, 10).map((r) => r.id)).toEqual([
      "1",
      "2",
      "4",
      "5",
      "6",
    ]);
  });
  it("applies the limit after filtering", () => {
    const rows = [
      { id: "1", author: "a", threadId: "same" },
      { id: "2", author: "b", threadId: "same" },
      { id: "3", author: "c" },
      { id: "4", author: "d" },
    ];
    expect(diversify(rows, 2).map((r) => r.id)).toEqual(["1", "3"]);
  });
});
