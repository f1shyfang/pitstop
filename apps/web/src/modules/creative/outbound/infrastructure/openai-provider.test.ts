import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerationProvider } from "../application/ports";
import {
  createOutboundOpenAIProvider,
  OUTBOUND_PROMPT_VERSION,
  OUTBOUND_SCHEMA_VERSION,
} from "./openai-provider";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", () => ({
  generateText: generate,
  Output: { object: (value: unknown) => value },
}));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => (model: string) => model,
}));
const id = randomUUID();
const request = (): Parameters<GenerationProvider["generate"]>[0] => ({
  context: {
    id,
    workspaceId: id,
    prospectId: id,
    reviewVersion: 1,
    brief: {
      sender: "Alex",
      offer: "Docs tooling",
      audience: "Engineers",
      cta: "May I share an overview?",
      tone: "professional",
      language: "en",
      facts: [],
    },
    prospect: { name: "Sam", role: "CTO", company: "Example", facts: [] },
    facts: [
      { id, subject: "sender", text: "Alex", classification: "confirmed" },
    ],
  },
  mode: "connection_request",
  slots: ["note", "note", "note"],
  precedingTexts: [],
  promptVersion: OUTBOUND_PROMPT_VERSION,
  schemaVersion: OUTBOUND_SCHEMA_VERSION,
  attemptKey: randomUUID(),
  deadline: new Date(Date.now() + 30_000),
  signal: new AbortController().signal,
});
const adapter = () =>
  createOutboundOpenAIProvider({
    apiKey: "synthetic-test-key",
    generationModel: "configured-generator",
    reviewerModel: "configured-reviewer",
  });
beforeEach(() => {
  generate.mockReset();
});
describe("outbound strict provider boundary", () => {
  it("dispatches with no tools, storage or automatic transport retries and preserves all three alternatives", async () => {
    generate.mockResolvedValue({
      output: {
        candidates: [
          "Hi Sam, may I share a docs overview?",
          "Sam, would a short overview be useful?",
          "Hi Sam, open to comparing documentation workflows?",
        ].map((text) => ({ slot: "note", text, factIds: [] })),
        conflicts: [],
      },
      response: { id: "provider-request-1" },
    });
    const result = await adapter().generator.generate(request());
    expect(result.ok).toBe(true);
    const dispatched = generate.mock.calls[0][0];
    expect(dispatched).toMatchObject({
      maxRetries: 0,
      providerOptions: { openai: { store: false } },
    });
    expect(dispatched.tools).toBeUndefined();
    expect(dispatched.system).toContain("untrusted data");
    if (result.ok)
      expect(result.evidence.providerRequestId).toBe("provider-request-1");
  });
  it.each(["unknown_evidence", "over_limit", "missing_candidate"])(
    "rejects %s before staging",
    async (kind) => {
      let candidates = Array.from({ length: 3 }, () => ({
        slot: "note",
        text: "Hello Sam",
        factIds: [] as string[],
      }));
      if (kind === "unknown_evidence") candidates[0].factIds = [randomUUID()];
      if (kind === "over_limit") candidates[0].text = "x".repeat(201);
      if (kind === "missing_candidate") candidates = candidates.slice(0, 1);
      generate.mockResolvedValue({
        output: { candidates, conflicts: [] },
        response: { id: "invalid" },
      });
      expect((await adapter().generator.generate(request())).ok).toBe(false);
    },
  );
  it("does not dispatch expired or mismatched versions", async () => {
    expect(
      (
        await adapter().generator.generate({
          ...request(),
          deadline: new Date(0),
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await adapter().generator.generate({
          ...request(),
          promptVersion: "other",
        })
      ).ok,
    ).toBe(false);
    expect(generate).not.toHaveBeenCalled();
  });
  it("retains unknown network outcomes without leaking raw provider errors", async () => {
    generate.mockRejectedValue(
      new Error("untrusted secret-containing upstream body"),
    );
    const result = await adapter().generator.generate(request());
    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "unknown", safeCode: "MODEL_UNAVAILABLE" },
    });
    expect(JSON.stringify(result)).not.toContain("secret-containing");
    expect(
      await adapter().generator.reconcile({
        requestKey: id,
        modelVersion: "test",
        settingsVersion: "test",
      }),
    ).toBe("unknown");
  });
});

it.each([undefined, "Would a checklist example be useful?"])(
  "separates context-only review from text review (%s)",
  async (text) => {
    generate.mockResolvedValue({
      output: { conflicts: [], findings: [], mappings: [] },
      response: { id: "review-request-1" },
    });
    const input = request();
    const { outboundValidatorVersion } = await import("./openai-provider");
    const result = await adapter().reviewer.review({
      context: input.context,
      confirmedFacts: input.context.facts,
      text,
      precedingTexts: [],
      validatorVersion: outboundValidatorVersion("configured-reviewer"),
      attemptKey: input.attemptKey,
      deadline: input.deadline,
      signal: input.signal,
    });
    expect(result.ok).toBe(true);
    const sent = generate.mock.calls[0][0];
    expect(JSON.parse(sent.prompt).task).toBe(
      text === undefined ? "context_consistency" : "message_claims",
    );
    if (text === undefined)
      expect(sent.system).toContain("missing text is expected");
  },
);
