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
    expect(dispatched.system).toContain("not itself a factual conflict");
    expect(dispatched.system).toContain(
      "never silently resolve those contradictions",
    );
    expect(dispatched.system).toContain("Product authorship claims");
    expect(dispatched.system).toContain(
      "Preserve the exact actor, ownership, activity and scope",
    );
    expect(dispatched.system).toContain(
      "Merely offering the product or having a generic founder title does not establish authorship",
    );
    expect(dispatched.system).toContain("complete product evidence");
    expect(dispatched.system).toContain(
      "Actual customer or other third-party use, adoption, deployment, or users require confirmed facts supporting that specific use",
    );
    expect(dispatched.system).toContain(
      'do not frame it as "how teams use it" or as social proof',
    );
    expect(dispatched.system).toContain(
      "Preserve any actual supplied usage evidence, actor, ownership and qualifications",
    );
    expect(dispatched.system).toContain(
      "Do not speculate about the recipient's knowledge of their team's practices or current workflow",
    );
    expect(dispatched.system).toContain("at most 200 Unicode code points");
    expect(dispatched.system).toContain(
      "one or two short, complete, natural English sentences",
    );
    expect(dispatched.system).toContain(
      "one concrete confirmed recipient work or activity fact",
    );
    expect(dispatched.system).toContain(
      'A company name or generic "your role" or "your work" alone is not a recipient anchor',
    );
    expect(dispatched.system).toContain(
      "without assuming any recipient need, pain, interest, use, fit, or situation",
    );
    expect(dispatched.system).toContain(
      "ask that permission directly with its action verb",
    );
    expect(dispatched.system).toContain(
      "aiming for at most 140 Unicode code points",
    );
    expect(dispatched.system).toContain("Remove filler.");
    expect(dispatched.system).toContain(
      "check that any employer reference modifies the title unless the source ties that employer to the work",
    );
    expect(dispatched.system).toContain(
      "a product possessive in generated copy",
    );
    expect(dispatched.system).toContain(
      "Keep the call-to-action outcome intact",
    );
    expect(dispatched.system.endsWith("above.")).toBe(true);
    expect(outboundGeneratorVersion("gpt-5.4-2026-03-05")).toBe(
      "outbound-grounded-en-v24:c8ca6616b18aa97f4ebf42fd3b878e1e",
    );
    expect(OUTBOUND_PROMPT_VERSION).toBe("outbound-grounded-en-v24");
    expect(outboundValidatorVersion("gpt-5.4-2026-03-05")).toBe(
      "outbound-semantic-en-v10:adf79005d07de546bcf3c348483cc79a",
    );
    if (result.ok)
      expect(result.evidence.providerRequestId).toBe("provider-request-1");
  });
  it.each([
    { mode: "connection_request", slots: ["note", "note", "note"] },
    { mode: "connection_request", slots: ["note"] },
    {
      mode: "existing_connection",
      slots: ["initial", "follow_up_1", "follow_up_2"],
    },
    { mode: "existing_connection", slots: ["follow_up_2"] },
  ] as const)(
    "keeps independently supplied work and employer scope separate for $mode $slots",
    async ({ mode, slots }) => {
      const input = request();
      const roleFact = {
        id: randomUUID(),
        subject: "recipient",
        text: "You are a platform engineer at Maple Compute.",
        classification: "confirmed" as const,
      };
      const workFact = {
        id: randomUUID(),
        subject: "recipient",
        text: "You maintain a Terraform module library.",
        classification: "confirmed" as const,
      };
      input.context.prospect = {
        name: "Priya",
        role: "platform engineer",
        company: "Maple Compute",
        facts: [],
      };
      input.context.facts = [roleFact, workFact];
      generate.mockResolvedValue({
        output: {
          candidates: slots.map((slot) => ({
            slot,
            text: "You maintain a Terraform module library; you are a platform engineer at Maple Compute. May I share an overview?",
            factIds: [roleFact.id, workFact.id],
          })),
          conflicts: [],
        },
        response: { id: "independent-work-scope-request" },
      });
      const result = await adapter().generator.generate({
        ...input,
        mode,
        slots: [...slots],
      });
      expect(result.ok).toBe(true);
      const dispatched = generate.mock.calls[0][0];
      expect(JSON.parse(dispatched.prompt).context.facts).toEqual([
        roleFact,
        workFact,
      ]);
      expect(dispatched.system).toContain(
        "Separately supplied recipient work, role and employer are independent facts unless a confirmed fact explicitly links that work to that role or employer",
      );
      expect(dispatched.system).toContain(
        'Do not attach a work statement to "in your role as [title]", "as [title] at [company]", "at/for [company]"',
      );
      expect(dispatched.system).toContain(
        'valid wording is "You maintain a Terraform module library; you are a platform engineer at Maple Compute."',
      );
      expect(dispatched.system).toContain(
        'Invalid wording is "You maintain a Terraform module library in your role as platform engineer at Maple Compute."',
      );
      expect(dispatched.system).toContain(
        "separating the work from employment never permits omitting that work",
      );
      expect(dispatched.system).toContain(
        "check every note alternative, initial message, follow-up and selective slot for this scope link",
      );
    },
  );
  it.each([
    { mode: "connection_request", slots: ["note", "note", "note"] },
    { mode: "connection_request", slots: ["note"] },
    {
      mode: "existing_connection",
      slots: ["initial", "follow_up_1", "follow_up_2"],
    },
    { mode: "existing_connection", slots: ["initial"] },
  ] as const)(
    "uses neutral offer constructions without adding ownership evidence for $mode $slots",
    async ({ mode, slots }) => {
      const input = request();
      input.context.brief.sender = "Alex Chen, founder";
      input.context.brief.offer = "shift handover checklist software";
      input.context.brief.audience = "operations lead";
      input.context.brief.cta = "ask permission to share a checklist example";
      input.context.prospect = {
        name: "Theo",
        role: "operations lead",
        company: "North Jetty Logistics",
        facts: [],
      };
      const facts = [
        {
          id: randomUUID(),
          subject: "sender",
          text: "Alex Chen, founder",
          classification: "confirmed" as const,
        },
        {
          id: randomUUID(),
          subject: "offer",
          text: "shift handover checklist software",
          classification: "confirmed" as const,
        },
        {
          id: randomUUID(),
          subject: "recipient",
          text: "Theo is operations lead at North Jetty Logistics.",
          classification: "confirmed" as const,
        },
      ];
      input.context.facts = facts;
      generate.mockResolvedValue({
        output: {
          candidates: slots.map((slot) => ({
            slot,
            text:
              slot === "note"
                ? "Given your role as operations lead at North Jetty Logistics, may I share an example of shift handover checklist software?"
                : "I offer shift handover checklist software. Given your role as operations lead at North Jetty Logistics, may I share a checklist example?",
            factIds: facts.map((fact) => fact.id),
          })),
          conflicts: [],
        },
        response: { id: "neutral-offer-request" },
      });
      const result = await adapter().generator.generate({
        ...input,
        mode,
        slots: [...slots],
      });
      expect(result.ok).toBe(true);
      const dispatched = generate.mock.calls[0][0];
      expect(JSON.parse(dispatched.prompt).context.facts).toEqual(facts);
      expect(dispatched.system).toContain(
        'construct the wording as "I offer [supplied offer]" or "the [supplied product] I offer", including when confirmed facts establish product ownership',
      );
      expect(dispatched.system).toContain(
        'valid wording is "I offer shift handover checklist software"; invalid wording is "my shift handover checklist software" or "our shift handover checklist software"',
      );
      expect(dispatched.system).toContain(
        '"I thought", "might be relevant" and other hedging do not support a product possessive',
      );
      expect(dispatched.system).toContain(
        "Before returning every note alternative, initial, follow-up and selective draft, check for unsupported product possessives",
      );
      expect(dispatched.system).toContain(
        "Preserve ordinary first-person references to sender-supplied internal pilot or benchmark proof; explicitly confirmed product ownership may be stated nonpossessively",
      );
    },
  );
  it("dispatches pinned low reasoning and distinct generation/review token budgets", async () => {
    const model = "gpt-5.4-2026-03-05";
    const provider = createOutboundOpenAIProvider({
      apiKey: "synthetic-test-key",
      generationModel: model,
      reviewerModel: model,
    });
    const input = request();
    generate.mockResolvedValueOnce({
      output: {
        candidates: Array.from({ length: 3 }, () => ({
          slot: "note",
          text: "May I share an overview?",
          factIds: [],
        })),
        conflicts: [],
      },
      response: { id: "medium-generation" },
    });
    expect((await provider.generator.generate(input)).ok).toBe(true);
    expect(generate.mock.calls[0][0]).toMatchObject({
      maxRetries: 0,
      maxOutputTokens: 3000,
      providerOptions: { openai: { store: false, reasoningEffort: "low" } },
    });
    generate.mockResolvedValueOnce({
      output: { conflicts: [], findings: [], mappings: [] },
      response: { id: "low-review" },
    });
    const reviewed = await provider.reviewer.review({
      context: input.context,
      confirmedFacts: input.context.facts,
      precedingTexts: [],
      validatorVersion: outboundValidatorVersion(model),
      attemptKey: input.attemptKey,
      deadline: input.deadline,
      signal: input.signal,
    });
    expect(reviewed.ok).toBe(true);
    expect(generate.mock.calls[1][0]).toMatchObject({
      maxRetries: 0,
      maxOutputTokens: 4000,
      providerOptions: { openai: { store: false, reasoningEffort: "low" } },
    });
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
      "one or two short, complete, natural English sentences",
    );
    expect(generate.mock.calls[0][0].system).toContain(
      "Use the requested direct question and a neutral generic or hypothetical example of the supplied offer",
    );
    expect(generate.mock.calls[0][0].system).toContain(
      "Do not assert actual customer or team use unless confirmed facts establish it",
    );
    expect(generate.mock.calls[0][0].system).toContain(
      "Do not add speculative recipient-knowledge or workflow setup",
    );
    expect(generate.mock.calls[0][0].system).toContain(
      "Keep non-example calls to action intact",
    );
    expect(outboundGeneratorVersion("gpt-5.4-2026-03-05")).toMatch(
      /^outbound-grounded-en-v24:[a-f0-9]{32}$/,
    );
  });
  it.each(["initial", "follow_up_1", "follow_up_2"] as const)(
    "uses the unsent sequence composer for existing-connection slot %s",
    async (slot) => {
      generate.mockResolvedValue({
        output: {
          candidates: [
            {
              slot,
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
        slots: [slot],
        precedingTexts: ["A preceding unsent draft is not prior contact."],
      });
      expect(result.ok).toBe(true);
      const dispatched = generate.mock.calls[0][0];
      expect(dispatched.system).toContain("complete product evidence");
      expect(dispatched.system).toContain("Product authorship claims");
      expect(dispatched.system).toContain(
        "Preserve the exact actor, ownership, activity and scope",
      );
      expect(dispatched.system).toContain(
        "All three existing_connection messages are UNSENT DRAFTS",
      );
      expect(dispatched.system).toContain(
        "Use the requested direct question and a neutral generic or hypothetical example of the supplied offer",
      );
      expect(dispatched.system).toContain(
        "Use possessive recipient assets only when confirmed facts establish their exact ownership and scope",
      );
      expect(dispatched.system).toContain(
        "Do not assert actual customer or team use unless confirmed facts establish it",
      );
      expect(dispatched.system).toContain(
        "Do not add speculative recipient-knowledge or workflow setup",
      );
      expect(dispatched.system).toContain(
        "Keep non-example calls to action intact",
      );
      expect(dispatched.system).toContain("For each requested slot only");
      expect(dispatched.system).toContain(
        "state that concrete activity in every message, including each follow-up",
      );
      expect(dispatched.system).toContain(
        "omit sender titles from all messages",
      );
      expect(dispatched.system).toContain('Do not write "I mentioned"');
      expect(dispatched.system).toContain(
        "A generic sender title such as founder does not identify what they founded",
      );
      expect(dispatched.system).not.toContain(
        "one or two short, complete, natural English sentences",
      );
      expect(dispatched.system).not.toContain(
        'A company name or generic "your role" or "your work" alone is not a recipient anchor',
      );
    },
  );
  it("keeps confirmed activity in every whole-sequence draft", async () => {
    const slots = ["initial", "follow_up_1", "follow_up_2"] as const;
    generate.mockResolvedValue({
      output: {
        candidates: slots.map((slot) => ({
          slot,
          text: "Your team maintains an OpenAPI catalogue. May I send an example?",
          factIds: [],
        })),
        conflicts: [],
      },
      response: { id: "whole-sequence-request" },
    });
    const result = await adapter().generator.generate({
      ...request(),
      mode: "existing_connection",
      slots: [...slots],
    });
    expect(result.ok).toBe(true);
    const dispatched = generate.mock.calls[0][0];
    expect(dispatched.system).toContain(
      "state that concrete activity in every message, including each follow-up",
    );
    expect(dispatched.system).toContain(
      "Repeating the same work fact across the sequence is expected.",
    );
  });
  it("preserves complete note examples in the requested headroom with a full CTA", async () => {
    const notes = [
      "Hi Sam, the offer is documentation tooling for engineers. I can send a brief overview that explains what it includes. Would you like me to share it?",
      "Hi Sam, I am reaching out about the documentation tooling I offer to engineers. I can send a concise overview of the offer. Would you like me to share it?",
      "Hi Sam, the documentation tooling I offer is intended for engineers. I can send a short outline of the offer if useful. Would you like me to send it?",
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
  it.each([
    "I thought my shift handover checklist software might be relevant.",
    "May I share an example of my interview scheduling software?",
    "Would our new local-first CLI be relevant?",
  ])(
    "rejects an entire generated set containing a product possessive: %s",
    async (badText) => {
      const input = request();
      input.context.brief.offer = "shift handover checklist software";
      generate.mockResolvedValue({
        output: {
          candidates: [
            {
              slot: "note",
              text: "May I share a checklist example?",
              factIds: [],
            },
            { slot: "note", text: badText, factIds: [] },
            { slot: "note", text: "Could I send an overview?", factIds: [] },
          ],
          conflicts: [],
        },
        response: { id: "completed-product-possessive-response" },
      });
      const result = await adapter().generator.generate(input);
      expect(result).toMatchObject({
        ok: false,
        failure: {
          kind: "terminal",
          safeCode: "MODEL_OUTPUT_PRODUCT_POSSESSIVE_INVALID",
          evidence: {
            providerRequestId: "completed-product-possessive-response",
            safeCode: "MODEL_OUTPUT_PRODUCT_POSSESSIVE_INVALID",
          },
        },
      });
      expect(result).not.toHaveProperty("value");
      expect(generate).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain(badText);
    },
  );
  it("preserves neutral generated text and fact references without repair", async () => {
    const input = request();
    input.context.brief.offer = "shift handover checklist software";
    const candidates = [
      "I offer shift handover checklist software. May I share an example?",
      "May I share an example of the shift handover checklist software I offer?",
      "Could I send a checklist example?",
    ].map((text) => ({ slot: "note", text, factIds: [id] }));
    generate.mockResolvedValue({
      output: { candidates, conflicts: [] },
      response: { id: "neutral-copy-response" },
    });
    const result = await adapter().generator.generate(input);
    expect(result).toMatchObject({
      ok: true,
      value: { candidates, conflicts: [] },
    });
    expect(generate).toHaveBeenCalledOnce();
  });
  it.each([
    { text: "I offer Docs tooling. May I share an overview?", allowed: true },
    {
      text: "My Docs tooling might be relevant. May I share an overview?",
      allowed: false,
    },
  ])(
    "uses the neutral generated-copy policy even with ownership evidence: $allowed",
    async ({ text, allowed }) => {
      const input = request();
      const ownership = {
        id: randomUUID(),
        subject: "sender",
        text: "Alex owns Docs tooling.",
        classification: "confirmed" as const,
      };
      input.context.facts = [...input.context.facts, ownership];
      generate.mockResolvedValue({
        output: {
          candidates: [{ slot: "initial", text, factIds: [ownership.id] }],
          conflicts: [],
        },
        response: { id: "explicit-ownership-response" },
      });
      const result = await adapter().generator.generate({
        ...input,
        mode: "existing_connection",
        slots: ["initial"],
      });
      expect(result.ok).toBe(allowed);
      expect(
        JSON.parse(generate.mock.calls[0][0].prompt).context.facts,
      ).toEqual(input.context.facts);
      if (result.ok)
        expect(result.value.candidates[0]).toEqual({
          slot: "initial",
          text,
          factIds: [ownership.id],
        });
      else
        expect(result.failure).toMatchObject({
          kind: "terminal",
          safeCode: "MODEL_OUTPUT_PRODUCT_POSSESSIVE_INVALID",
          evidence: { providerRequestId: "explicit-ownership-response" },
        });
      expect(generate).toHaveBeenCalledOnce();
    },
  );
  it("allows qualified sender internal-pilot proof alongside a neutral offered product", async () => {
    const input = request();
    const pilot = {
      id: randomUUID(),
      subject: "sender",
      text: "An internal pilot reduced median review time from 40 to 25 minutes across 12 reports.",
      classification: "confirmed" as const,
    };
    input.context.facts = [pilot];
    input.context.brief.offer = "report review software";
    const text =
      "Our internal pilot reduced median review time from 40 to 25 minutes across 12 reports. I offer report review software. May I share the method?";
    generate.mockResolvedValue({
      output: {
        candidates: [{ slot: "initial", text, factIds: [pilot.id] }],
        conflicts: [],
      },
      response: { id: "qualified-pilot-response" },
    });
    const result = await adapter().generator.generate({
      ...input,
      mode: "existing_connection",
      slots: ["initial"],
    });
    expect(result).toMatchObject({
      ok: true,
      value: { candidates: [{ slot: "initial", text, factIds: [pilot.id] }] },
    });
    expect(generate).toHaveBeenCalledOnce();
  });
  it.each(["短", "보고", "текст", "κείμενο", "نص"])(
    "rejects newly introduced non-Latin text %s after schema validation",
    async (word) => {
      generate.mockResolvedValue({
        output: {
          candidates: [
            {
              slot: "note",
              text: `Hi Sam, this is a ${word} note. May I share more?`,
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
          safeCode: "MODEL_OUTPUT_UNSUPPORTED_SCRIPT",
          evidence: { providerRequestId: "unsupported-script" },
        },
      });
    },
  );
  it.each([
    ["context name", "李小龍"],
    ["preceding text", "李小龍"],
    ["context name", "김민수"],
    ["preceding text", "Αλέξης"],
    ["context name", "Алексей"],
    ["context name", "نور"],
  ])("allows a supplied proper name from %s: %s", async (source, name) => {
    const original = request();
    const input =
      source === "context name"
        ? {
            ...original,
            context: {
              ...original.context,
              prospect: { ...original.context.prospect, name },
            },
          }
        : { ...original, precedingTexts: [`Earlier note to ${name}.`] };
    generate.mockResolvedValue({
      output: {
        candidates: [
          {
            slot: "note",
            text: `Hi ${name}, may I share an overview?`,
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
  it("constrains review evidence to the correct input namespace and domain bounds", async () => {
    const input = request();
    const hypothesisId = randomUUID();
    const review = {
      context: {
        ...input.context,
        facts: [
          ...input.context.facts,
          {
            id: hypothesisId,
            subject: "recipient",
            text: "Unconfirmed",
            classification: "hypothesis" as const,
          },
        ],
      },
      confirmedFacts: input.context.facts,
      text: "May I share an overview?",
      precedingTexts: [],
      validatorVersion: outboundValidatorVersion("configured-reviewer"),
      attemptKey: input.attemptKey,
      deadline: input.deadline,
      signal: input.signal,
    };
    const empty = { conflicts: [], findings: [], mappings: [] };
    generate.mockResolvedValue({
      output: empty,
      response: { id: "review-schema" },
    });
    expect((await adapter().reviewer.review(review)).ok).toBe(true);
    const schema = generate.mock.calls[0][0].output.schema as z.ZodType;
    const mapping = (factIds: string[]) => ({
      ...empty,
      mappings: [{ claim: "A supported claim", factIds }],
    });
    expect(schema.safeParse(mapping([id])).success).toBe(true);
    expect(schema.safeParse(mapping([hypothesisId])).success).toBe(false);
    expect(schema.safeParse(mapping([randomUUID()])).success).toBe(false);
    expect(schema.safeParse(mapping([])).success).toBe(false);
    expect(
      schema.safeParse({
        ...empty,
        conflicts: [
          {
            id: "conflict",
            reason: "Contradiction",
            factIds: [id, hypothesisId],
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...empty,
        conflicts: [{ id: "conflict", reason: "Contradiction", factIds: [id] }],
      }).success,
    ).toBe(false);
    const finding = {
      id: "finding",
      code: "unsupported",
      message: "Unsupported claim",
      severity: "blocking",
      factIds: [],
    };
    expect(schema.safeParse({ ...empty, findings: [finding] }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({
        ...empty,
        findings: [{ ...finding, factIds: [hypothesisId] }],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...empty,
        findings: [{ ...finding, factIds: [randomUUID()] }],
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...empty, findings: [{ ...finding, message: " " }] })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...empty,
        findings: [{ ...finding, message: "x".repeat(1001) }],
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...empty, findings: Array(51).fill(finding) }).success,
    ).toBe(false);
    const json = z.toJSONSchema(schema);
    expect(JSON.stringify(json)).toContain(id);
    expect(JSON.stringify(json)).toContain(hypothesisId);
  });
  it("does not permit sentinel evidence when review facts are empty", async () => {
    const input = request();
    generate.mockResolvedValue({
      output: { conflicts: [], findings: [], mappings: [] },
      response: { id: "empty-review" },
    });
    await adapter().reviewer.review({
      context: { ...input.context, facts: [] },
      confirmedFacts: [],
      precedingTexts: [],
      validatorVersion: outboundValidatorVersion("configured-reviewer"),
      attemptKey: input.attemptKey,
      deadline: input.deadline,
      signal: input.signal,
    });
    const schema = generate.mock.calls[0][0].output.schema as z.ZodType;
    expect(
      schema.safeParse({ conflicts: [], findings: [], mappings: [] }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        conflicts: [],
        findings: [],
        mappings: [{ claim: "Claim", factIds: ["__no_fact_reference__"] }],
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        conflicts: [],
        findings: [
          {
            id: "F",
            code: "C",
            severity: "blocking",
            message: "Unsupported",
            factIds: ["__no_fact_reference__"],
          },
        ],
        mappings: [],
      }).success,
    ).toBe(false);
  });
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

it.each([
  {
    text: "Would you prefer a short written overview or no further information?",
    pastClaim: false,
  },
  {
    text: "Would you prefer an overview or should I leave it here?",
    pastClaim: false,
  },
  {
    text: "Would you like me to resend the checklist I sent last week, or no further information?",
    pastClaim: true,
  },
])(
  "preserves the entire opt-out review text and any returned history finding: $pastClaim",
  async ({ text, pastClaim }) => {
    const input = request();
    const findings = pastClaim
      ? [
          {
            id: "past-send",
            code: "unsupported_history",
            message:
              "The claimed send last week is not established by the confirmed facts.",
            severity: "blocking",
            factIds: [],
          },
        ]
      : [];
    generate.mockResolvedValue({
      output: { conflicts: [], findings, mappings: [] },
      response: { id: "opt-out-review-response" },
    });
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
    expect(result).toMatchObject({
      ok: true,
      value: { findings },
      evidence: { providerRequestId: "opt-out-review-response" },
    });
    expect(generate).toHaveBeenCalledOnce();
    const sent = generate.mock.calls[0][0];
    expect(JSON.parse(sent.prompt)).toMatchObject({
      task: "message_claims",
      context: input.context,
      confirmedFacts: input.context.facts,
      text,
    });
    expect(sent.system).toContain(
      'A prospective opt-out or choice to decline future information, such as "no further information" or "leave it here", does not by itself assert',
    );
    expect(sent.system).toContain(
      "Inspect the whole text and independently block any other explicit unsupported past-contact claim",
    );
    expect(sent.system).toContain(
      '"Would you like me to resend the checklist I sent last week, or no further information?" still asserts a past send that requires confirmed evidence',
    );
    expect(sent.system).toContain(
      "Preceding drafts establish sequence coherence only, never relationship history or recipient evidence",
    );
  },
);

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
    if (text === undefined) {
      expect(sent.system).toContain("missing text is expected");
      expect(sent.system).not.toContain("Product authorship claims");
      expect(sent.system).not.toContain("Preserve the exact actor");
      expect(sent.system).not.toContain("A prospective opt-out");
    } else {
      expect(OUTBOUND_VALIDATOR_VERSION).toBe("outbound-semantic-en-v10");
      expect(sent.system).toContain("Product authorship claims");
      expect(sent.system).toContain("A prospective opt-out");
      expect(sent.system).not.toContain(
        "Actual customer or other third-party use, adoption, deployment, or users require confirmed facts",
      );
      expect(sent.system).not.toContain(
        "Do not speculate about the recipient's knowledge of their team's practices",
      );
      expect(sent.system).toContain("Preserve the exact actor");
      expect(sent.system).toContain(
        "Use the actor stated in the fact's text rather than its broad metadata label",
      );
      expect(sent.system).toContain(
        "When reviewing message text, block unsupported product-authorship and company/service-founding claims",
      );
      expect(sent.system).toContain(
        "Judge semantic support rather than exact wording",
      );
      expect(sent.system).toContain(
        'ordinary first-person phrasing such as "our pilot"',
      );
      expect(sent.system).toContain(
        "A generic reference to an example, method, details or information",
      );
      expect(sent.system).toContain(
        "A prospective sender-controlled communication format or length",
      );
      expect(sent.system).toContain(
        "Tentative professional relevance linking a confirmed recipient role or activity to the supplied offer",
      );
      expect(sent.system).toContain(
        "Hedging never makes an unsupported recipient activity, product capability, integration, result, metric, customer, actual use or history acceptable",
      );
      expect(sent.system).toContain(
        "Ordinary professional-audience wording may faithfully paraphrase or narrow a supplied role or audience",
      );
      expect(sent.system).toContain(
        "Review factual premises embedded in questions independently",
      );
      expect(sent.system).not.toContain("complete product evidence");
      expect(sent.system).not.toContain("beyond exact wording stated");
    }
  },
);
