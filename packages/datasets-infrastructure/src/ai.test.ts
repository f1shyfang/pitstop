import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { createIntelligence } from "./ai";

const pattern = {
  hook: "question",
  topic: "work",
  niche: null,
  audience: null,
  tone: null,
  narrative: null,
  emotion: null,
  cta: null,
  format: "text",
  persuasion: null,
  explanation: "A question introduces a work-related theme.",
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
    }),
  });
}
describe("Vercel AI SDK adapter", () => {
  const options = {
    visionId: "fixture/vision",
    classificationId: "fixture/text",
    embeddingId: "fixture/embedding",
    enabled: true,
  };
  const embedding = new MockEmbeddingModelV4({
    doEmbed: async () => ({ embeddings: [[0.1, 0.2, 0.3]], warnings: [] }),
  });
  it("uses schema-validated SDK structured outputs and real SDK embedding flow without network calls", async () => {
    const ai = createIntelligence({
      ...options,
      vision: model({ posts: [] }),
      classification: model(pattern),
      embedding,
    });
    expect(
      (
        await ai.extract([
          {
            id: "f0",
            key: "private/frame",
            timestampMs: 0,
            bytes: new Uint8Array([1]),
          },
        ])
      ).value,
    ).toEqual([]);
    const observed = {
      body: "What makes work meaningful?",
      platform: "linkedin",
      postType: "text",
    };
    expect((await ai.classify(observed as never)).value).toEqual(pattern);
    expect((await ai.embed("work inspiration")).vector).toEqual([
      0.1, 0.2, 0.3,
    ]);
  });
  it("embeds a bounded batch with one SDK provider attempt and rejects hidden splitting", async () => {
    const doEmbed = vi.fn(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0.1, 0.2, 0.3]),
      warnings: [],
    }));
    const ai = createIntelligence({
      ...options,
      vision: model({ posts: [] }),
      classification: model(pattern),
      embedding: new MockEmbeddingModelV4({
        maxEmbeddingsPerCall: 64,
        doEmbed,
      }),
    });
    expect(await ai.embedMany?.(["first", "second", "third"])).toMatchObject({
      vectors: [
        [0.1, 0.2, 0.3],
        [0.1, 0.2, 0.3],
        [0.1, 0.2, 0.3],
      ],
    });
    expect(doEmbed).toHaveBeenCalledTimes(1);
    await expect(
      ai.embedMany?.(Array.from({ length: 65 }, () => "post")),
    ).rejects.toMatchObject({ code: "INVALID_BATCH" });
    expect(doEmbed).toHaveBeenCalledTimes(1);
  });
  it("refuses unconfigured live AI and does not fabricate a fallback response", async () => {
    const ai = createIntelligence({
      ...options,
      vision: model({ posts: [] }),
      classification: model(pattern),
      embedding,
      enabled: false,
    });
    await expect(ai.embed("text")).rejects.toMatchObject({
      code: "AI_NOT_CONFIGURED",
    });
  });
  it("routes a natural question or follow-up with one schema-validated low-cost call", async () => {
    const plan = {
      intent: "library",
      response: "",
      query: "Chris Yoo strawberry cloud",
      purpose: "draft",
      reusePrevious: true,
    };
    const ai = createIntelligence({
      ...options,
      vision: model({ posts: [] }),
      classification: model(pattern),
      embedding,
      answer: model(plan),
      answerId: "fixture/answer",
    });
    expect(await ai.planChat?.("Turn that into a post")).toEqual(plan);
  });
  it("runs a one-step grounded agent with structured source citations", async () => {
    const ai = createIntelligence({
      ...options,
      vision: model({ posts: [] }),
      classification: model(pattern),
      embedding,
      answer: model({
        status: "answered",
        statements: [{ text: "A concrete opening.", sourceIds: ["S1"] }],
      }),
      answerId: "fixture/answer",
    });
    const answer = await ai.answer?.("How should I open?", [
      {
        sourceId: "S1",
        postId: "post",
        revisionId: "revision",
        platform: "x",
        author: "Writer",
        body: "Start with concrete detail.",
        truncated: false,
      },
    ]);
    expect(answer).toMatchObject({
      value: { status: "answered", statements: [{ sourceIds: ["S1"] }] },
      model: "fixture/answer",
      promptVersion: "relay-grounded-v2",
      usage: { inputTokens: 10, outputTokens: 20 },
    });
  });
});
