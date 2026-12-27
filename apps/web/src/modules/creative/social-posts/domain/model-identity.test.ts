import { describe, expect, it } from "vitest";
import type { ModelManifest } from "../infrastructure/ai";
import { canonical, hash } from "./context";
import { socialModelIdentitySchema } from "./contracts";
import { type SocialModelPins, socialModelIdentity } from "./model-identity";

const manifest: ModelManifest = {
  version: "models-1",
  promptVersion: "social-prompts-v2",
  schemaVersion: "social-schemas-v1",
  budgetVersion: "social-limits-v1",
  inputBudgetVersion: "utf8-bytes-v1",
  generationId: "vendor/generator",
  generationServedId: "write-release",
  checkerId: "vendor/checker",
  checkerServedId: "check-release",
  contextWindow: 32000,
  framingTokenReserve: 100,
  embeddingId: "openai/vector",
  embeddingServedId: "vector",
  dimensions: 3,
};
const pins: SocialModelPins = {
  generationProvider: "vendor",
  checkerProvider: "vendor",
  embeddingProvider: "openai",
  embeddingVersion: "embedding-1",
};

describe("social request model identity v2", () => {
  it("separates retrieval from text and never mutates the v1 projection", () => {
    const original = hash(manifest);
    const text = socialModelIdentity(manifest, "brand_only", pins);
    const rag = socialModelIdentity(manifest, "rag", pins);
    expect(text).toEqual({
      version: 2,
      mode: "brand_only",
      textHash: rag.textHash,
    });
    expect(socialModelIdentitySchema.parse(rag)).toMatchObject({
      mode: "rag",
      retrievalHash: expect.any(String),
    });
    expect(canonical(text)).not.toContain("vendor");
    const disabled = {
      ...manifest,
      embeddingId: "",
      embeddingServedId: "",
      dimensions: 0,
    };
    expect(socialModelIdentity(disabled, "brand_only", pins)).toEqual(text);
    expect(() => socialModelIdentity(disabled, "rag", pins)).toThrow(
      "MODEL_POLICY_UNAVAILABLE",
    );
    expect(hash(manifest)).toBe(original);
    expect(hash(disabled)).not.toBe(original);
  });

  it.each([
    { generationId: "vendor/other" },
    { checkerId: "vendor/other" },
    { generationServedId: "other" },
    { checkerServedId: "other" },
    { version: "v2" },
    { framingTokenReserve: 101 },
    { contextWindow: 64000 },
    { promptVersion: "social-prompts-v1" },
    { schemaVersion: "social-schemas-v2" },
    { budgetVersion: "social-limits-v2" },
    { inputBudgetVersion: "other" },
  ])("binds both modes to changed text pins %o", (patch) => {
    for (const mode of ["brand_only", "rag"] as const) {
      const before = socialModelIdentity(manifest, mode, pins);
      expect(
        socialModelIdentity({ ...manifest, ...patch }, mode, pins).textHash,
      ).not.toBe(before.textHash);
    }
  });
  it("binds provider routing and ignores unrelated settings", () => {
    const before = socialModelIdentity(manifest, "rag", pins);
    for (const patch of [
      { generationProvider: "other" },
      { checkerProvider: "other" },
    ])
      expect(
        socialModelIdentity(manifest, "rag", { ...pins, ...patch }).textHash,
      ).not.toBe(before.textHash);
    const extra = { ...pins, token: "test-private" };
    expect(socialModelIdentity(manifest, "rag", extra)).toEqual(before);
    expect(() =>
      socialModelIdentity(manifest, "brand_only", undefined),
    ).toThrow("MODEL_POLICY_UNAVAILABLE");
    expect(() =>
      socialModelIdentity(
        { ...manifest, checkerServedId: "" },
        "brand_only",
        pins,
      ),
    ).toThrow("MODEL_POLICY_UNAVAILABLE");
  });
  it("binds retrieval precisely to its approved provider, model, release and width", () => {
    const before = socialModelIdentity(manifest, "rag", pins);
    for (const [m, p] of [
      [{ ...manifest, dimensions: 4 }, pins],
      [{ ...manifest, embeddingId: "openai/other" }, pins],
      [{ ...manifest, embeddingServedId: "other" }, pins],
      [manifest, { ...pins, embeddingProvider: "other" }],
      [manifest, { ...pins, embeddingVersion: "other" }],
    ] as const) {
      const current = socialModelIdentity(m, "rag", p);
      expect(current.textHash).toBe(before.textHash);
      expect(current).not.toEqual(before);
    }
  });
});
