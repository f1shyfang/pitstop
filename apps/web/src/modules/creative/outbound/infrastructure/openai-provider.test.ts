import { randomUUID } from "node:crypto";
import { NoObjectGeneratedError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { GenerationProvider } from "../application/ports";
import {
  createOutboundOpenAIProvider,
  OUTBOUND_PROMPT_VERSION,
  OUTBOUND_SCHEMA_VERSION,
  OUTBOUND_VALIDATOR_VERSION,
  outboundGeneratorVersion,
  outboundValidatorVersion,
} from "./openai-provider";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: generate,
    Output: { object: (value: unknown) => value },
  };
});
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
const noObjectGeneratedError = (responseId?: string) => {
  const error = new NoObjectGeneratedError({
    text: "private raw model output",
    response: {
      id: responseId ?? "temporary-response",
      timestamp: new Date(),
      modelId: "configured-generator",
    },
    usage: {
      inputTokens: 1,
      inputTokenDetails: {
        noCacheTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      outputTokens: 1,
      outputTokenDetails: { textTokens: 1, reasoningTokens: 0 },
      totalTokens: 2,
    },
    finishReason: "length",
  });
  if (!responseId)
    Object.defineProperty(error, "response", { value: undefined });
  return error;
};
beforeEach(() => {
  generate.mockReset();
});
describe("outbound strict provider boundary", () => {
  it("constrains provider output to the exact requested slots, facts and text cap", async () => {
    generate.mockResolvedValue({
      output: {
        candidates: [
          { slot: "note", text: "One", factIds: [] },
          { slot: "note", text: "Two", factIds: [] },
          { slot: "note", text: "Three", factIds: [] },
        ],
        conflicts: [],
      },
      response: { id: "schema-request" },
    });
    await adapter().generator.generate(request());
    const schema = z.toJSONSchema(
      generate.mock.calls[0][0].output.schema,
    ) as unknown as {
      properties: {
        candidates: {
          minItems: number;
          maxItems: number;
          items: {
            properties: {
              slot: { enum: string[] };
              text: { maxLength: number };
              factIds: { items: { enum: string[] } };
            };
          };
        };
      };
    };
    expect(schema.properties.candidates).toMatchObject({
      minItems: 3,
      maxItems: 3,
      items: {
        properties: {
          slot: { enum: ["note"] },
          text: { maxLength: 200 },
          factIds: { items: { enum: [id] } },
        },
      },
    });
  });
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
    expect(dispatched.system).toContain("complete product evidence");
    expect(dispatched.system).toContain("at most 200 Unicode code points");
    expect(dispatched.system).toContain(
      "two short, complete English sentences",
    );
    expect(dispatched.system).toContain("Refer to the recipient's role as");
    expect(dispatched.system).toContain(
      "without presuming the recipient's interest",
    );
    expect(dispatched.system).toContain(
      "Plan and write the complete ask first",
    );
    expect(dispatched.system).toContain(
      "Aim for at most 160 Unicode code points",
    );
    expect(dispatched.system).toContain("Remove filler such as");
    expect(dispatched.system).toContain(
      "Do not weaken the requested call to action",
    );
    expect(dispatched.system.endsWith("above.")).toBe(true);
    expect(outboundGeneratorVersion("gpt-5.4-2026-03-05")).toBe(
      "outbound-grounded-en-v6:bc2ce96d1b06c23f4e248aab7fb0176f",
    );
    expect(outboundValidatorVersion("gpt-5.4-2026-03-05")).toBe(
      "outbound-semantic-en-v3:7b2019a3011491afd30f02c26bf135d2",
    );
    if (result.ok)
      expect(result.evidence.providerRequestId).toBe("provider-request-1");
  });
  it("appends the note composer in selective connection-request generation", async () => {
    generate.mockResolvedValue({
      output: {
        candidates: [
          {
            slot: "note",
            text: "Your role connects to this offer. May I share an example?",
            factIds: [],
          },
        ],
        conflicts: [],
      },
      response: { id: "selective-note-request" },
    });
    const result = await adapter().generator.generate({
      ...request(),
      slots: ["note"],
    });
    expect(result.ok).toBe(true);
    expect(generate.mock.calls[0][0].system).toContain(
      "two short, complete English sentences",
    );
    expect(outboundGeneratorVersion("gpt-5.4-2026-03-05")).toMatch(
      /^outbound-grounded-en-v6:[a-f0-9]{32}$/,
    );
  });
  it("keeps the connection-request note composer out of existing-connection generation", async () => {
    generate.mockResolvedValue({
      output: {
        candidates: [
          {
            slot: "initial",
            text: "Hi Sam, may I share a docs overview?",
            factIds: [],
          },
        ],
        conflicts: [],
      },
      response: { id: "existing-connection-request" },
    });
    const result = await adapter().generator.generate({
      ...request(),
      mode: "existing_connection",
      slots: ["initial"],
    });
    expect(result.ok).toBe(true);
    const dispatched = generate.mock.calls[0][0];
    expect(dispatched.system).toContain("complete product evidence");
    expect(dispatched.system).not.toContain(
      "two short, complete English sentences",
    );
    expect(dispatched.system).not.toContain(
      "use only one supplied recipient anchor",
    );
  });
  it("preserves complete note examples in the requested headroom with a full CTA", async () => {
    const notes = [
      "Hi Sam, our offer is documentation tooling for engineers. I can send a brief overview that explains what it includes. Would you like me to share it?",
      "Hi Sam, I am reaching out about our documentation tooling for engineers. I can send a concise overview of the offer. Would you like me to share it?",
      "Hi Sam, our documentation tooling is intended for engineers. I can send a short outline of the offer if useful. Would you like me to send it?",
    ];
    generate.mockResolvedValue({
      output: {
        candidates: notes.map((text) => ({ slot: "note", text, factIds: [] })),
        conflicts: [],
      },
      response: { id: "complete-notes" },
    });
    const result = await adapter().generator.generate(request());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        result.value.candidates.map((candidate) => candidate.text),
      ).toEqual(notes);
      for (const note of notes) {
        expect([...note].length).toBeGreaterThanOrEqual(140);
        expect([...note].length).toBeLessThanOrEqual(180);
        expect(note.endsWith("?")).toBe(true);
      }
    }
  });
  it("rejects newly introduced CJK ideographs after schema validation", async () => {
    generate.mockResolvedValue({
      output: {
        candidates: [
          {
            slot: "note",
            text: "Hi Sam, this is a 短 note. May I share more?",
            factIds: [],
          },
          {
            slot: "note",
            text: "Would a short overview be useful?",
            factIds: [],
          },
          {
            slot: "note",
            text: "May I send a brief introduction?",
            factIds: [],
          },
        ],
        conflicts: [],
      },
      response: { id: "unsupported-script" },
    });
    const result = await adapter().generator.generate(request());
    expect(result).toMatchObject({
      ok: false,
      failure: {
        kind: "terminal",
        safeCode: "MODEL_OUTPUT_UNSUPPORTED_IDEOGRAPH",
        evidence: { providerRequestId: "unsupported-script" },
      },
    });
  });
  it.each(["context name", "preceding text"])(
    "allows a supplied CJK proper name from %s",
    async (source) => {
      const original = request();
      const input =
        source === "context name"
          ? {
              ...original,
              context: {
                ...original.context,
                prospect: { ...original.context.prospect, name: "李小龍" },
              },
            }
          : { ...original, precedingTexts: ["Earlier note to 李小龍."] };
      generate.mockResolvedValue({
        output: {
          candidates: [
            {
              slot: "note",
              text: "Hi 李小龍, may I share an overview?",
              factIds: [],
            },
            {
              slot: "note",
              text: "Would a short overview be useful?",
              factIds: [],
            },
            {
              slot: "note",
              text: "May I send a brief introduction?",
              factIds: [],
            },
          ],
          conflicts: [],
        },
        response: { id: "supplied-name" },
      });
      const result = await adapter().generator.generate(input);
      expect(result.ok).toBe(true);
    },
  );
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
      const result = await adapter().generator.generate(request());
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.failure.kind).toBe("terminal");
        expect(result.failure.evidence?.providerRequestId).toBe("invalid");
        expect(result.failure.safeCode).toMatch(/^MODEL_OUTPUT_[A-Z_]+$/);
        expect(JSON.stringify(result)).not.toContain(candidates[0].text);
      }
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
  it("classifies completed SDK output failures for generation and review", async () => {
    const generationResponseId = "response-generation-invalid";
    generate.mockRejectedValueOnce(
      noObjectGeneratedError(generationResponseId),
    );
    const generated = await adapter().generator.generate(request());
    expect(generated).toMatchObject({
      ok: false,
      failure: {
        kind: "terminal",
        safeCode: "MODEL_OUTPUT_SCHEMA_INVALID",
        evidence: { providerRequestId: generationResponseId },
      },
    });
    expect(JSON.stringify(generated)).not.toContain("private raw model output");

    const input = request();
    const reviewResponseId = "response-review-invalid";
    generate.mockRejectedValueOnce(noObjectGeneratedError(reviewResponseId));
    const reviewed = await adapter().reviewer.review({
      context: input.context,
      confirmedFacts: input.context.facts,
      text: "May I share an overview?",
      precedingTexts: [],
      validatorVersion: outboundValidatorVersion("configured-reviewer"),
      attemptKey: input.attemptKey,
      deadline: input.deadline,
      signal: input.signal,
    });
    expect(reviewed).toMatchObject({
      ok: false,
      failure: {
        kind: "terminal",
        safeCode: "MODEL_OUTPUT_SCHEMA_INVALID",
        evidence: { providerRequestId: reviewResponseId },
      },
    });
    expect(JSON.stringify(reviewed)).not.toContain("private raw model output");
  });
  it("keeps SDK errors without a completed response ID and network errors unknown", async () => {
    generate.mockRejectedValueOnce(noObjectGeneratedError());
    const missingId = await adapter().generator.generate(request());
    expect(missingId).toMatchObject({
      ok: false,
      failure: { kind: "unknown", safeCode: "MODEL_UNAVAILABLE" },
    });
    if (!missingId.ok)
      expect(missingId.failure.evidence).not.toHaveProperty(
        "providerRequestId",
      );
    expect(JSON.stringify(missingId)).not.toContain("private raw model output");

    generate.mockRejectedValueOnce(new Error("secret network response body"));
    const network = await adapter().generator.generate(request());
    expect(network).toMatchObject({
      ok: false,
      failure: { kind: "unknown", safeCode: "MODEL_UNAVAILABLE" },
    });
    expect(JSON.stringify(network)).not.toContain(
      "secret network response body",
    );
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
    else {
      expect(OUTBOUND_VALIDATOR_VERSION).toBe("outbound-semantic-en-v3");
      expect(sent.system).toContain(
        "Judge semantic support rather than exact wording",
      );
      expect(sent.system).toContain(
        'ordinary first-person phrasing such as "our pilot"',
      );
      expect(sent.system).toContain(
        "A generic reference to an example, method, details or information",
      );
      expect(sent.system).not.toContain("complete product evidence");
      expect(sent.system).not.toContain("beyond exact wording stated");
    }
  },
);
