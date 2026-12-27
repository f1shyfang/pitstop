import { describe, expect, it } from "vitest";
import { socialGenerationConfiguration } from "./social-generation";

const text = {
  version: "models-1",
  approvedBy: "reviewer",
  promptVersion: "social-prompts-v1",
  schemaVersion: "social-schemas-v1",
  tokenizerVersion: "utf8-bytes-v1",
  budgetVersion: "social-limits-v1",
  contextWindow: 32000,
  framingTokenReserve: 100,
  generator: {
    id: "vendor/write",
    servedId: "write-release",
    provider: "vendor",
  },
  checker: {
    id: "vendor/check",
    servedId: "check-release",
    provider: "vendor",
  },
};
const env = {
  SOCIAL_GENERATION_MODEL_MANIFEST: JSON.stringify(text),
  AI_GATEWAY_API_KEY: "private-key",
};
describe("server social model policy", () => {
  it.each([{ NODE_ENV: "production" }, { VERCEL_ENV: "production" }])(
    "requires explicit production enablement with %j",
    (deployment) => {
      for (const value of [undefined, "false", "TRUE", "yes"]) {
        expect(
          socialGenerationConfiguration({
            ...env,
            ...deployment,
            SOCIAL_GENERATION_PRODUCTION_ENABLED: value,
          }),
        ).toBeNull();
      }
      expect(
        socialGenerationConfiguration({
          ...env,
          ...deployment,
          SOCIAL_GENERATION_PRODUCTION_ENABLED: "true",
        })?.text,
      ).toEqual(text);
    },
  );

  it("defaults off without a reviewed manifest and Gateway credential", () => {
    expect(socialGenerationConfiguration({})).toBeNull();
    for (const value of [
      { SOCIAL_GENERATION_MODEL_MANIFEST: "invalid" },
      { AI_GATEWAY_API_KEY: "" },
      { AI_GATEWAY_API_KEY: " " },
    ])
      expect(socialGenerationConfiguration({ ...env, ...value })).toBeNull();
    const result = socialGenerationConfiguration(env);
    expect(result?.text).toEqual(text);
    expect(JSON.stringify(result)).not.toContain(env.AI_GATEWAY_API_KEY);
  });

  it("accepts a current OIDC token without returning the token", () => {
    function read(exp: number) {
      const claims = Buffer.from(JSON.stringify({ exp })).toString("base64url");
      const token = `eyJhbGciOiJSUzI1NiJ9.${claims}.test`;
      const config = socialGenerationConfiguration({
        SOCIAL_GENERATION_MODEL_MANIFEST: env.SOCIAL_GENERATION_MODEL_MANIFEST,
        VERCEL_OIDC_TOKEN: token,
      });
      expect(JSON.stringify(config)).not.toContain(token);
      return config;
    }
    expect(read(1)).toBeNull();
    expect(read(Math.floor(Date.now() / 1000) + 3600)?.text).toEqual(text);
  });

  it.each([
    { generator: { ...text.generator, id: "unpinned" } },
    { checker: { ...text.checker, servedId: "" } },
    { promptVersion: "other" },
    { schemaVersion: "other" },
    { tokenizerVersion: "other" },
    { budgetVersion: "other" },
    { framingTokenReserve: 1.5 },
    { contextWindow: 0 },
    { contextWindow: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid text policy %j", (patch) => {
    expect(
      socialGenerationConfiguration({
        ...env,
        SOCIAL_GENERATION_MODEL_MANIFEST: JSON.stringify({ ...text, ...patch }),
      }),
    ).toBeNull();
  });

  it("disables only retrieval on a missing or incompatible embedding configuration", () => {
    const embedding = {
      version: text.version,
      id: "openai/vector",
      servedId: "vector",
      provider: "openai",
      dimensions: 3,
    };
    const read = (override: object) =>
      socialGenerationConfiguration({
        ...env,
        DATASET_EMBEDDING_MODEL: "vector",
        SOCIAL_GENERATION_EMBEDDING: JSON.stringify({
          ...embedding,
          ...override,
        }),
      });
    expect(socialGenerationConfiguration(env)?.embedding).toBeNull();
    expect(read({})?.embedding).toEqual(embedding);
    for (const patch of [
      { dimensions: 0 },
      { dimensions: 3.5 },
      { dimensions: 10001 },
      { version: "old" },
      { id: "openai/other" },
      { servedId: "other" },
    ]) {
      expect(read(patch)).toMatchObject({ text, embedding: null });
    }
  });
});

it("honors an explicit platform allowlist and rejects ambiguous scope", () => {
  const read = (platforms: unknown) =>
    socialGenerationConfiguration({
      ...env,
      SOCIAL_GENERATION_MODEL_MANIFEST: JSON.stringify({ ...text, platforms }),
    });
  expect(read(["x"])?.text.platforms).toEqual(["x"]);
  for (const platforms of [[], ["x", "x"], ["other"], "linkedin"])
    expect(read(platforms)).toBeNull();
});
