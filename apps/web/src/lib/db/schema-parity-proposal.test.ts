import { describe, expect, it } from "vitest";
import {
  applyParitySourceEdits,
  proposeNativeParitySchemas,
} from "./schema-parity-proposal";

describe("reviewable native schema source proposals", () => {
  it("changes only the requested metadata spans while preserving column/default text", () => {
    const source =
      'pgTable("rows", {id: uuid("id").defaultRandom().primaryKey()}, oldCallback)';
    const inline = source.indexOf(".primaryKey()");
    const callback = source.indexOf("oldCallback");
    expect(
      applyParitySourceEdits(source, [
        {
          start: inline,
          end: inline + ".primaryKey()".length,
          replacement: ".notNull()",
        },
        {
          start: callback,
          end: callback + "oldCallback".length,
          replacement: "canonicalCallback",
        },
      ]),
    ).toBe(
      'pgTable("rows", {id: uuid("id").defaultRandom().notNull()}, canonicalCallback)',
    );
  });

  it("rejects overlapping edits and out-of-file ranges", () => {
    expect(() =>
      applyParitySourceEdits("unchanged", [
        { start: 0, end: 4, replacement: "first" },
        { start: 3, end: 5, replacement: "overlap" },
      ]),
    ).toThrow("overlapping schema source edits");
    expect(() =>
      applyParitySourceEdits("unchanged", [
        { start: -1, end: 4, replacement: "bad" },
      ]),
    ).toThrow();
    expect(() =>
      applyParitySourceEdits("unchanged", [
        { start: 0, end: 100, replacement: "bad" },
      ]),
    ).toThrow();
  });

  it("refuses checkout or existing output targets before opening any database", async () => {
    await expect(
      proposeNativeParitySchemas("/home/existing-checkout", "unused.json"),
    ).rejects.toThrow("disposable /tmp");
    await expect(
      proposeNativeParitySchemas("/tmp", "unused.json"),
    ).rejects.toThrow("disposable /tmp");
    await expect(
      proposeNativeParitySchemas("/tmp/../home/checkout", "unused.json"),
    ).rejects.toThrow("disposable /tmp");
  });
});
