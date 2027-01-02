import { describe, expect, it } from "vitest";
import {
  type AnnotatedPost,
  editDistance,
  evaluate,
  temporalIoU,
} from "./evaluation";

const gold: AnnotatedPost = {
  id: "a",
  platform: "x",
  frameId: "f1",
  box: { x: 0, y: 0, width: 1, height: 1 },
  ranges: [{ start: 0, end: 1000 }],
  text: "Hello\nworld",
  readable: true,
};
describe("held-out evaluation protocol", () => {
  it("counts missed readable bodies as deletions, not exclusions", () => {
    const r = evaluate([gold], []);
    expect(r.recall).toBe(0);
    expect(r.characterAccuracy).toBe(0);
    expect(r.characterErrors).toBe(11);
  });
  it("matches one-to-one and counts repeated predictions as false positives", () => {
    const r = evaluate(
      [gold],
      [
        { ...gold, id: "p1" },
        { ...gold, id: "p2" },
      ],
    );
    expect(r.truePositives).toBe(1);
    expect(r.falsePositives).toBe(1);
    expect(r.characterAccuracy).toBe(1);
  });
  it("requires platform, same-frame box and temporal overlap", () => {
    expect(
      evaluate([gold], [{ ...gold, platform: "linkedin" }]).truePositives,
    ).toBe(0);
    expect(evaluate([gold], [{ ...gold, frameId: "f2" }]).truePositives).toBe(
      0,
    );
  });
  it("unions overlapping spans and normalizes Unicode/CRLF without stripping punctuation", () => {
    expect(
      temporalIoU(
        [
          { start: 0, end: 10 },
          { start: 5, end: 15 },
        ],
        [{ start: 0, end: 15 }],
      ),
    ).toBe(1);
    expect(editDistance("é\n!", "e\u0301\r\n?").errors).toBe(1);
  });
});

describe("evaluation edge cases", () => {
  it("rejects invalid annotated intervals in temporalIoU", () => {
    expect(() => temporalIoU([{ start: -1, end: 5 }], [])).toThrow(
      "Invalid annotated interval",
    );
    expect(() => temporalIoU([], [{ start: 5, end: 5 }])).toThrow(
      "Invalid annotated interval",
    );
    expect(() => temporalIoU([{ start: 10, end: 2 }], [])).toThrow(
      "Invalid annotated interval",
    );
  });
  it("rejects more than 500 occurrences per recording", () => {
    const many: AnnotatedPost[] = Array.from({ length: 501 }, (_, i) => ({
      ...gold,
      id: `g${i}`,
    }));
    expect(() => evaluate(many, [])).toThrow(
      "Evaluate at most 500 occurrences per recording",
    );
    expect(() => evaluate([], many)).toThrow(
      "Evaluate at most 500 occurrences per recording",
    );
  });
  it("returns null ratios and zero counts for empty input", () => {
    expect(evaluate([], [])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
      characterErrors: 0,
      goldCharacters: 0,
      characterAccuracy: null,
      unreadableGold: 0,
      matches: [],
    });
  });
  it("returns 0 for disjoint spans and 1 for identical spans", () => {
    expect(temporalIoU([{ start: 0, end: 5 }], [{ start: 10, end: 15 }])).toBe(
      0,
    );
    expect(temporalIoU([{ start: 0, end: 10 }], [{ start: 0, end: 10 }])).toBe(
      1,
    );
  });
  it("treats zero-area non-overlapping boxes as no match", () => {
    const r = evaluate(
      [{ ...gold, box: { x: 0, y: 0, width: 0, height: 0 } }],
      [
        {
          ...gold,
          id: "p1",
          box: { x: 5, y: 5, width: 0, height: 0 },
        },
      ],
    );
    expect(r.truePositives).toBe(0);
    expect(r.falsePositives).toBe(1);
    expect(r.falseNegatives).toBe(1);
  });
  it("handles empty strings and CRLF normalization in editDistance", () => {
    expect(editDistance("", "")).toEqual({ errors: 0, characters: 0 });
    expect(editDistance("a\r\nb", "a\nb")).toEqual({
      errors: 0,
      characters: 3,
    });
  });
  it("invokes onReadableBody once per readable gold with text only", () => {
    const calls: {
      goldId: string;
      score: { errors: number; characters: number };
    }[] = [];
    evaluate(
      [
        gold,
        { ...gold, id: "null-text", text: null },
        { ...gold, id: "unreadable", readable: false },
      ],
      [],
      (goldId, score) => calls.push({ goldId, score }),
    );
    expect(calls).toEqual([
      { goldId: "a", score: { errors: 11, characters: 11 } },
    ]);
  });
  it("counts unreadable gold posts", () => {
    const r = evaluate(
      [
        { ...gold, id: "u1", readable: false },
        { ...gold, id: "u2", readable: false, text: null },
      ],
      [],
    );
    expect(r.unreadableGold).toBe(2);
  });
});
