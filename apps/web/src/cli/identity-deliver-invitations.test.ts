import { describe, expect, it } from "vitest";
import { parseRunnerLimit } from "./identity-deliver-invitations";

describe("identity invitation runner CLI arguments", () => {
  it("uses the server batch default or accepts a bounded explicit limit", () => {
    expect(parseRunnerLimit(["--once"])).toBeUndefined();
    expect(parseRunnerLimit(["--once", "--limit", "1"])).toBe(1);
    expect(parseRunnerLimit(["--once", "--limit=25"])).toBe(25);
  });

  it("rejects unknown, duplicated, malformed and oversized options", () => {
    for (const args of [
      ["--unknown"],
      [],
      ["--limit", "1"],
      ["--once", "--limit"],
      ["--once", "--limit", "0"],
      ["--once", "--limit", "26"],
      ["--once", "--limit", "2.5"],
      ["--once", "--limit", "1", "--limit=2"],
    ])
      expect(() => parseRunnerLimit(args)).toThrow();
  });
});
