import { describe, expect, it } from "vitest";
import { type CorpusRecord, parseCorpus } from "./corpus";
import { type AnnotatedPost, evaluate } from "./evaluation";
import { DatasetError } from "./index";

const patterns = {
  hook: null,
  topic: null,
  niche: null,
  audience: null,
  tone: null,
  narrative: null,
  emotion: null,
  cta: null,
  format: null,
  persuasion: null,
  explanation: "",
};

function evidence(frameId: string, box = { x: 0, y: 0, width: 1, height: 1 }) {
  return [{ frameId, field: "body", confidence: 0.9, box }];
}

function observation(overrides: Record<string, unknown> = {}) {
  return {
    platform: "x",
    postType: "text",
    platformId: "platform-post-1",
    author: "Ada",
    handle: "@ada",
    body: "A complete readable body",
    publicationLabel: "2h",
    hashtags: ["#testing"],
    links: ["https://example.com/post"],
    metrics: [{ kind: "likes", raw: "42", value: 42, precision: "exact" }],
    mediaType: "none",
    completeness: "complete",
    incompleteReasons: [],
    threadComplete: null,
    relationship: null,
    evidence: evidence("frame-1"),
    ...overrides,
  };
}

function record(
  postId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    postId,
    sourceRecording: "recording-1",
    reviewState: "approved",
    observed: observation(),
    patterns,
    modelVersions: { extractor: "extract-v3", classifier: "classify-v1" },
    ...overrides,
  };
}

function line(value: unknown) {
  return JSON.stringify(value);
}

function uuid(i: number) {
  return `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

function capture(fn: () => unknown): DatasetError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DatasetError);
    expect(error).toBeInstanceOf(Error);
    return error as DatasetError;
  }
  throw new Error("expected the call to throw a DatasetError");
}

describe("parseCorpus", () => {
  it("parses a BOM-prefixed CRLF corpus, skips blank lines and parses modelVersions", () => {
    const text = [
      `\uFEFF${line(record(uuid(1)))}`,
      "",
      "   ",
      line(
        record(uuid(2), { observed: observation({ platform: "linkedin" }) }),
      ),
      "\t",
      line(record(uuid(3))),
    ].join("\r\n");
    const records = parseCorpus(text);
    expect(records).toHaveLength(3);
    expect(records.map((r) => r.postId)).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(records[0].modelVersions).toEqual({
      extractor: "extract-v3",
      classifier: "classify-v1",
    });
    expect(records[0].observed.completeness).toBe("complete");
    expect(records[1].observed.platform).toBe("linkedin");
    expect(records[2].reviewState).toBe("approved");
  });

  it("rejects a corpus whose UTF-8 byte length exceeds 8 MiB", () => {
    const error = capture(() => parseCorpus("a".repeat(8 * 1024 * 1024 + 1)));
    expect(error.code).toBe("CORPUS_TOO_LARGE");
    expect(error.status).toBe(413);
    expect(error.message).toBe("Corpus must be at most 8 MiB.");
  });

  it("accepts a corpus at exactly 8 MiB and only fails on the empty-corpus gate", () => {
    const error = capture(() => parseCorpus(" ".repeat(8 * 1024 * 1024)));
    expect(error.code).toBe("INVALID_CORPUS");
    expect(error.status).toBe(422);
    expect(error.message).toBe("Corpus has no posts.");
  });

  it("rejects more than 1000 posts but accepts exactly 1000", () => {
    const lines = Array.from({ length: 1001 }, (_, i) =>
      line(record(uuid(i + 1))),
    );
    const error = capture(() => parseCorpus(lines.join("\n")));
    expect(error.code).toBe("CORPUS_TOO_LARGE");
    expect(error.status).toBe(413);
    expect(error.message).toBe("Corpus must have at most 1000 posts.");
    expect(parseCorpus(lines.slice(0, 1000).join("\n"))).toHaveLength(1000);
  });

  it("reports the 1-based line number of a line that is not JSON", () => {
    const text = [
      line(record(uuid(1))),
      "{not json",
      line(record(uuid(2))),
    ].join("\n");
    const error = capture(() => parseCorpus(text));
    expect(error.code).toBe("INVALID_CORPUS");
    expect(error.status).toBe(422);
    expect(error.message).toBe(
      "Invalid complete social corpus record at line 2.",
    );
  });

  it("rejects records that fail the record schema", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["non-uuid postId", record("not-a-uuid")],
      ["empty sourceRecording", record(uuid(1), { sourceRecording: "" })],
      ["unknown reviewState", record(uuid(1), { reviewState: "archived" })],
      [
        "modelVersions key over 100 chars",
        record(uuid(1), { modelVersions: { ["k".repeat(101)]: "v" } }),
      ],
      [
        "modelVersions value over 300 chars",
        record(uuid(1), { modelVersions: { extractor: "v".repeat(301) } }),
      ],
    ];
    for (const [name, value] of cases) {
      const error = capture(() => parseCorpus(line(value)));
      expect(error.code, name).toBe("INVALID_CORPUS");
      expect(error.status, name).toBe(422);
      expect(error.message, name).toBe(
        "Invalid complete social corpus record at line 1.",
      );
    }
  });

  it("rejects non-complete observations through the completeness gate", () => {
    for (const completeness of ["partial", "unreadable"]) {
      const error = capture(() =>
        parseCorpus(
          line(record(uuid(1), { observed: observation({ completeness }) })),
        ),
      );
      expect(error.code, completeness).toBe("INVALID_CORPUS");
      expect(error.status, completeness).toBe(422);
      expect(error.message, completeness).toBe(
        "Invalid complete social corpus record at line 1.",
      );
    }
  });

  it("rejects complete observations that fail the observation refinement", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["blank body", observation({ body: "   " })],
      ["null body", observation({ body: null })],
      ["article preview", observation({ postType: "article_preview" })],
      [
        "duplicate metric kinds",
        observation({
          metrics: [
            { kind: "likes", raw: "1", value: 1, precision: "exact" },
            { kind: "likes", raw: "2", value: 2, precision: "exact" },
          ],
        }),
      ],
      ["no evidence", observation({ evidence: [] })],
      [
        "box outside 0..1",
        observation({
          evidence: evidence("frame-1", { x: 1.5, y: 0, width: 1, height: 1 }),
        }),
      ],
      [
        "zero-width box",
        observation({
          evidence: evidence("frame-1", { x: 0, y: 0, width: 0, height: 1 }),
        }),
      ],
    ];
    for (const [name, observed] of cases) {
      const error = capture(() =>
        parseCorpus(line(record(uuid(1), { observed }))),
      );
      expect(error.code, name).toBe("INVALID_CORPUS");
      expect(error.status, name).toBe(422);
    }
  });

  it("rejects a duplicate postId across two lines", () => {
    const text = [line(record(uuid(1))), line(record(uuid(1)))].join("\n");
    const error = capture(() => parseCorpus(text));
    expect(error.code).toBe("INVALID_CORPUS");
    expect(error.status).toBe(422);
    expect(error.message).toBe(
      "Invalid complete social corpus record at line 2.",
    );
  });

  it("rejects an empty or whitespace-only corpus", () => {
    for (const text of ["", "   ", "\r\n \r\n\t\n", "\uFEFF"]) {
      const error = capture(() => parseCorpus(text));
      expect(error.code).toBe("INVALID_CORPUS");
      expect(error.status).toBe(422);
      expect(error.message).toBe("Corpus has no posts.");
    }
  });

  it("throws DatasetError instances that are Errors carrying code, status and message", () => {
    const error = capture(() => parseCorpus(""));
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DatasetError);
    expect(error.code).toBe("INVALID_CORPUS");
    expect(error.status).toBe(422);
    expect(error.message).toBe("Corpus has no posts.");
    expect(error.retryable).toBe(false);
  });
});

describe("parseCorpus to evaluate integration", () => {
  it("feeds parsed corpus records into evaluate as annotated posts", () => {
    const corpus = [
      line(
        record(uuid(1), {
          observed: observation({
            platform: "x",
            body: "First complete post body",
            evidence: evidence("frame-a"),
          }),
        }),
      ),
      line(
        record(uuid(2), {
          observed: observation({
            platform: "linkedin",
            body: "Second complete post body",
            evidence: evidence("frame-b"),
          }),
        }),
      ),
      line(
        record(uuid(3), {
          observed: observation({
            platform: "x",
            body: "Third complete post body",
            evidence: evidence("frame-c"),
          }),
        }),
      ),
    ].join("\n");
    const records = parseCorpus(corpus);
    expect(records).toHaveLength(3);

    const toAnnotated = (r: CorpusRecord, id: string): AnnotatedPost => {
      const first = r.observed.evidence[0];
      if (!first.box) throw new Error("fixture requires an evidence box");
      return {
        id,
        platform: r.observed.platform,
        frameId: first.frameId,
        box: first.box,
        ranges: [{ start: 0, end: 1000 }],
        text: r.observed.body,
        readable: true,
      };
    };
    const gold = records.map((r) => toAnnotated(r, r.postId));
    const predictions = records.map((r) => toAnnotated(r, `pred-${r.postId}`));
    predictions.push({
      ...toAnnotated(records[0], "pred-extra"),
      frameId: "frame-elsewhere",
    });

    const result = evaluate(gold, predictions);
    expect(result.truePositives).toBe(3);
    expect(result.falsePositives).toBe(1);
    expect(result.falseNegatives).toBe(0);
    expect(result.precision).toBe(0.75);
    expect(result.recall).toBe(1);
    expect(result.characterErrors).toBe(0);
    expect(result.characterAccuracy).toBe(1);
    expect(result.unreadableGold).toBe(0);
    expect(result.matches).toEqual([
      { goldId: uuid(1), predictionId: `pred-${uuid(1)}` },
      { goldId: uuid(2), predictionId: `pred-${uuid(2)}` },
      { goldId: uuid(3), predictionId: `pred-${uuid(3)}` },
    ]);
  });
});
