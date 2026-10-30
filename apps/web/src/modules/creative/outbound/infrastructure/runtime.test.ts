import { describe, expect, it } from "vitest";
import { OUTBOUND_RELEASE_VERSION, outboundConfiguration } from "./runtime";

const configured = {
  OPENAI_API_KEY: "synthetic-key",
  OUTBOUND_GENERATION_MODEL: "configured",
  OUTBOUND_REVIEWER_MODEL: "configured",
  OUTBOUND_GENERATION_ENABLED: "true",
  OUTBOUND_RELEASE_VERSION,
};
describe("outbound release boundary", () => {
  it("keeps production disabled until source acceptance is recorded", () => {
    expect(
      outboundConfiguration({ ...configured, NODE_ENV: "production" })
        .generationEnabled,
    ).toBe(false);
  });
  it("permits isolated local acceptance with real models and Billing", () => {
    expect(
      outboundConfiguration({
        ...configured,
        NODE_ENV: "development",
        OUTBOUND_LOCAL_ACCEPTANCE: "true",
        APP_ORIGIN: "http://localhost:3026",
        DATABASE_URL: "postgres://localhost/outbound_test_browser",
      }).generationEnabled,
    ).toBe(true);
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
    "cannot use acceptance configuration outside disposable local environment %j",
    (override) => {
      expect(
        outboundConfiguration({
          ...configured,
          NODE_ENV: "development",
          OUTBOUND_LOCAL_ACCEPTANCE: "true",
          APP_ORIGIN: "http://localhost:3026",
          DATABASE_URL: "postgres://localhost/outbound_test_browser",
          ...override,
        }).generationEnabled,
      ).toBe(false);
    },
  );
  it("reports reviewer availability independently from paid generation", () => {
    expect(
      outboundConfiguration({
        OPENAI_API_KEY: "test",
        OUTBOUND_REVIEWER_MODEL: "configured",
      }),
    ).toMatchObject({ reviewEnabled: true, generationEnabled: false });
  });
});
