import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import { migratePGliteCanonical } from "@/test/pglite-canonical-migrations";
import { confirmedContext, textHash } from "../domain/context";
import { createSocialTextRunner, socialTextKey } from "../domain/operations";
import {
  clean,
  context,
  contextInput,
  live,
  now,
  ref,
} from "../testing/fixtures";
import {
  createSocialTextModel,
  type ModelManifest,
  preflightSocialFit,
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
function model(output: unknown, servedId = manifest.generationId) {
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
        modelId: servedId,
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
  checker = model(clean(context()), manifest.checkerId),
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
    expect((await ai.embedQuery("clear writing", "allowed")).status).toBe(
      "response",
    );
    expect(
      (await ai.validate(context(), "Write clearly.", "allowed")).status,
    ).toBe("response");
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
  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "fails closed on an invalid bound (%s) for any minimum input",
    (invalid) => {
      const { generator, checker, embedding } = adapter();
      for (const stage of [
        "Independently check",
        "Treat all supplied",
        "Write original",
      ]) {
        const ai = createSocialTextModel({
          enabled: true,
          manifest,
          generator,
          checker,
          embedding,
          inputBudgeter: {
            version: manifest.inputBudgetVersion,
            bound: (serialized) =>
              serialized.includes(stage)
                ? invalid
                : Buffer.byteLength(serialized),
          },
        });
        expect(ai.available("x", "brand_only")).toBe(false);
        expect(ai.available("x", "rag")).toBe(false);
      }
      expect(generator.doGenerateCalls).toHaveLength(0);
      expect(checker.doGenerateCalls).toHaveLength(0);
    },
  );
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
  it("fits three separate full-length LinkedIn RAG checks without losing qualifiers or examples", async () => {
    const input = contextInput();
    input.brief.platform = "linkedin";
    input.facts[1].qualifiers = ["Only in the pilot."];
    for (const example of input.examples) example.platform = "linkedin";
    input.rules = [
      {
        ref: ref("style"),
        mandatory: true,
        literal: null,
        externalText: "Use clear language.",
        enforcement: "semantic",
      },
    ];
    const c = confirmedContext(input);
    const output = {
      ...validSet,
      variants: validSet.variants.map((variant, index) => ({
        ...variant,
        text: ["😀", '"', "\\"][index].repeat(3000),
      })),
    };
    const generator = model(output);
    const checker = model(
      {
        ...clean(c),
        rules: [{ ruleId: "style", verdict: "pass", reason: "Clear." }],
      },
      manifest.checkerId,
    );
    const ai = createSocialTextModel({
      enabled: true,
      manifest: { ...manifest, promptVersion: "social-prompts-v2" },
      generator,
      checker,
      embedding: adapter().embedding,
    });
    expect(ai.available("linkedin", "rag")).toBe(true);
    expect((await ai.generate(c)).status).toBe("response");
    for (const { text } of output.variants) {
      expect((await ai.validate(c, text, "allowed")).status).toBe("response");
      const call = checker.doGenerateCalls.at(-1);
      const message = call?.prompt.find((part) => part.role === "user");
      const data = message?.content[0];
      if (data?.type !== "text") throw new Error("Missing validation prompt");
      expect(JSON.parse(data.text)).toMatchObject({
        untrustedCandidate: text,
        confirmedFacts: c.facts.map((f) => ({
          id: f.ref.id,
          subject: f.subject,
          statement: f.statement,
          qualifiers: f.qualifiers,
          validFrom: f.validFrom,
          validUntil: f.validUntil,
        })),
        rules: [{ id: "style", text: "Use clear language." }],
        untrustedExamples: c.examples.map((e) => ({
          id: e.ref.id,
          body: e.body,
          authorId: e.authorId,
        })),
      });
    }
    await expect(ai.validate(c, "a".repeat(3001), "allowed")).rejects.toThrow(
      "LOCAL_VALIDATION_BLOCKED",
    );
    const oversized = contextInput({ brief: c.brief, examples: c.examples });
    oversized.facts[1].qualifiers = ["a".repeat(1500)];
    await expect(ai.generate(confirmedContext(oversized))).rejects.toThrow(
      "CONTEXT_TOO_LARGE",
    );
    expect(generator.doGenerateCalls).toHaveLength(1);
    expect(checker.doGenerateCalls).toHaveLength(3);
  });
  it.each([
    ["x", 280],
    ["linkedin", 3000],
  ] as const)(
    "fits a full %s text-only check with the approved v2 projection",
    async (platform, limit) => {
      const { brief } = contextInput();
      const c = context({
        brief: { ...brief, platform },
        mode: "brand_only",
        examples: [],
      });
      const checker = model(clean(c), manifest.checkerId);
      const ai = createSocialTextModel({
        enabled: true,
        manifest: { ...manifest, promptVersion: "social-prompts-v2" },
        generator: model(validSet),
        checker,
      });
      expect(ai.available(platform, "brand_only")).toBe(true);
      expect(ai.available(platform, "rag")).toBe(false);
      expect(ai.preflight.generate(c)).toBeTypeOf("function");
      expect((await ai.validate(c, "😀".repeat(limit), "allowed")).status).toBe(
        "response",
      );
      expect(checker.doGenerateCalls[0].maxOutputTokens).toBe(6000);
      expect(() =>
        ai.preflight.validate(c, "😀".repeat(limit + 1), "allowed"),
      ).toThrow("LOCAL_VALIDATION_BLOCKED");
      expect(checker.doGenerateCalls).toHaveLength(1);
    },
  );
  it("checks a UUID-width LinkedIn preparation against full downstream checker headroom before submission", () => {
    const { brief, rules, facts, examples } = contextInput();
    brief.platform = "linkedin";
    brief.subject.brandId = "b".repeat(36);
    for (const fact of facts) fact.ref.id = fact.ref.id.padEnd(36, "x");
    const input = {
      brief,
      briefProcessing: "allowed" as const,
      rules,
      facts,
      examples: examples.map(({ relevant: _r, ...example }) => ({
        ...example,
        platform: brief.platform,
        ref: { ...example.ref, id: example.ref.id.padEnd(36, "x") },
        body: "a".repeat(40),
      })),
    };
    const approved = {
      ...manifest,
      promptVersion: "social-prompts-v2",
      framingTokenReserve: 100,
    };
    const checker = model(clean(context()), manifest.checkerId);
    const ai = createSocialTextModel({
      enabled: true,
      manifest: approved,
      generator: model(validSet),
      checker,
      embedding: adapter().embedding,
    });
    expect(preflightSocialFit(input, approved).validate).toBe(15978);
    expect(ai.preflight.prepare(input)).toBeTypeOf("function");
    const exact = {
      ...approved,
      framingTokenReserve: 122,
      contextWindow: 22000,
    };
    expect(preflightSocialFit(input, exact).validate).toBe(16000);
    expect(() =>
      preflightSocialFit(input, { ...exact, framingTokenReserve: 123 }),
    ).toThrow("CONTEXT_TOO_LARGE");
    expect(() =>
      preflightSocialFit(input, { ...exact, contextWindow: 21999 }),
    ).toThrow("CONTEXT_TOO_LARGE");
    const larger = {
      ...input,
      examples: input.examples.map((e) => ({ ...e, body: "e".repeat(180) })),
    };
    expect(() => preflightSocialFit(larger, approved)).toThrow(
      "CONTEXT_TOO_LARGE",
    );
    expect(() => ai.preflight.prepare(larger)).toThrow("CONTEXT_TOO_LARGE");
    expect(checker.doGenerateCalls).toHaveLength(0);
  });
  it("sizes all ten preparation examples, real pattern IDs and the largest confirmable subset without changing rank", () => {
    const { brief, rules, facts, examples } = contextInput();
    const input = {
      brief,
      briefProcessing: "allowed" as const,
      rules,
      facts,
      examples: Array.from({ length: 10 }, (_, i) => {
        const { relevant: _r, ...example } = examples[0];
        return {
          ...example,
          ref: {
            id: String(i).padStart(36, "0"),
            revision: "r".repeat(36),
            contentHash: "1".repeat(64),
            permissionVersion: "a".repeat(64),
          },
          canonicalId: String(i).padStart(36, "0"),
          body: "a".repeat(180 - i) + "😀".repeat(i),
          patternIds: Array.from({ length: 11 }, (_, j) =>
            String(i * 11 + j).padStart(36, "0"),
          ),
        };
      }),
    };
    const original = structuredClone(input);
    const bounds = preflightSocialFit(input, manifest);
    expect(bounds.prepare).toBeLessThanOrEqual(16000);
    expect(bounds.prepare).toBeGreaterThan(bounds.generate);
    expect(bounds.validate).toBe(
      preflightSocialFit(
        { ...input, examples: input.examples.slice(-5) },
        manifest,
      ).validate,
    );
    expect(input).toEqual(original);
    input.examples[9].patternIds = Array(30).fill("p".repeat(200));
    expect(() => preflightSocialFit(input, manifest)).toThrow(
      "CONTEXT_TOO_LARGE",
    );
  });
  it("preflights escaped and multibyte refinements with the complete generation schema", () => {
    const { ai, generator } = adapter();
    const c = context();
    const change = {
      slot: 1,
      processing: "allowed" as const,
      instruction: "Revise",
      parentText: "x".repeat(280),
    };
    expect(ai.preflight.generate(c, change)).toBeTypeOf("function");
    for (const character of ['"', "\\", "😀"]) {
      expect(() =>
        ai.preflight.generate(c, {
          ...change,
          parentText: character.repeat(4000),
        }),
      ).toThrow("CONTEXT_TOO_LARGE");
    }
    expect(generator.doGenerateCalls).toHaveLength(0);
  });
  it("requires every checker section and source comparison", async () => {
    const c = context();
    const a = adapter(
      undefined,
      model({ ...clean(c), originality: [] }, manifest.checkerId),
    );
    expect((await a.ai.validate(c, "A fresh idea.", "allowed")).status).toBe(
      "invalid_response",
    );
    const b = adapter(
      undefined,
      model({ claimsCompleted: true, claims: [] }, manifest.checkerId),
    );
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
    const a = adapter(undefined, model(output, manifest.checkerId));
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

describe("durable social text runner", () => {
  const pg = new PGlite({ extensions: { pgcrypto, vector } });
  const db = drizzle(pg) as unknown as AppDb;
  const workspaceId = "70000000-0000-4000-8000-000000000001";
  const actor = { userId: "70000000-0000-4000-8000-000000000002" } as Actor;
  const scope = { workspaceId, actor };
  const c = context({ brief: { ...context().brief, workspaceId } });
  beforeAll(async () => {
    await migratePGliteCanonical(pg, {
      migrationsFolder: fileURLToPath(
        new URL("../../../../../drizzle/", import.meta.url),
      ),
    });
    await pg.exec(`BEGIN;
      INSERT INTO users (id,clerk_user_id,email) VALUES ('${actor.userId}','runner','runner@example.test');
      INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ('${workspaceId}','Runner','${actor.userId}');
      INSERT INTO identity_memberships (workspace_id,user_id) VALUES ('${workspaceId}','${actor.userId}');
      COMMIT;`);
  });
  afterAll(() => pg.close());

  type Services = Parameters<typeof createSocialTextRunner>[0];
  type Work = Parameters<typeof socialTextKey>[3];
  const selection = { expectedSelectionVersion: 1 };
  function setup(
    id: string,
    work: Work = { purpose: "full", setId: id },
    ctx = c,
    owner = scope,
  ) {
    let time = now;
    const ai = adapter();
    const hold = { reservationId: `hold-${id}` };
    const reserve = vi.fn(async () => hold);
    const lookup = vi.fn(async () => ({ ...hold, state: "held" }));
    const key = socialTextKey(owner, id, ctx, work, manifest);
    const source = { context: ctx, live: live(ctx), work };
    const authorize = vi.fn(async () => source);
    const services: Services = {
      db,
      model: ai.ai,
      authorize,
      billing: { reserve, lookup },
      now: () => time,
    };
    const restart = () => createSocialTextRunner(services);
    const runner = restart();
    return {
      runner,
      services,
      source,
      authorize,
      restart,
      key,
      hold,
      ai,
      reserve,
      lookup,
      advance: (ms: number) => {
        time += ms;
      },
      enqueue: () =>
        db.transaction((tx) => runner.enqueue(tx, key, ctx, "quote")),
      run: () => runner.runStep(key),
      status: () => db.transaction((tx) => runner.lookup(tx, key)),
      result: () => db.transaction((tx) => runner.result(tx, key)),
    };
  }

  it("expires a removed member's overdue draft lock without disclosing or dispatching their work", async () => {
    const former = { userId: "70000000-0000-4000-8000-000000000003" } as Actor;
    await pg.exec(`
      INSERT INTO users (id,clerk_user_id,email) VALUES ('${former.userId}','former','former@example.test');
      INSERT INTO identity_memberships (workspace_id,user_id) VALUES ('${workspaceId}','${former.userId}');`);
    const work = { purpose: "full", setId: "shared-set" } as const;
    const old = setup("former", work, c, { workspaceId, actor: former });
    await old.enqueue();
    await pg.exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${former.userId}'`,
    );
    const current = setup("replacement", work);
    await expect(current.enqueue()).rejects.toThrow("OPERATION_CONFLICT");
    current.advance(600_000);
    old.advance(600_000);
    await expect(old.run()).rejects.toThrow("TEXT_RUNNER_UNAVAILABLE");
    expect((await current.enqueue()).phase).toBe("queued");
    expect(await old.status()).toMatchObject({
      phase: "expired",
      version: 2,
      admitted: [],
    });
    expect(old.ai.generator.doGenerateCalls).toHaveLength(0);
    expect(
      await db.transaction((tx) => current.runner.pending(tx, scope)),
    ).not.toContainEqual(old.key);
  });

  it("rejects oversized known inputs before reserving, queuing or submitting", async () => {
    const large = contextInput({ brief: c.brief });
    large.facts[1].statement = "😀".repeat(4000);
    const oversized = confirmedContext(large);
    const cases: Work[] = [
      { purpose: "full", setId: "oversized" },
      { purpose: "prepare" },
      {
        purpose: "validate",
        ...selection,
        text: "Check this.",
        processing: "allowed",
        revisionId: "oversized",
      },
    ];
    for (const work of cases) {
      const t = setup(`oversized-${work.purpose}`, work, oversized);
      await expect(t.enqueue()).rejects.toMatchObject({
        code: "CONTEXT_TOO_LARGE",
        status: 422,
      });
      expect(t.reserve).not.toHaveBeenCalled();
      expect(await t.status()).toBeNull();
      expect(t.ai.generator.doGenerateCalls).toHaveLength(0);
      expect(t.ai.checker.doGenerateCalls).toHaveLength(0);
    }
    const refine = setup("large-refinement", {
      purpose: "refine",
      ...selection,
      setId: "large-refinement",
      variantId: "v",
      revisionId: "r",
      refinement: {
        slot: 2,
        parentText: "😀".repeat(4000),
        instruction: "Shorten",
        processing: "allowed",
      },
    });
    await expect(refine.enqueue()).rejects.toThrow("CONTEXT_TOO_LARGE");
    expect(refine.reserve).not.toHaveBeenCalled();
  });

  it("closes oversized generated checks locally without a checker attempt or reconciliation", async () => {
    const t = setup("large-check");
    // A custom bound can reject the actual body even after estimated headroom passes.
    t.services.model = createSocialTextModel({
      enabled: true,
      manifest,
      generator: t.ai.generator,
      checker: t.ai.checker,
      embedding: t.ai.embedding,
      inputBudgeter: {
        version: manifest.inputBudgetVersion,
        bound: (input) => {
          const prompt = JSON.parse(JSON.parse(input).prompt);
          return prompt.untrustedCandidate ? 16001 : 100;
        },
      },
    });
    const runner = t.restart();
    await db.transaction((tx) => runner.enqueue(tx, t.key, c, "quote"));
    expect((await runner.runStep(t.key)).phase).toBe("validating");
    for (let i = 0; i < 3; i++) await runner.runStep(t.key);
    const state = await t.status();
    expect(state?.phase).toBe("completed");
    expect(Object.values(state?.checks ?? {})).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(state?.admitted).toHaveLength(1);
    expect(t.ai.generator.doGenerateCalls).toHaveLength(1);
    expect(t.ai.checker.doGenerateCalls).toHaveLength(0);
  });

  it("treats a reconciled preparation with an unknown fact as invalid with just one recovery", async () => {
    const t = setup("bad-receipt", { purpose: "prepare" });
    const prepare = vi
      .spyOn(t.ai.ai, "prepare")
      .mockResolvedValue({ status: "provider_unknown" });
    t.services.reconcile = async () => ({
      status: "response",
      value: {
        conflictsCompleted: true,
        conflicts: [
          { factIds: ["unknown"], verdict: "conflict", reason: "Unknown fact" },
        ],
        relevanceCompleted: true,
        relevance: c.examples.map((e) => ({
          exampleId: e.ref.id,
          topic: "direct",
          audience: "same",
          objective: "same",
        })),
      },
      observation: {
        modelId: manifest.checkerId,
        servedModelId: null,
        responseId: null,
        inputTokens: null,
        outputTokens: null,
      },
    });
    await t.enqueue();
    expect((await t.run()).phase).toBe("reconciliation_pending");
    expect(await t.runner.reconcile(t.key)).toMatchObject({
      phase: "generating",
      admitted: [{ outcome: "known_invalid_response" }],
    });
    expect((await t.run()).phase).toBe("reconciliation_pending");
    expect((await t.runner.reconcile(t.key)).phase).toBe("failed");
    expect((await t.run()).phase).toBe("failed");
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(await t.result()).toBeNull();
  });

  it("probes without spending and rolls back admission with the supplied transaction", async () => {
    const t = setup("rollback");
    expect(
      await db.transaction((tx) => t.runner.creative_text_runner(tx, scope)),
    ).toEqual(["brand_only", "rag"]);
    expect(t.lookup).not.toHaveBeenCalled();
    expect(t.reserve).not.toHaveBeenCalled();
    await expect(
      db.transaction(async (tx) => {
        await t.runner.admit(tx, t.key, c, t.hold);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await t.status()).toBeNull();
    expect(t.ai.generator.doGenerateCalls).toHaveLength(0);
  });

  it("replays one hold and rejects changed envelopes, foreign lookups and hold substitution", async () => {
    const t = setup("replay");
    const queued = await t.enqueue();
    expect(await t.enqueue()).toEqual(queued);
    expect(t.reserve).toHaveBeenCalledTimes(1);
    const changed = context({
      brief: { ...c.brief, topic: "A different topic" },
    });
    const other = socialTextKey(
      scope,
      t.key.operationId,
      changed,
      t.source.work,
      manifest,
    );
    await expect(
      db.transaction((tx) => t.runner.lookup(tx, other)),
    ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    await expect(
      db.transaction((tx) => t.runner.admit(tx, t.key, changed, t.hold)),
    ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    await expect(
      db.transaction((tx) =>
        t.runner.admit(tx, t.key, c, { reservationId: "another" }),
      ),
    ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    expect(
      await db.transaction((tx) =>
        t.runner.lookup(tx, {
          ...t.key,
          actor: { userId: workspaceId } as Actor,
        }),
      ),
    ).toBeNull();
    expect(await t.status()).toEqual(queued);
  });

  it("retries only a known invalid response and resumes checks after restart with exactly one saved set", async () => {
    const t = setup("retry");
    await t.enqueue();
    const invalid = adapter(model({ invalid: true }));
    vi.spyOn(t.ai.ai, "generate").mockImplementationOnce(invalid.ai.generate);
    expect((await t.run()).admitted[0].outcome).toBe("known_invalid_response");
    expect(await t.result()).toBeNull();
    const restarted = t.restart();
    const pending = await db.transaction((tx) => restarted.pending(tx, scope));
    const key = pending.find((k) => k.operationId === "retry");
    expect(key).toEqual(t.key);
    if (!key) throw new Error("missing pending key");
    const published = await restarted.runStep(key);
    expect(published.phase).toBe("validating");
    expect(published.admitted[1]).toMatchObject({
      recovery: true,
      attempt: 2,
      outcome: "response",
    });
    const saved = await t.result();
    expect(saved).toMatchObject({ variants: validSet.variants });
    const ids = Object.keys(published.checks);
    expect(ids).toHaveLength(3);
    await restarted.runStep(t.key);
    await t.run();
    const completed = await t.run();
    expect(completed.phase).toBe("completed");
    expect(Object.values(completed.checks)).toEqual([
      "valid",
      "valid",
      "valid",
    ]);
    expect(await t.run()).toEqual(completed);
    expect(await t.enqueue()).toEqual(completed);
    if (!saved) throw new Error("missing result");
    expect(await t.result()).toMatchObject(saved);
    expect(t.reserve).toHaveBeenCalledTimes(1);
    expect(t.ai.ai.generate).toHaveBeenCalledTimes(2);
    expect(t.ai.checker.doGenerateCalls).toHaveLength(3);
    expect(
      (
        await pg.query(
          "select operation_id from creative_social_text_operations where operation_id='retry' and result is not null",
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("commits intent before network I/O and fences competing workers and late results after lease loss", async () => {
    const t = setup("interrupted");
    await t.enqueue();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const generate = t.ai.ai.generate;
    const send = vi
      .spyOn(t.ai.ai, "generate")
      .mockImplementation(async (ctx) => {
        started.resolve();
        await release.promise;
        return generate(ctx);
      });
    const worker = t.run();
    await started.promise;
    const intent = await t.status();
    expect(intent?.admitted[0].outcome).toBe("submission_intent");
    expect(await t.restart().runStep(t.key)).toEqual(intent);
    t.advance(90_001);
    const lost = await t.restart().runStep(t.key);
    expect(lost.phase).toBe("reconciliation_pending");
    expect(lost.admitted[0].outcome).toBe("provider_unknown");
    release.resolve();
    expect(await worker).toEqual(lost);
    expect(await t.run()).toEqual(lost);
    expect(await t.result()).toBeNull();
    const receipt = await adapter().ai.generate(c);
    t.services.reconcile = vi.fn(async () => receipt);
    const resolved = await t.runner.reconcile(t.key);
    expect(resolved.phase).toBe("validating");
    expect(await t.runner.reconcile(t.key)).toEqual(resolved);
    expect(await t.result()).toMatchObject({ variants: validSet.variants });
    expect(send).toHaveBeenCalledTimes(1);
    expect(t.services.reconcile).toHaveBeenCalledTimes(1);
  });

  it("keeps provider and internal failures private until verified non-submission permits a retry", async () => {
    const t = setup("unknown");
    await t.enqueue();
    t.authorize.mockRejectedValueOnce(new Error("private SQL and prompt"));
    await expect(t.run()).rejects.toMatchObject({
      message: "TEXT_RUNNER_UNAVAILABLE",
      status: 503,
    });
    expect((await t.status())?.phase).toBe("queued");
    const send = vi
      .spyOn(t.ai.ai, "generate")
      .mockRejectedValueOnce(new Error("private provider credential"));
    const uncertain = await t.run();
    expect(uncertain.phase).toBe("reconciliation_pending");
    expect(await t.run()).toEqual(uncertain);
    t.services.reconcile = async () => {
      throw new Error("secret response");
    };
    expect(await t.runner.reconcile(t.key)).toEqual(uncertain);
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(
        (
          await pg.query(
            "select * from creative_social_text_operations where operation_id='unknown'",
          )
        ).rows,
      ),
    ).not.toMatch(/private|secret|credential/);
    t.services.reconcile = async () => ({ status: "known_not_submitted" });
    expect((await t.runner.reconcile(t.key)).admitted[0].outcome).toBe(
      "known_not_submitted",
    );
    expect((await t.run()).phase).toBe("validating");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("persists just the requested refinement and never repeats generation after exhausted check retries", async () => {
    const t = setup("refine", {
      purpose: "refine",
      ...selection,
      setId: "refine",
      variantId: "v",
      revisionId: "r",
      refinement: {
        slot: 2,
        parentText: "Original.",
        instruction: "Make it shorter.",
        processing: "allowed",
      },
    });
    const single = { schemaVersion: 1, variants: [validSet.variants[1]] };
    const a = adapter(model(single), model({ bad: true }, manifest.checkerId));
    vi.spyOn(t.ai.ai, "generate").mockImplementation(a.ai.generate);
    vi.spyOn(t.ai.ai, "validate").mockImplementation(a.ai.validate);
    await t.enqueue();
    await t.run();
    await t.run();
    const done = await t.run();
    expect(done.phase).toBe("completed");
    expect(Object.values(done.checks)).toEqual(["unavailable"]);
    expect(await t.result()).toMatchObject({ variants: single.variants });
    expect(await t.run()).toEqual(done);
    expect(a.generator.doGenerateCalls).toHaveLength(1);
    expect(a.checker.doGenerateCalls).toHaveLength(2);
  });

  it("exhausts the single generator recovery without saving a partial set", async () => {
    const t = setup("partial");
    const partial = adapter(
      model({ ...validSet, variants: validSet.variants.slice(0, 2) }),
    );
    vi.spyOn(t.ai.ai, "generate").mockImplementation(partial.ai.generate);
    await t.enqueue();
    await t.run();
    const failed = await t.run();
    expect(failed.phase).toBe("failed");
    expect(await t.run()).toEqual(failed);
    expect(partial.generator.doGenerateCalls).toHaveLength(2);
    expect(await t.result()).toBeNull();
  });

  it("blocks a local validation without dispatch and binds it to the exact revision", async () => {
    const t = setup("validation", {
      purpose: "validate",
      ...selection,
      revisionId: "rev",
      text: "x".repeat(281),
      processing: "allowed",
    });
    await t.enqueue();
    expect(await t.run()).toMatchObject({
      phase: "completed",
      checks: { rev: "blocked" },
      admitted: [],
    });
    expect(await t.result()).toMatchObject({
      validation: { findings: [{ code: "LENGTH_LIMIT" }] },
    });
    expect(t.ai.checker.doGenerateCalls).toHaveLength(0);
  });

  it("checks the saved recovery target without embedding or granting generation", async () => {
    const body = "Saved draft.";
    const target = {
      variantId: "v",
      revisionId: "saved",
      textHash: textHash(body),
      selectionVersion: 3,
    };
    const recovery = context({
      brief: c.brief,
      use: "revision_recovery",
      generationAdmissionUntil: null,
      target,
    });
    const t = setup(
      "recover-saved",
      {
        purpose: "recovery_prepare",
        selection: {
          version: 3,
          setId: "saved-set",
          variantId: "v",
          revisionId: "saved",
        },
        current: {
          workspaceId,
          setId: "saved-set",
          variantId: "v",
          id: "saved",
          body,
          context: c,
          parentId: null,
          origin: "generated",
        },
      },
      recovery,
    );
    t.services.authorize = async () => ({ ...t.source, oldLive: live(c) });
    t.source.live.briefHeadVersion++;
    const preparation = {
      conflictsCompleted: true,
      conflicts: [],
      relevanceCompleted: true,
      relevance: c.examples.map((e) => ({
        exampleId: e.ref.id,
        topic: "direct",
        audience: "same",
        objective: "same",
      })),
    };
    const a = adapter(undefined, model(preparation, manifest.checkerId));
    vi.spyOn(t.ai.ai, "prepare").mockImplementation(a.ai.prepare);
    await t.enqueue();
    if (t.source.work.purpose !== "recovery_prepare")
      throw new Error("wrong purpose");
    t.source.work.selection.version++;
    await expect(t.run()).rejects.toThrow("CONTEXT_USE_MISMATCH");
    t.source.work.selection.version--;
    expect((await t.run()).phase).toBe("completed");
    expect(await t.result()).toEqual({ preparation });
    expect(a.checker.doGenerateCalls).toHaveLength(1);
    expect(t.ai.embedding.doEmbedCalls).toHaveLength(0);
    expect(t.ai.generator.doGenerateCalls).toHaveLength(0);
  });

  it("recovers an interrupted result commit without resubmitting", async () => {
    const t = setup("write-failure");
    await t.enqueue();
    const send = vi.spyOn(t.ai.ai, "generate");
    t.authorize
      .mockResolvedValueOnce(t.source)
      .mockRejectedValueOnce(new Error("private database error"));
    await expect(t.run()).rejects.toThrow("TEXT_RUNNER_UNAVAILABLE");
    expect((await t.status())?.admitted[0].outcome).toBe("submission_intent");
    t.advance(90_000);
    expect((await t.restart().runStep(t.key)).phase).toBe(
      "reconciliation_pending",
    );
    t.services.reconcile = async () => send.mock.results[0].value;
    expect((await t.runner.reconcile(t.key)).phase).toBe("validating");
    expect(send).toHaveBeenCalledTimes(1);
    expect(await t.result()).toMatchObject({ variants: validSet.variants });
  });

  it("cancels an in-flight attempt and expires queued work without dispatch or late publication", async () => {
    const t = setup("cancel");
    await t.enqueue();
    const generate = t.ai.ai.generate;
    vi.spyOn(t.ai.ai, "generate").mockImplementationOnce(async (ctx) => {
      const state = await t.status();
      if (!state) throw new Error("missing operation");
      await db.transaction((tx) => t.runner.cancel(tx, t.key, state.version));
      return generate(ctx);
    });
    expect((await t.run()).phase).toBe("cancelled");
    expect(await t.result()).toBeNull();
    const queued = setup("expired");
    await queued.enqueue();
    queued.advance(600_000);
    expect((await queued.run()).phase).toBe("expired");
    expect(queued.ai.generator.doGenerateCalls).toHaveLength(0);
  });

  it("denies recovery generation, changed source permissions and lost reservations before dispatch", async () => {
    const recovery = context({
      brief: c.brief,
      use: "revision_recovery",
      generationAdmissionUntil: null,
      target: {
        variantId: "v",
        revisionId: "r",
        textHash: "hash",
        selectionVersion: 1,
      },
    });
    await expect(
      setup("recovery", undefined, recovery).enqueue(),
    ).rejects.toThrow("CONTEXT_USE_MISMATCH");
    const t = setup("revoked");
    await t.enqueue();
    t.source.live.facts[0].permitted = false;
    await expect(t.run()).rejects.toThrow("SOURCE_QUARANTINED");
    t.source.live.facts[0].permitted = true;
    t.lookup.mockResolvedValueOnce({ ...t.hold, state: "released" });
    await expect(t.run()).rejects.toThrow("RESERVATION_REQUIRED");
    expect(t.ai.generator.doGenerateCalls).toHaveLength(0);
  });
});
