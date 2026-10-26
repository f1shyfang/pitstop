import { describe, expect, it } from "vitest";
import { parseCanonicalRuntimeCliArgs } from "./canonical-runtime-cli";

describe("canonical runtime CLI arguments", () => {
  const args = [
    "--mode",
    "proposal",
    "--grant",
    "grant.json",
    "--grant-sha256",
    "a".repeat(64),
    "--runtime-envelope",
    "envelope.json",
    "--runtime-envelope-sha256",
    "b".repeat(64),
  ];

  it("requires both independently pinned authorization documents", () => {
    expect(parseCanonicalRuntimeCliArgs(args).envelopePath).toBe(
      "envelope.json",
    );
    expect(() => parseCanonicalRuntimeCliArgs(args.slice(0, 6))).toThrow(
      /all five/,
    );
  });

  it("rejects duplicate flags and unknown runtime injection options", () => {
    expect(() =>
      parseCanonicalRuntimeCliArgs([...args, "--mode", "fresh"]),
    ).toThrow(/unique named/);
    expect(() =>
      parseCanonicalRuntimeCliArgs([...args, "--runtime", "./module.js"]),
    ).toThrow(/unknown CLI option/);
  });
});
