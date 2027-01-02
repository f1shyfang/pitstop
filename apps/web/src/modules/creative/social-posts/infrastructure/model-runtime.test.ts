import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { socialModelIdentity } from "../domain/model-identity";
import { clean, context } from "../testing/fixtures";
import { createSocialTextModel } from "./ai";
import { loadSocialModelConfig } from "./model-runtime";

const policy = {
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
const brand = context({ mode: "brand_only", examples: [] });
const evidence = {
  version: policy.version,
  generate: {
    modelId: policy.generator.id,
    servedModelId: policy.generator.servedId,
    responseId: "gen",
    output: {
      schemaVersion: 1,
      variants: [1, 2, 3].map((slot) => ({
        slot,
        text: `Example ${slot}`,
        angle: "a",
        rationale: "r",
        proposedFactRefs: [],
        proposedPatternRefs: [],
      })),
    },
  },
  prepare: {
    modelId: policy.checker.id,
    servedModelId: policy.checker.servedId,
    responseId: "prep",
    output: {
      conflictsCompleted: true,
      relevanceCompleted: true,
      conflicts: [],
      relevance: [],
    },
  },
  validate: {
    modelId: policy.checker.id,
    servedModelId: policy.checker.servedId,
    responseId: "check",
    output: clean(brand),
  },
};
const transport = vi.fn<typeof fetch>();
function config() {
  const value = loadSocialModelConfig();
  if (!value) throw new Error("Expected a valid test configuration");
  return value;
}
function generated(modelId?: string) {
  return Response.json({
    response: { id: "gateway-id", modelId },
    content: [{ type: "text", text: JSON.stringify(evidence.generate.output) }],
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 20 }, outputTokens: { total: 10 } },
  });
}

describe("social Gateway composition", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", transport);
    vi.stubEnv("AI_GATEWAY_API_KEY", "private-test-key");
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", JSON.stringify(policy));
    vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", JSON.stringify(evidence));
    vi.stubEnv("SOCIAL_GENERATION_EMBEDDING", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    transport.mockReset();
  });

  it("validates local evidence for all structured stages without a request", () => {
    for (const patch of [
      { version: "other" },
      { generate: { ...evidence.generate, servedModelId: "other" } },
      { generate: { ...evidence.generate, provider: "other" } },
      { prepare: { ...evidence.prepare, output: {} } },
      { validate: { ...evidence.validate, output: { claimsCompleted: true } } },
    ]) {
      vi.stubEnv(
        "SOCIAL_GENERATION_MODEL_EVIDENCE",
        JSON.stringify({ ...evidence, ...patch }),
      );
      expect(loadSocialModelConfig()).toBeNull();
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects a model too small for validation headroom before advertising", () => {
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({ ...policy, contextWindow: 6001 }),
    );
    expect(loadSocialModelConfig()).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects a window that fits the empty checker prompt but cannot fit the brief and two facts", () => {
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({ ...policy, contextWindow: 10_000 }),
    );
    expect(loadSocialModelConfig("x")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("applies the input ceiling even when the selected model has a large window", () => {
    expect(loadSocialModelConfig("x")).not.toBeNull();
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("requires matching v2 checker evidence and the entire LinkedIn reserve", () => {
    const v2 = { ...policy, promptVersion: "social-prompts-v2" };
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", JSON.stringify(v2));
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({
        ...evidence,
        promptVersion: v2.promptVersion,
      }),
    );
    expect(loadSocialModelConfig("linkedin")?.manifest.version).toBe(
      "social-prompts-v2:models-1",
    );
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({
        ...v2,
        contextWindow: 21000,
      }),
    );
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    expect(loadSocialModelConfig("x")).not.toBeNull();
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({
        ...v2,
        framingTokenReserve: 1000,
      }),
    );
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects a v2 identity that cannot fit a persisted context or receipt", () => {
    const version = "m".repeat(200);
    const promptVersion = "social-prompts-v2";
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({ ...policy, version, promptVersion }),
    );
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({ ...evidence, version, promptVersion }),
    );
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("requires room for a complete candidate on the selected platform", () => {
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({ ...policy, contextWindow: 16000 }),
    );
    expect(loadSocialModelConfig("x")).not.toBeNull();
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("probes locally and dispatches text without any embedding adapter", async () => {
    const settings = config();
    expect(settings.embedding).toBeUndefined();
    expect(JSON.stringify(settings)).not.toContain("private-test-key");
    const model = createSocialTextModel(settings);
    expect(model.available()).toBe(true);
    expect(model.available("x", "rag")).toBe(false);
    await expect(model.embedQuery("permitted", "allowed")).rejects.toThrow(
      "MODEL_POLICY_UNAVAILABLE",
    );
    expect(transport).not.toHaveBeenCalled();
    transport.mockResolvedValueOnce(generated("write-release"));
    expect(await model.generate(brand)).toMatchObject({
      status: "response",
      observation: {
        modelId: "vendor/write",
        servedModelId: "write-release",
        responseId: "gateway-id",
      },
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(transport.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      providerOptions: {
        gateway: { has: ["structured-output"], only: ["vendor"] },
      },
      responseFormat: { type: "json" },
      maxOutputTokens: 6000,
    });
  });

  it.each([undefined, "other"])(
    "fences an unverified served identity (%s) without retry",
    async (id) => {
      transport.mockResolvedValueOnce(generated(id));
      expect(await createSocialTextModel(config()).generate(brand)).toEqual({
        status: "provider_unknown",
      });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps transport errors private and never retries", async () => {
    transport.mockRejectedValueOnce(new Error("private-test-key"));
    expect(await createSocialTextModel(config()).generate(brand)).toEqual({
      status: "provider_unknown",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([11_700, 12_300])(
    "keeps text only when the two mandatory examples with Dataset references cannot fit (%i)",
    async (contextWindow) => {
      vi.stubEnv("DATASET_EMBEDDING_MODEL", "vector");
      vi.stubEnv(
        "SOCIAL_GENERATION_EMBEDDING",
        JSON.stringify({
          version: policy.version,
          id: "openai/vector",
          provider: "openai",
          servedId: "vector",
          dimensions: 3,
        }),
      );
      vi.stubEnv(
        "SOCIAL_GENERATION_MODEL_EVIDENCE",
        JSON.stringify({
          ...evidence,
          embedding: {
            modelId: "openai/vector",
            servedModelId: "vector",
            responseId: "embed",
            output: { dimensions: 3 },
          },
        }),
      );
      expect(config().embedding).toBeDefined();
      vi.stubEnv(
        "SOCIAL_GENERATION_MODEL_MANIFEST",
        JSON.stringify({ ...policy, contextWindow }),
      );
      const settings = config();
      expect(settings.embedding).toBeUndefined();
      expect(settings.manifest).toMatchObject({
        embeddingId: "",
        embeddingServedId: "",
        dimensions: 0,
      });
      const model = createSocialTextModel(settings);
      expect(model.available("x", "brand_only")).toBe(true);
      expect(model.available("x", "rag")).toBe(false);
      await expect(model.embedQuery("query", "allowed")).rejects.toThrow(
        "MODEL_POLICY_UNAVAILABLE",
      );
      await expect(model.generate(context())).rejects.toThrow(
        "MODEL_POLICY_UNAVAILABLE",
      );
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("requires the approved embedding identity and exact dimensions", async () => {
    vi.stubEnv("DATASET_EMBEDDING_MODEL", "vector");
    vi.stubEnv(
      "SOCIAL_GENERATION_EMBEDDING",
      JSON.stringify({
        version: policy.version,
        id: "openai/vector",
        provider: "openai",
        servedId: "vector",
        dimensions: 3,
      }),
    );
    expect(config().embedding).toBeUndefined();
    const proof = {
      modelId: "openai/vector",
      servedModelId: "vector",
      responseId: "embed",
      output: { dimensions: 3 },
    };
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({
        ...evidence,
        embedding: { ...proof, output: { dimensions: 4 } },
      }),
    );
    expect(config().embedding).toBeUndefined();
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({ ...evidence, embedding: proof }),
    );
    const model = createSocialTextModel(config());
    expect(model.available("x", "rag")).toBe(true);
    expect(model.available("linkedin", "rag")).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    for (const [modelId, vector, status] of [
      ["other", [1, 0, 0], "provider_unknown"],
      ["vector", [1], "invalid_response"],
      ["vector", [1, 0, 0], "response"],
    ] as const) {
      transport.mockResolvedValueOnce(
        Response.json({
          response: { id: "embedding-id", modelId },
          embeddings: [vector],
          usage: { tokens: 2 },
        }),
      );
      const result = await model.embedQuery("query", "allowed");
      expect(result.status).toBe(status);
      if (result.status === "response")
        expect(result.observation.servedModelId).toBe("vector");
    }
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it("binds explicit X-only scope to construction and dispatch while keeping the v1 manifest stable", async () => {
    const original = config().manifest;
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({ ...policy, platforms: ["x"] }),
    );
    const restricted = config();
    expect(restricted.manifest).toEqual(original);
    expect(
      socialModelIdentity(original, "brand_only", restricted.pins).mode,
    ).toBe("brand_only");
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_MANIFEST",
      JSON.stringify({
        ...policy,
        platforms: ["x"],
        promptVersion: "social-prompts-v2",
      }),
    );
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({ ...evidence, promptVersion: "social-prompts-v2" }),
    );
    expect(loadSocialModelConfig("linkedin")).toBeNull();
    const approved = config();
    expect(
      socialModelIdentity(approved.manifest, "brand_only", approved.pins)
        .textHash,
    ).not.toBe(
      socialModelIdentity(original, "brand_only", restricted.pins).textHash,
    );
    const model = createSocialTextModel(approved);
    expect(model.available("linkedin", "brand_only")).toBe(false);
    const denied = context({
      mode: "brand_only",
      examples: [],
      brief: { ...brand.brief, platform: "linkedin" },
    });
    await expect(model.generate(denied)).rejects.toThrow(
      "MODEL_POLICY_UNAVAILABLE",
    );
    expect(model.available("x", "brand_only")).toBe(true);
    expect(transport).not.toHaveBeenCalled();
  });
  it("rejects a provider mismatch, omitted raw ID and provider warnings without retry", async () => {
    const model = createSocialTextModel(config());
    for (const override of [
      {
        providerMetadata: { gateway: { routing: { finalProvider: "other" } } },
      },
      {
        response: {
          id: "response",
          modelId: "write-release",
          provider: "other",
        },
      },
      { response: { modelId: "write-release" } },
      { warnings: [{ type: "other", message: "unsupported" }] },
    ]) {
      const payload = await generated("write-release").json();
      transport.mockResolvedValueOnce(
        Response.json({ ...payload, ...override }),
      );
      expect(await model.generate(brand)).toEqual({
        status: "provider_unknown",
      });
    }
    expect(transport).toHaveBeenCalledTimes(4);
  });
  it("preserves text identity when enabling a separately verified embedding model", async () => {
    const first = config();
    vi.stubEnv("DATASET_EMBEDDING_MODEL", "vector");
    vi.stubEnv(
      "SOCIAL_GENERATION_EMBEDDING",
      JSON.stringify({
        version: policy.version,
        id: "openai/vector",
        provider: "openai",
        servedId: "vector",
        dimensions: 3,
      }),
    );
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({
        ...evidence,
        embedding: {
          modelId: "openai/vector",
          servedModelId: "vector",
          responseId: "embedding",
          output: { dimensions: 3 },
        },
      }),
    );
    const both = config();
    expect(
      socialModelIdentity(first.manifest, "brand_only", first.pins),
    ).toEqual(socialModelIdentity(both.manifest, "brand_only", both.pins));
    expect(() =>
      socialModelIdentity(first.manifest, "rag", first.pins),
    ).toThrow("MODEL_POLICY_UNAVAILABLE");
    expect(socialModelIdentity(both.manifest, "rag", both.pins).mode).toBe(
      "rag",
    );
    const model = createSocialTextModel(both);
    for (const override of [
      {
        providerMetadata: { gateway: { routing: { finalProvider: "other" } } },
      },
      { response: { modelId: "vector" } },
      { warnings: [{ type: "other", message: "unsupported" }] },
    ]) {
      transport.mockResolvedValueOnce(
        Response.json({
          response: { id: "response", modelId: "vector" },
          embeddings: [[1, 0, 0]],
          usage: { tokens: 2 },
          ...override,
        }),
      );
      expect(await model.embedQuery("query", "allowed")).toEqual({
        status: "provider_unknown",
      });
    }
    expect(transport).toHaveBeenCalledTimes(3);
  });
});

describe("direct Mistral social generation", () => {
  const brand = context({
    mode: "brand_only",
    examples: [],
    modelManifestVersion: "mistral:models-1",
  });
  const pin = {
    provider: "mistral",
    id: "mistral/mistral-small-2603",
    servedId: "mistral-small-2603",
  };
  const manifest = {
    ...policy,
    transport: "mistral",
    generator: pin,
    checker: pin,
  };
  const identity = {
    modelId: pin.id,
    servedModelId: pin.servedId,
    provider: pin.provider,
  };
  const proof = {
    version: policy.version,
    transport: "mistral",
    generate: { ...evidence.generate, ...identity },
    prepare: { ...evidence.prepare, ...identity },
    validate: { ...evidence.validate, ...identity },
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", transport);
    vi.stubEnv("AI_GATEWAY_API_KEY", "");
    vi.stubEnv("VERCEL_OIDC_TOKEN", "");
    vi.stubEnv("MISTRAL_API_KEY", "private-mistral-key");
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", JSON.stringify(manifest));
    vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", JSON.stringify(proof));
    vi.stubEnv("SOCIAL_GENERATION_EMBEDDING", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    transport.mockReset();
  });

  function completion(output: unknown, override = {}) {
    return Response.json({
      id: "completion-1",
      model: pin.servedId,
      object: "chat.completion",
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify(output),
          },
        },
      ],
      ...override,
    });
  }

  it("requires matching reviewed transport and credentials", () => {
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", JSON.stringify(policy));
    expect(loadSocialModelConfig()).toBeNull();
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", JSON.stringify(manifest));
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({ ...proof, transport: undefined }),
    );
    expect(loadSocialModelConfig()).toBeNull();
    vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", JSON.stringify(proof));
    vi.stubEnv("AI_GATEWAY_API_KEY", "gateway-key");
    vi.stubEnv("MISTRAL_API_KEY", "");
    expect(loadSocialModelConfig()).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("pins an independent identity and sends structured generation and checking to Mistral", async () => {
    const settings = config();
    expect(JSON.stringify(settings)).not.toContain("private-mistral-key");
    expect(settings.manifest.version).toBe("mistral:models-1");
    expect(
      socialModelIdentity(settings.manifest, "brand_only", settings.pins).mode,
    ).toBe("brand_only");
    const model = createSocialTextModel(settings);
    expect(transport).not.toHaveBeenCalled();
    transport.mockResolvedValueOnce(completion(proof.generate.output));
    expect(await model.generate(brand)).toMatchObject({
      status: "response",
      observation: {
        modelId: pin.id,
        servedModelId: pin.servedId,
        responseId: "completion-1",
      },
    });
    transport.mockResolvedValueOnce(completion(proof.prepare.output));
    expect(
      await model.prepare({
        brief: brand.brief,
        briefProcessing: "allowed",
        facts: brand.facts,
        rules: brand.rules,
        examples: [],
      }),
    ).toMatchObject({ status: "response" });
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [url, init] of transport.mock.calls) {
      expect(String(url)).toBe("https://api.mistral.ai/v1/chat/completions");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer private-mistral-key",
      );
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: pin.servedId,
        response_format: { type: "json_schema" },
      });
    }
  });

  it("requests real fact IDs and empty checks without accepting invented references", async () => {
    const model = createSocialTextModel(config());
    const generated = proof.generate.output;
    transport.mockResolvedValueOnce(
      completion({
        ...generated,
        variants: generated.variants.map((v) => ({
          ...v,
          proposedFactRefs: ["brand-name-hash"],
        })),
      }),
    );
    expect((await model.generate(brand)).status).toBe("invalid_response");
    transport.mockResolvedValueOnce(
      completion({
        ...clean(brand),
        rules: [{ ruleId: "invented", verdict: "pass", reason: "unsolicited" }],
      }),
    );
    expect(
      (await model.validate(brand, "Write clearly.", "allowed")).status,
    ).toBe("invalid_response");
    const instructions = transport.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)).messages[0].content,
    );
    expect(instructions[0]).toContain("confirmedFacts[].ref.id");
    expect(instructions[1]).toContain("rules=[]");
    expect(instructions[1]).toContain("originality=[]");
  });

  it("derives code point spans only from a unique verbatim Mistral quote", async () => {
    const model = createSocialTextModel(config());
    const reply = {
      ...clean(brand),
      claims: [
        {
          quote: "Fastlane",
          subject: brand.brief.subject,
          factIds: ["brand-name"],
          verdict: "supported",
          reason: "Confirmed brand name",
        },
      ],
    };
    transport.mockResolvedValueOnce(completion(reply));
    expect(await model.validate(brand, "🌱 Fastlane", "allowed")).toMatchObject(
      {
        status: "response",
        value: { claims: [{ start: 2, end: 10, quote: "Fastlane" }] },
      },
    );
    for (const text of ["A different brand.", "Fastlane and Fastlane"]) {
      transport.mockResolvedValueOnce(completion(reply));
      expect((await model.validate(brand, text, "allowed")).status).toBe(
        "invalid_response",
      );
    }
  });

  it.each([{ id: undefined }, { model: "other" }])(
    "rejects unverified receipts without retry or gateway fallback %j",
    async (override) => {
      transport.mockResolvedValueOnce(
        completion(proof.generate.output, override),
      );
      expect(await createSocialTextModel(config()).generate(brand)).toEqual({
        status: "provider_unknown",
      });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it("requires native dimensions and a provider receipt for retrieval", async () => {
    const embedding = {
      version: policy.version,
      provider: "mistral",
      id: "mistral/mistral-embed",
      servedId: "mistral-embed",
      dimensions: 1024,
    };
    vi.stubEnv("DATASET_AI_PROVIDER", "mistral");
    vi.stubEnv(
      "SOCIAL_GENERATION_MODEL_EVIDENCE",
      JSON.stringify({
        ...proof,
        embedding: {
          modelId: embedding.id,
          servedModelId: embedding.servedId,
          responseId: "embed",
          output: { dimensions: 1024 },
        },
      }),
    );
    vi.stubEnv("DATASET_EMBEDDING_MODEL", embedding.servedId);
    vi.stubEnv(
      "SOCIAL_GENERATION_EMBEDDING",
      JSON.stringify({ ...embedding, dimensions: 1536 }),
    );
    expect(config().embedding).toBeUndefined();
    vi.stubEnv("SOCIAL_GENERATION_EMBEDDING", JSON.stringify(embedding));
    vi.stubEnv("DATASET_EMBEDDING_MODEL", "text-embedding-3-small");
    vi.stubEnv("OPENAI_API_KEY", "existing-index-key");
    expect(config().embedding).toBeUndefined();
    vi.stubEnv("DATASET_EMBEDDING_MODEL", embedding.servedId);
    const model = createSocialTextModel(config());
    const response = {
      model: embedding.servedId,
      data: [{ embedding: Array(1024).fill(0.1) }],
      usage: { prompt_tokens: 2 },
    };
    transport.mockResolvedValueOnce(Response.json(response));
    expect(await model.embedQuery("query", "allowed")).toEqual({
      status: "provider_unknown",
    });
    transport.mockResolvedValueOnce(
      Response.json(response, {
        headers: { "x-request-id": "native-embedding" },
      }),
    );
    expect(await model.embedQuery("query", "allowed")).toMatchObject({
      status: "response",
      observation: { responseId: "native-embedding" },
    });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1][0]).toBe(
      "https://api.mistral.ai/v1/embeddings",
    );
  });
});
