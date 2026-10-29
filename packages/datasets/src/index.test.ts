import { describe, expect, it } from "vitest";
import { csv, diversify, eligible, permits } from "./index";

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
