import { describe, expect, it, vi } from "vitest";
import { OUTBOUND_RELEASE_IDENTITY } from "./release-identity";

type ReleaseOverrides = Partial<
  Record<keyof typeof OUTBOUND_RELEASE_IDENTITY, string>
>;

async function configure(
  verified: boolean,
  environment: Record<string, string | undefined>,
  identityOverrides: ReleaseOverrides = {},
) {
  vi.resetModules();
  vi.doMock("./release-identity", async () => ({
    OUTBOUND_RELEASE_IDENTITY: {
      ...OUTBOUND_RELEASE_IDENTITY,
      ...identityOverrides,
    },
    OUTBOUND_RELEASE_VERIFIED: verified,
  }));
  const { outboundConfiguration } = await import("./runtime");
  const result = outboundConfiguration(environment);
  vi.doUnmock("./release-identity");
  return result;
}

const configured = {
  OPENAI_API_KEY: "synthetic-key",
  OUTBOUND_GENERATION_MODEL: OUTBOUND_RELEASE_IDENTITY.generationModel,
  OUTBOUND_REVIEWER_MODEL: OUTBOUND_RELEASE_IDENTITY.reviewerModel,
  OUTBOUND_GENERATION_ENABLED: "true",
  OUTBOUND_RELEASE_VERSION: OUTBOUND_RELEASE_IDENTITY.releaseVersion,
};

describe("outbound release boundary", () => {
  it("keeps production review and generation unverified until attested", async () => {
    const result = await configure(false, {
      ...configured,
      NODE_ENV: "production",
    });
    expect(result).toMatchObject({
      generationEnabled: false,
      reviewEnabled: false,
      validatorVersion: `unverified:${OUTBOUND_RELEASE_IDENTITY.validatorVersion}`,
    });
    expect(result.missing).toContain("release_acceptance_pending");
  });

  it("enables the exact pinned release after static source attestation", async () => {
    expect(
      await configure(true, { ...configured, NODE_ENV: "production" }),
    ).toMatchObject({
      generationEnabled: true,
      reviewEnabled: true,
      generationModel: OUTBOUND_RELEASE_IDENTITY.generationModel,
      reviewerModel: OUTBOUND_RELEASE_IDENTITY.reviewerModel,
      generatorVersion: OUTBOUND_RELEASE_IDENTITY.generatorVersion,
      validatorVersion: OUTBOUND_RELEASE_IDENTITY.validatorVersion,
    });
  });

  it("keeps approved review available when paid generation is disabled or its model is absent", async () => {
    const { OUTBOUND_GENERATION_MODEL: _, ...reviewOnly } = configured;
    expect(
      await configure(true, {
        ...reviewOnly,
        OUTBOUND_GENERATION_ENABLED: "false",
        NODE_ENV: "production",
      }),
    ).toMatchObject({
      generationEnabled: false,
      reviewEnabled: true,
      validatorVersion: OUTBOUND_RELEASE_IDENTITY.validatorVersion,
    });
  });

  it.each([
    {
      name: "generation model",
      env: { OUTBOUND_GENERATION_MODEL: "unapproved-model" },
      missing: "generation_release_identity_mismatch",
      reviewEnabled: true,
    },
    {
      name: "reviewer model",
      env: { OUTBOUND_REVIEWER_MODEL: "unapproved-model" },
      missing: "reviewer_release_identity_mismatch",
      reviewEnabled: false,
    },
    {
      name: "release label",
      env: { OUTBOUND_RELEASE_VERSION: "different-release" },
      missing: "release_verification",
      reviewEnabled: false,
    },
  ])("rejects an unpinned $name", async ({ env, missing, reviewEnabled }) => {
    const result = await configure(true, {
      ...configured,
      ...env,
      NODE_ENV: "production",
    });
    expect(result.generationEnabled).toBe(false);
    expect(result.reviewEnabled).toBe(reviewEnabled);
    expect(result.missing).toContain(missing);
    if (!reviewEnabled) expect(result.validatorVersion).toMatch(/^unverified:/);
  });

  it.each([
    ["generator hash", { generatorVersion: "changed-generator-hash" }],
    ["reviewer hash", { validatorVersion: "changed-reviewer-hash" }],
    ["schema version", { schemaVersion: "changed-schema" }],
    ["settings version", { settingsVersion: "changed-settings" }],
    ["prompt version", { promptVersion: "changed-prompt" }],
  ] as const)("rejects a changed pinned %s", async (_name, overrides) => {
    const result = await configure(
      true,
      { ...configured, NODE_ENV: "production" },
      overrides,
    );
    expect(result.generationEnabled).toBe(false);
    expect(result.reviewEnabled).toBe(_name === "generator hash");
    if (_name !== "generator hash")
      expect(result.validatorVersion).toMatch(/^unverified:/);
  });

  it("permits isolated local acceptance for diagnostics", async () => {
    const result = await configure(false, {
      ...configured,
      OUTBOUND_GENERATION_MODEL: "local-diagnostic-model",
      OUTBOUND_REVIEWER_MODEL: "local-diagnostic-reviewer",
      NODE_ENV: "development",
      OUTBOUND_LOCAL_ACCEPTANCE: "true",
      APP_ORIGIN: "http://localhost:3026",
      DATABASE_URL: "postgres://localhost/outbound_test_browser",
    });
    expect(result.generationEnabled).toBe(true);
    expect(result.reviewEnabled).toBe(true);
  });

  it.each([
    { NODE_ENV: "production" },
    { DATABASE_URL: "postgres://remote.invalid/outbound_test_browser" },
    { DATABASE_URL: "postgres://localhost/production" },
    {
      DATABASE_URL_UNPOOLED: "postgres://remote.invalid/outbound_test_browser",
    },
    { APP_ORIGIN: "https://production.invalid" },
  ])(
    "cannot use local acceptance outside an isolated local environment %j",
    async (override) => {
      const result = await configure(false, {
        ...configured,
        NODE_ENV: "development",
        OUTBOUND_LOCAL_ACCEPTANCE: "true",
        APP_ORIGIN: "http://localhost:3026",
        DATABASE_URL: "postgres://localhost/outbound_test_browser",
        ...override,
      });
      expect(result.generationEnabled).toBe(false);
      expect(result.reviewEnabled).toBe(false);
    },
  );
});
