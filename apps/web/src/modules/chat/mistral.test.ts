import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatHandler } from "./handler";
import type { ChatRepository } from "./repository";

const finish = vi.fn();
const handle = createChatHandler(
  async () => "user",
  () =>
    ({
      get: async () => ({ messages: [] }),
      begin: async () => {},
      finish,
    }) as unknown as ChatRepository,
);
const submit = () =>
  handle(
    new Request("https://app.test/api/chat", {
      method: "POST",
      body: JSON.stringify({
        id: randomUUID(),
        workspace: "test",
        version: 0,
        message: {
          id: "q",
          role: "user",
          parts: [{ type: "text", text: "Hello" }],
        },
      }),
    }),
  );

beforeEach(() => {
  vi.stubEnv("MISTRAL_API_KEY", "test-mistral");
  vi.stubEnv("MISTRAL_CHAT_MODEL", "");
  vi.stubEnv("CHAT_PROVIDER", "");
  vi.stubEnv("OPENAI_API_KEY", "test-openai");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("streams Mistral through the real SDK and persists the assistant turn", async () => {
  const chunk = {
    id: "reply",
    model: "mistral-small-2603",
    created: 1,
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: "Welcome" },
        finish_reason: "stop",
      },
    ],
  };
  const send = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      }),
  );
  vi.stubGlobal("fetch", send);
  const body = await (await submit()).text();
  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0];
  expect(String(url)).toBe("https://api.mistral.ai/v1/chat/completions");
  expect(new Headers(init.headers).get("authorization")).toBe(
    "Bearer test-mistral",
  );
  expect(JSON.parse(String(init.body))).toMatchObject({
    model: "mistral-small-2603",
    stream: true,
    max_tokens: 3000,
  });
  expect(body).toContain('"delta":"Welcome"');
  expect(finish.mock.calls[0][3][1].parts).toEqual([
    { type: "text", text: "Welcome" },
  ]);
});

it.each(["", "test-openai"])(
  "stops at Mistral on rejection and hides provider errors (OpenAI key %s)",
  async (key) => {
    vi.stubEnv("OPENAI_API_KEY", key);
    vi.stubEnv("MISTRAL_CHAT_MODEL", "mistral-custom");
    const send = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response('{"message":"private provider details"}', { status: 429 }),
    );
    vi.stubGlobal("fetch", send);
    const body = await (await submit()).text();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0][1].body)).model).toBe(
      "mistral-custom",
    );
    expect(body).toContain("Guido couldn't respond");
    expect(body).not.toContain("private provider details");
  },
);
