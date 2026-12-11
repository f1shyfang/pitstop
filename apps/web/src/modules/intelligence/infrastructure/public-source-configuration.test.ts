import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPublicSourceConfiguration } from "./public-source-configuration";

describe("public source deployment prerequisites", () => {
  beforeEach(() => {
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 19).toString("base64url"),
        retained: [],
      }),
    );
    vi.stubEnv(
      "INTELLIGENCE_RESEARCH_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 13).toString("base64url"),
        retained: [],
      }),
    );
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "synthetic-source-content-digest".padEnd(40, "x"),
    );
    vi.stubEnv("TAVILY_API_KEY", "synthetic-tavily-key");
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "synthetic-internal-token".padEnd(40, "x"),
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "true");
    // Identifies a controlled test policy, not verified deployed licensing/retention.
    vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "a".repeat(64));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("allows only the configured public-source family", () => {
    const result = readPublicSourceConfiguration("customer_sources");
    expect(result.ready).toBe(true);
    expect(result.config).toMatchObject({
      metaReady: false,
      analysisReady: false,
    });
    expect(result.revision).toMatch(/^[0-9a-f]{64}$/);
  });
  it.each([undefined, "", "approved", "A".repeat(64), "a".repeat(63)])(
    "requires a canonical policy digest (%s)",
    (policy) => {
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", policy);
      const result = readPublicSourceConfiguration("trend_sources");
      expect(result.ready).toBe(false);
      expect(result.config.privacyReady).toBe(false);
      expect(result.unavailableReasons).toContain(
        "public_source_policy_not_configured",
      );
    },
  );
  it("pins policy changes in the accepted provider revision", () => {
    const before = readPublicSourceConfiguration("customer_sources").revision;
    vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "b".repeat(64));
    expect(readPublicSourceConfiguration("customer_sources").revision).not.toBe(
      before,
    );
    vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", undefined);
    expect(readPublicSourceConfiguration("customer_sources").revision).not.toBe(
      before,
    );
  });
  it.each([
    ["INTERNAL_JOB_SCOPES", "planning.jobs.run"],
    ["INTERNAL_JOB_TOKEN", "short"],
    ["INTELLIGENCE_RUNNER_ENABLED", "false"],
    ["INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", "short"],
    ["INTELLIGENCE_RESEARCH_HMAC_KEYRING", "{}"],
    ["INTELLIGENCE_ERASURE_HMAC_KEYRING", "{}"],
    ["TAVILY_API_KEY", " "],
  ])("rejects missing actual %s configuration", (name, value) => {
    vi.stubEnv(name, value);
    expect(readPublicSourceConfiguration("customer_sources").ready).toBe(false);
  });
});
