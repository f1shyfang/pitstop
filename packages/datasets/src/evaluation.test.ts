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
