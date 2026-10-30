import { describe, expect, it } from "vitest";
import { metaOAuthConfigFromEnvironment } from "./meta-connection-runtime";

describe("configured Meta connection runtime", () => {
  it("requires the exact provider approval flag and an available keyring independently of credential presence", () => {
    const env = {
      META_ADS_APP_ID: "app",
      META_ADS_APP_SECRET: "secret-value",
      META_ADS_API_VERSION: "v26.0",
      META_ADS_OAUTH_REDIRECT_URI:
        "https://app.example.com/api/advertising/oauth/meta/callback",
      META_ADS_OAUTH_REDIRECT_KEY: "meta-callback-v1",
      META_ADS_OAUTH_SESSION_BINDING_SECRET: "s".repeat(48),
      META_ADS_CONFIDENTIAL_FLOW_APPROVED: "true",
    };
    expect(
      metaOAuthConfigFromEnvironment(env, false).confidentialFlowApproved,
    ).toBe(false);
    expect(
      metaOAuthConfigFromEnvironment(
        { ...env, META_ADS_CONFIDENTIAL_FLOW_APPROVED: "yes" },
        true,
      ).confidentialFlowApproved,
    ).toBe(false);
    expect(metaOAuthConfigFromEnvironment(env, true)).toMatchObject({
      apiVersion: "v26.0",
      redirectUri: env.META_ADS_OAUTH_REDIRECT_URI,
      confidentialFlowApproved: true,
    });
  });

  it("does not synthesize absent redirect, API version, or session binding configuration", () => {
    const config = metaOAuthConfigFromEnvironment({}, true);
    expect(config.confidentialFlowApproved).toBe(false);
    expect(config.redirectUri).toBeUndefined();
    expect(config.apiVersion).toBeUndefined();
    expect(config.sessionBindingSecret).toBeUndefined();
  });
});
