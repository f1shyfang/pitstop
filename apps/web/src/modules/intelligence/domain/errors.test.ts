import { describe, expect, it } from "vitest";
import { IntelligenceError, normalizeName, normalizeWebsite } from "./errors";

describe("intelligence field normalization", () => {
  it("normalizes unicode and requires trimmed bounded names", () => {
    expect(normalizeName("  Ａcme  ")).toBe("Acme");
    expect(() => normalizeName("\u0000bad")).toThrow(IntelligenceError);
  });
  it("canonicalizes reference URLs without fetching them", () => {
    expect(normalizeWebsite("Example.com/")).toBe("https://example.com");
    expect(() => normalizeWebsite("http://127.0.0.1/admin")).toThrow(
      "invalid_website",
    );
    expect(() => normalizeWebsite("https://user:pass@example.com")).toThrow(
      "invalid_website",
    );
  });
});
