import { describe, expect, it } from "vitest";
import {
  assertMetricsSourceConfiguration,
  assertVerifiedMetricsCredential,
  type MetaVersionPolicy,
  type MetricsSourceBinding,
  parseMetricsSourceBinding,
  projectMetricsSourceBinding,
  SourceConfigurationError,
  sameMetricsSourceBinding,
} from "./source-configuration";

const policy: MetaVersionPolicy = {
  supports: (version) => version === "v25.0",
};
const youtube: MetricsSourceBinding = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  sourceId: "22222222-2222-4222-8222-222222222222",
  configurationRevision: 2,
  upstreamAccountId: "33333333-3333-4333-8333-333333333333",
  externalAccountId: "UCabc123",
  upstreamBindingRevision: "owner-rev-7",
  definitionVersion: "youtube-v1",
  provider: "youtube",
  upstreamKind: "publishing_social",
  protocol: "youtube_analytics_v2",
  metadata: { authority: "protocol", evidenceRevision: "youtube-analytics-v2" },
};

const meta: MetricsSourceBinding = {
  ...youtube,
  provider: "meta",
  upstreamKind: "advertising",
  protocol: "meta_ads_insights",
  externalAccountId: "123456",
  metadata: {
    authority: "meta_ad_account",
    verifiedAt: "2026-10-25T12:00:00Z",
    evidenceRevision: "advertising-account-rev-9",
  },
  apiVersion: "v25.0",
  reportingTimeZone: "America/New_York",
};

describe("performance source configuration identity", () => {
  it("rejects fixed-offset Intl identifiers while retaining IANA aliases", () => {
    for (const reportingTimeZone of ["+11:00", "-05:00", "11:00"]) {
      expect(() =>
        parseMetricsSourceBinding({ ...meta, reportingTimeZone }, policy),
      ).toThrow("provider_timezone_invalid");
    }
    for (const reportingTimeZone of ["UTC", "Etc/GMT+11", "US/Pacific"]) {
      expect(
        parseMetricsSourceBinding({ ...meta, reportingTimeZone }, policy),
      ).toMatchObject({ reportingTimeZone });
    }
  });

  it("accepts explicit active configuration while keeping state outside identity", () => {
    const active = assertMetricsSourceConfiguration(
      { ...youtube, state: "active" },
      policy,
    );
    expect(active.state).toBe("active");
    expect(
      sameMetricsSourceBinding(
        youtube,
        projectMetricsSourceBinding(active, policy),
      ),
    ).toBe(true);
  });

  it("rejects unknown configuration fields instead of dropping them in projection", () => {
    expect(() =>
      assertMetricsSourceConfiguration(
        { ...youtube, state: "active", unexpected: "must not be ignored" },
        policy,
      ),
    ).toThrow("source_configuration_invalid");
  });

  it("compares nested metadata independent of property order and detects any changed evidence", () => {
    const reordered = {
      ...youtube,
      metadata: {
        evidenceRevision: "youtube-analytics-v2",
        authority: "protocol" as const,
      },
    };
    expect(
      sameMetricsSourceBinding(
        parseMetricsSourceBinding(youtube, policy),
        parseMetricsSourceBinding(reordered, policy),
      ),
    ).toBe(true);
    expect(
      sameMetricsSourceBinding(youtube, {
        ...youtube,
        upstreamBindingRevision: "owner-rev-8",
      }),
    ).toBe(false);
    expect(
      sameMetricsSourceBinding(meta, {
        ...meta,
        metadata: { ...meta.metadata, evidenceRevision: "changed" },
      }),
    ).toBe(false);
  });

  it("rejects unknown binding fields and unsupported Meta policy despite a version-shaped value", () => {
    expect(() =>
      parseMetricsSourceBinding({ ...youtube, state: "active" }, policy),
    ).toThrow(SourceConfigurationError);
    expect(() =>
      parseMetricsSourceBinding({ ...meta, apiVersion: "v26.0" }, policy),
    ).toThrow("provider_version_unsupported");
    expect(() =>
      parseMetricsSourceBinding(
        { ...meta, reportingTimeZone: "Mars/Base" },
        policy,
      ),
    ).toThrow("provider_timezone_invalid");
  });

  it("requires strict parseable, unexpired credential expiry and a safe nonblank token", () => {
    const credential = {
      ...youtube,
      accessToken: "must-not-leak-secret",
      credentialExpiresAt: "2030-01-01T00:00:00Z",
    };
    expect(
      assertVerifiedMetricsCredential(credential, policy, 0).accessToken,
    ).toBe("must-not-leak-secret");
    const { credentialExpiresAt: _expiry, ...omittedExpiry } = credential;
    for (const invalid of [
      { ...credential, credentialExpiresAt: "never" },
      { ...credential, credentialExpiresAt: "2000-01-01T00:00:00Z" },
      { ...credential, credentialExpiresAt: "2026-01-01T00:00:00Z" },
      omittedExpiry,
      { ...credential, accessToken: " " },
      { ...credential, accessToken: "bad\ntoken" },
      { ...credential, unexpected: true },
    ]) {
      let thrown: unknown;
      try {
        assertVerifiedMetricsCredential(
          invalid,
          policy,
          Date.parse("2026-01-01T00:00:00Z"),
        );
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error)?.message).toBe("credential_invalid");
      expect((thrown as Error)?.message).not.toContain("must-not-leak-secret");
    }
  });
});
