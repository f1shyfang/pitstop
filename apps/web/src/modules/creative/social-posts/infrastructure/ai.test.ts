import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { confirmedContext } from "../domain/context";
import { clean, context, contextInput, ref } from "../testing/fixtures";
import {
  createSocialTextModel,
  type ModelManifest,
  validationHeadroom,
} from "./ai";

const manifest: ModelManifest = {
  version: "models-1",
  inputBudgetVersion: "utf8-bytes-v1",
  generationId: "fixture/generator",
  checkerId: "fixture/checker",
  embeddingId: "fixture/embedding",
  dimensions: 3,
  contextWindow: 32000,
  framingTokenReserve: 32,
};
function model(output: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(output) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 20, text: 20, reasoning: undefined },
      },
      warnings: [],
      response: {
        id: "provider-response-1",
        timestamp: new Date("2026-10-29T10:00:00Z"),
        modelId: "fixture/generator",
      },
    }),
  });
}
const validSet = {
  schemaVersion: 1 as const,
  variants: [1, 2, 3].map((slot) => ({
    slot,
    text: [
      "Use a specific idea.",
      "Ask a focused question.",
      "Explain a useful lesson.",
    ][slot - 1],
    angle: `angle ${slot}`,
    rationale: "Clear structure.",
    proposedFactRefs: [],
    proposedPatternRefs: [],
  })),
};
function adapter(
  generator = model(validSet),
  checker = model(clean(context())),
  enabled = true,
) {
  const embedding = new MockEmbeddingModelV4({
    doEmbed: async () => ({ embeddings: [[1, 0, 0]], warnings: [] }),
  });
  return {
    generator,
    checker,
    embedding,
    ai: createSocialTextModel({
      enabled,
      manifest,
      generator,
      checker,
      embedding,
    }),
  };
}
describe("social-post Vercel AI SDK adapter", () => {
  it("executes real SDK structured output/embedding flow through mocked provider transport", async () => {
    const { ai, generator } = adapter();
    const generated = await ai.generate(context());
    expect(generated.status).toBe("response");
    if (generated.status === "response") {
      expect(generated.value.variants).toHaveLength(3);
      expect(generated.observation.responseId).toBe("provider-response-1");
      expect(generated.observation.inputTokens).toBe(10);
    }
    expect(generator.doGenerateCalls).toHaveLength(1);
    expect(JSON.stringify(generator.doGenerateCalls[0].prompt)).toContain(
      "never use its post, revision or analysis IDs as proposedPatternRefs",
    );
    expect((await ai.embedQuery("clear writing", "allowed")).status).toBe(
      "response",
    );
    expect(
      (await ai.validate(context(), "Write clearly.", "allowed")).status,
    ).toBe("response");
  });
  it("requires every structure property in the provider's strict checker schema", async () => {
    const { ai, checker } = adapter();
    expect(
      (await ai.validate(context(), "Write clearly.", "allowed")).status,
    ).toBe("response");
    expect(JSON.stringify(checker.doGenerateCalls[0].prompt)).toContain(
      "Use an empty notes array when structure passes",
    );
    expect(checker.doGenerateCalls[0].responseFormat).toMatchObject({
      type: "json",
      schema: {
        properties: {
          structure: {
            required: expect.arrayContaining(["score", "notes", "sections"]),
          },
        },
      },
    });
  });
  it("rejects unconfigured models and recovery generation before any provider call", async () => {
    const disabled = adapter(undefined, undefined, false);
    await expect(disabled.ai.generate(context())).rejects.toMatchObject({
      code: "MODEL_POLICY_UNAVAILABLE",
    });
    expect(disabled.generator.doGenerateCalls).toHaveLength(0);
    const a = adapter();
    const recovery = context({
      use: "revision_recovery",
      generationAdmissionUntil: null,
      target: {
        variantId: "v",
        revisionId: "r",
        textHash: "text-hash",
        selectionVersion: 1,
      },
    });
    await expect(a.ai.generate(recovery)).rejects.toMatchObject({
      code: "CONTEXT_USE_MISMATCH",
    });
    expect(a.generator.doGenerateCalls).toHaveLength(0);
  });
  it("never silently repairs malformed or incomplete model output", async () => {
    const a = adapter(
      model({ schemaVersion: 1, variants: validSet.variants.slice(0, 2) }),
    );
    expect((await a.ai.generate(context())).status).toBe("invalid_response");
    expect(a.generator.doGenerateCalls).toHaveLength(1);
    const broken = adapter(model({ not: "the schema" }));
    expect((await broken.ai.generate(context())).status).toBe(
      "invalid_response",
    );
    expect(broken.generator.doGenerateCalls).toHaveLength(1);
  });
  it("does not retry unknown provider submissions or expose provider error text", async () => {
    const generator = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("private prompt or credential in provider error");
      },
    });
    const a = adapter(generator);
    expect(await a.ai.generate(context())).toEqual({
      status: "provider_unknown",
    });
    expect(generator.doGenerateCalls).toHaveLength(1);
  });
  it("keeps private local rule values out of checker and generator requests", async () => {
    const a = adapter();
    const c = context({
      rules: [
        {
          ref: ref("local-rule"),
          mandatory: true,
          literal: "ULTRA_PRIVATE_SECRET",
          externalText: null,
          enforcement: "forbid_literal",
        },
      ],
    });
    await a.ai.generate(c);
    await a.ai.validate(c, "A useful lesson.", "allowed");
    expect(JSON.stringify(a.generator.doGenerateCalls)).not.toContain(
      "ULTRA_PRIVATE_SECRET",
    );
    expect(JSON.stringify(a.checker.doGenerateCalls)).not.toContain(
      "ULTRA_PRIVATE_SECRET",
    );
  });
  it("blocks over-limit, denied-processing and oversized context locally before paid work", async () => {
    const a = adapter();
    await expect(
      a.ai.validate(context(), "x".repeat(281), "allowed"),
    ).rejects.toMatchObject({ code: "LOCAL_VALIDATION_BLOCKED" });
    expect(a.checker.doGenerateCalls).toHaveLength(0);
    await expect(
      a.ai.validate(context(), "Text", "denied" as "allowed"),
    ).rejects.toMatchObject({ code: "PROCESSING_NOT_PERMITTED" });
    const large = contextInput();
    large.facts[1].statement = "😀".repeat(4000);
    await expect(a.ai.generate(confirmedContext(large))).rejects.toMatchObject({
      code: "CONTEXT_TOO_LARGE",
    });
    expect(a.generator.doGenerateCalls).toHaveLength(0);
  });
  it("reserves validation headroom for a complete LinkedIn candidate or fails before generation", () => {
    const input = contextInput();
    input.brief.platform = "linkedin";
    input.examples = input.examples.map((e) => ({
      ...e,
      platform: "linkedin",
    }));
    const c = confirmedContext(input);
    expect(() =>
      validationHeadroom(c, { ...manifest, contextWindow: 6000 }),
    ).toThrow("CONTEXT_TOO_LARGE");
  });
  it("requires every checker section and source comparison", async () => {
    const c = context();
    const a = adapter(undefined, model({ ...clean(c), originality: [] }));
    expect((await a.ai.validate(c, "A fresh idea.", "allowed")).status).toBe(
      "invalid_response",
    );
    const b = adapter(undefined, model({ claimsCompleted: true, claims: [] }));
    expect((await b.ai.validate(c, "A fresh idea.", "allowed")).status).toBe(
      "invalid_response",
    );
  });
  it("pins context model versions and rejects unknown budget policy before dispatch", async () => {
    const a = adapter();
    await expect(
      a.ai.generate(context({ modelManifestVersion: "models-old" })),
    ).rejects.toMatchObject({ code: "MODEL_MANIFEST_STALE" });
    const unknownBudget = createSocialTextModel({
      enabled: true,
      manifest: { ...manifest, inputBudgetVersion: "unavailable-tokenizer" },
      generator: a.generator,
      checker: a.checker,
      embedding: a.embedding,
    });
    await expect(unknownBudget.generate(context())).rejects.toMatchObject({
      code: "MODEL_POLICY_UNAVAILABLE",
    });
    expect(a.generator.doGenerateCalls).toHaveLength(0);
  });
  it("prepares context without accepting an irrelevant example or retrying a valid conflict", async () => {
    const c = context(),
      output = {
        conflictsCompleted: true,
        conflicts: [
          {
            factIds: ["summary"],
            verdict: "conflict",
            reason: "The brief contradicts this assertion.",
          },
        ],
        relevanceCompleted: true,
        relevance: c.examples.map((e) => ({
          exampleId: e.ref.id,
          topic: "unrelated",
          audience: "unrelated",
          objective: "unrelated",
        })),
      };
    const a = adapter(undefined, model(output));
    const result = await a.ai.prepare({
      brief: c.brief,
      briefProcessing: "allowed",
      facts: c.facts,
      rules: c.rules,
      examples: c.examples.map(({ relevant: _relevant, ...e }) => e),
    });
    expect(result.status).toBe("response");
    expect(a.checker.doGenerateCalls).toHaveLength(1);
    expect(a.embedding.doEmbedCalls).toHaveLength(0);
  });
});
