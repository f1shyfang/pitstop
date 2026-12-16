import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCompetitorConfiguration } from "./competitor-configuration";

describe("competitor research deployment prerequisites", () => {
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
    vi.stubEnv(
      "META_AD_LIBRARY_ACCESS_TOKEN",
      "controlled-provider-credential",
    );
    vi.stubEnv("META_AD_LIBRARY_API_VERSION", "v23.0");
    vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "au, US");
    vi.stubEnv("META_AD_LIBRARY_RIGHTS_CONFIRMED", "true");
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "b".repeat(64));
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

  it("requires its own reviewed policy and rights even when public sources are approved", () => {
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", undefined);
    expect(readCompetitorConfiguration()).toMatchObject({
      ready: false,
      config: { privacyReady: false },
    });
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "a".repeat(64));
    vi.stubEnv("META_AD_LIBRARY_RIGHTS_CONFIRMED", "false");
    expect(readCompetitorConfiguration()).toMatchObject({
      ready: false,
      config: { metaReady: false },
    });
  });
  it("pins normalized ordered countries and reviewed policy without binding a rotating credential", () => {
    const first = readCompetitorConfiguration();
    expect(first).toMatchObject({
      ready: true,
      unavailableReasons: [],
      meta: { countries: ["AU", "US"] },
      config: {
        maxCompetitors: 10,
        workerReady: true,
        metaReady: true,
        privacyReady: true,
        tavilyReady: false,
        analysisReady: false,
      },
    });
    expect(first.revision).toMatch(/^[a-f0-9]{64}$/);
    vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "other-controlled-token");
    vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "AU,US");
    expect(readCompetitorConfiguration().revision).toBe(first.revision);
    vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "US,AU");
    expect(readCompetitorConfiguration().revision).not.toBe(first.revision);
    vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "AU,US");
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "c".repeat(64));
    expect(readCompetitorConfiguration().revision).not.toBe(first.revision);
  });
  it.each([
    ["META_AD_LIBRARY_ACCESS_TOKEN", "   "],
    ["META_AD_LIBRARY_COUNTRIES", "AU,"],
    ["META_AD_LIBRARY_COUNTRIES", "AU,au"],
    ["META_AD_LIBRARY_COUNTRIES", "not-a-country"],
    ["META_AD_LIBRARY_API_VERSION", "latest"],
    ["META_AD_LIBRARY_RIGHTS_CONFIRMED", undefined],
    ["INTELLIGENCE_ERASURE_HMAC_KEYRING", "{}"],
    ["INTELLIGENCE_RESEARCH_HMAC_KEYRING", "invalid"],
    ["INTELLIGENCE_RUNNER_ENABLED", "false"],
    ["INTERNAL_JOB_SCOPES", "not-the-job"],
    ["INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", "short"],
    ["INTELLIGENCE_COMPETITOR_POLICY_SHA256", "approved"],
  ])("does not enable new competitor dispatch without %s", (name, value) => {
    vi.stubEnv(name as string, value);
    const current = readCompetitorConfiguration();
    expect(current.ready).toBe(false);
    expect(current.unavailableReasons.length).toBeGreaterThan(0);
    expect(JSON.stringify(current.unavailableReasons)).not.toContain(
      "controlled-provider-credential",
    );
    expect(
      current.keyring &&
        current.config.metaReady &&
        current.config.workerReady &&
        current.config.privacyReady,
    ).toBeFalsy();
  });
});
