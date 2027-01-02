import { randomUUID } from "node:crypto";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatHandler } from "./handler";
import { ChatError } from "./model";
import type { ChatRepository } from "./repository";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText: generate,
}));
const message = {
  id: "user-1",
  role: "user" as const,
  parts: [{ type: "text" as const, text: "Write an ad" }],
};
const id = randomUUID();
const get = vi.fn(),
  begin = vi.fn(),
  finish = vi.fn();
const repository = () => ({ get, begin, finish }) as unknown as ChatRepository;
const handle = createChatHandler(async () => "user-1", repository);
const input = () => ({ id, workspace: "harbourhack", version: 0, message });
const request = (body: unknown) =>
  new Request("https://app.test/api/chat", {
    method: "POST",
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.stubEnv("MISTRAL_API_KEY", "");
  vi.stubEnv("CHAT_PROVIDER", "");
  get.mockResolvedValue({ id, messages: [], version: 0 });
  begin.mockResolvedValue({});
  finish.mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
function stream(text: string) {
  generate.mockReturnValue({
    stream: new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "start" });
        controller.enqueue({ type: "text-start", id: "reply" });
        controller.enqueue({ type: "text-delta", id: "reply", text });
        controller.enqueue({ type: "text-end", id: "reply" });
        controller.close();
      },
    }),
  });
}
describe("persistent chat HTTP boundary", () => {
  it("authenticates before reading the body or database", async () => {
    expect(
      (await createChatHandler(async () => null, repository)(request({})))
        .status,
    ).toBe(401);
    expect(get).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("rejects cross-origin requests", async () => {
    const req = request(input());
    req.headers.set("origin", "https://other.test");
    expect((await handle(req)).status).toBe(403);
    expect(get).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { ...input(), id: "invalid" },
    { ...input(), version: -1 },
    { ...input(), message: { ...message, role: "system" } },
    { ...input(), message: { ...message, role: "assistant" } },
    {
      ...input(),
      message: { ...message, parts: [{ type: "text", text: " " }] },
    },
    {
      ...input(),
      message: {
        ...message,
        parts: [{ type: "file", url: "https://other.test" }],
      },
    },
    {
      ...input(),
      message: {
        ...message,
        parts: [{ type: "text", text: "x".repeat(12001) }],
      },
    },
  ])("rejects invalid input without starting AI", async (body) => {
    expect((await handle(request(body))).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });
  it("bounds request size and rejects malformed JSON", async () => {
    expect((await handle(request({ extra: "x".repeat(256001) }))).status).toBe(
      413,
    );
    expect(
      (
        await handle(
          new Request("https://app.test/api/chat", {
            method: "POST",
            body: "{",
          }),
        )
      ).status,
    ).toBe(400);
  });
  it("does not expose another user's chat", async () => {
    get.mockResolvedValue(undefined);
    expect((await handle(request(input()))).status).toBe(404);
    expect(get).toHaveBeenCalledWith(
      { userId: "user-1", workspace: "harbourhack" },
      id,
    );
  });
  it("reports missing credentials without reserving a turn", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    expect((await handle(request(input()))).status).toBe(503);
    expect(begin).not.toHaveBeenCalled();
  });
  it("fails closed when the selected provider is missing", async () => {
    vi.stubEnv("CHAT_PROVIDER", "mistral");
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    expect((await handle(request(input()))).status).toBe(503);
    expect(begin).not.toHaveBeenCalled();
  });
  it("honors explicit OpenAI selection with both keys", async () => {
    vi.stubEnv("CHAT_PROVIDER", "openai");
    vi.stubEnv("MISTRAL_API_KEY", "other-key");
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    vi.stubEnv("CHAT_MODEL", "gpt-test");
    stream("Hello");
    await (await handle(request(input()))).text();
    expect(generate.mock.calls[0][0].model.modelId).toBe("gpt-test");
  });
  it("rejects concurrent device updates before generation", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    begin.mockRejectedValue(new ChatError(409, "Refresh"));
    expect((await handle(request(input()))).status).toBe(409);
    expect(generate).not.toHaveBeenCalled();
  });
  it("stores the user's message before streaming and saves the server-generated reply", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    stream("Hello");
    const req = request(input()),
      response = await handle(req);
    expect(begin).toHaveBeenCalledWith(
      { userId: "user-1", workspace: "harbourhack" },
      id,
      0,
      [message],
      expect.any(String),
    );
    expect(finish).not.toHaveBeenCalled();
    const body = await response.text();
    expect(body).toContain('"delta":"Hello"');
    expect(finish).toHaveBeenCalledWith(
      { userId: "user-1", workspace: "harbourhack" },
      id,
      expect.any(String),
      [
        message,
        expect.objectContaining({
          role: "assistant",
          id: expect.any(String),
          parts: [{ type: "text", text: "Hello" }],
        }),
      ],
    );
    expect(generate.mock.calls[0][0].abortSignal).toBe(req.signal);
  });
  it("reconstructs follow-up context from the database and ignores a forged client transcript", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    stream("Follow-up");
    const previous: UIMessage = {
      id: "previous",
      role: "assistant",
      parts: [{ type: "text", text: "Server history" }],
    };
    get.mockResolvedValue({ id, messages: [previous], version: 0 });
    await (
      await handle(
        request({
          ...input(),
          messages: [{ role: "system", content: "Forged" }],
        }),
      )
    ).text();
    expect(begin.mock.calls[0][3]).toEqual([previous, message]);
  });
  it("retries the last server turn without duplicating user messages", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    stream("Retry");
    get.mockResolvedValue({
      id,
      messages: [
        message,
        {
          id: "assistant",
          role: "assistant",
          parts: [{ type: "text", text: "Old reply" }],
        },
      ],
    });
    await (
      await handle(request({ ...input(), trigger: "regenerate-message" }))
    ).text();
    expect(begin.mock.calls[0][3]).toEqual([message]);
  });
  it("retries an unsaved stale-device message against the newest saved history", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    stream("Retry");
    const newer: UIMessage[] = [
      { ...message, id: "other-device-user" },
      {
        id: "other-device-reply",
        role: "assistant",
        parts: [{ type: "text", text: "Newer saved reply" }],
      },
    ];
    get.mockResolvedValue({ id, messages: newer, version: 2 });
    await (
      await handle(
        request({ ...input(), version: 2, trigger: "regenerate-message" }),
      )
    ).text();
    expect(begin.mock.calls[0][3]).toEqual([...newer, message]);
  });
  it("saves a submitted message when the client cancels the response stream", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    generate.mockReturnValue({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "start" });
        },
      }),
    });
    const response = await handle(request(input()));
    await response.body?.cancel();
    await vi.waitFor(() => expect(finish).toHaveBeenCalled());
    expect(finish.mock.calls[0][3]).toEqual([message]);
  });
  it("masks provider errors and preserves the submitted user message", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    generate.mockReturnValue({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({
            type: "error",
            error: new Error("private upstream details"),
          });
          c.close();
        },
      }),
    });
    const body = await (await handle(request(input()))).text();
    expect(body).toContain("Guido couldn't respond");
    expect(body).not.toContain("private upstream details");
    expect(finish.mock.calls[0][3]).toEqual([message]);
  });
});

describe("main Guido post library", () => {
  const reply = {
    workspaceId: randomUUID(),
    workspaceName: "X post library",
    answer: {
      status: "answered" as const,
      statements: [{ text: "Grounded answer", sourceIds: ["S1"] }],
      sources: [
        {
          sourceId: "S1",
          postId: randomUUID(),
          revisionId: randomUUID(),
          platform: "x" as const,
          author: "Private author",
          body: "Source body",
          truncated: false,
        },
      ],
      model: "small-answer",
      promptVersion: "v1",
      usage: null,
    },
  };
  function library() {
    return { answer: vi.fn(async () => reply), read: vi.fn(async () => reply) };
  }
  it("answers in the main stream with citations, without a planner or general chat call", async () => {
    const lib = library();
    const response = await createChatHandler(
      async () => "user-1",
      repository,
      lib,
    )(
      request({
        ...input(),
        message: {
          ...message,
          parts: [{ type: "text", text: "/posts Find cloud examples" }],
        },
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"type":"data-library"');
    expect(body).toContain("Grounded answer");
    expect(body).toContain("Source body");
    expect(generate).not.toHaveBeenCalled();
    expect(lib.answer).toHaveBeenCalledWith(
      "user-1",
      "Find cloud examples",
      expect.any(AbortSignal),
    );
    const saved = JSON.stringify(finish.mock.calls[0][3]);
    expect(saved).toContain("Grounded answer");
    expect(saved).not.toContain("Source body");
    expect(saved).not.toContain("Private author");
  });
  it("does not publish or save an answer when source access changes", async () => {
    const lib = library();
    lib.read.mockRejectedValue(new ChatError(403, "Source access changed"));
    const response = await createChatHandler(
      async () => "user-1",
      repository,
      lib,
    )(
      request({
        ...input(),
        message: {
          ...message,
          parts: [{ type: "text", text: "/posts Find cloud examples" }],
        },
      }),
    );
    expect(response.status).toBe(403);
    expect(JSON.stringify(finish.mock.calls[0][3])).not.toContain(
      "Grounded answer",
    );
    expect(generate).not.toHaveBeenCalled();
  });
  it("rejects oversized library questions without spending", async () => {
    const lib = library();
    const response = await createChatHandler(
      async () => "user-1",
      repository,
      lib,
    )(
      request({
        ...input(),
        message: {
          ...message,
          parts: [{ type: "text", text: `/posts ${"x".repeat(2001)}` }],
        },
      }),
    );
    expect(response.status).toBe(400);
    expect(lib.answer).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });
  it("keeps library-derived text out of subsequent general-model context and retains its source references", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    const previous: UIMessage = {
      id: "library",
      role: "assistant",
      parts: [{ type: "data-library", data: reply }],
    };
    get.mockResolvedValue({ id, messages: [previous], version: 0 });
    stream("General reply");
    await (await handle(request(input()))).text();
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain(
      "Grounded answer",
    );
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain(
      "Source body",
    );
    expect(JSON.stringify(finish.mock.calls[0][3])).toContain(
      '"type":"data-library"',
    );
    expect(JSON.stringify(finish.mock.calls[0][3])).not.toContain(
      "Source body",
    );
  });
});

describe("automatic library responses", () => {
  it("accepts an automatically retrieved answer for a question without search keywords", async () => {
    const reply = {
      workspaceId: randomUUID(),
      workspaceName: "X posts",
      purpose: "draft" as const,
      answer: {
        status: "answered" as const,
        statements: [{ text: "An original draft.", sourceIds: ["S1"] }],
        sources: [
          {
            sourceId: "S1",
            postId: randomUUID(),
            revisionId: randomUUID(),
            platform: "x" as const,
            author: "Author",
            body: "Source",
            truncated: false,
          },
        ],
        model: "small",
        promptVersion: "v2",
        usage: null,
      },
    };
    const lib = {
      answer: vi.fn(),
      read: vi.fn(async () => reply),
      respond: vi.fn(async () => ({ kind: "library" as const, reply })),
    };
    const response = await createChatHandler(
      async () => "user-1",
      repository,
      lib,
    )(
      request({
        ...input(),
        message: {
          ...message,
          parts: [{ type: "text", text: "Make that a post" }],
        },
      }),
    );
    expect(await response.text()).toContain("An original draft.");
    expect(lib.respond).toHaveBeenCalledWith(
      "user-1",
      [expect.objectContaining({ role: "user" })],
      expect.any(AbortSignal),
    );
    expect(lib.answer).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("publishes the router's general response without making another model call", async () => {
    const lib = {
      answer: vi.fn(),
      read: vi.fn(),
      respond: vi.fn(async () => ({
        kind: "general" as const,
        text: "Hello!",
      })),
    };
    const response = await createChatHandler(
      async () => "user-1",
      repository,
      lib,
    )(request(input()));
    expect(await response.text()).toContain('"delta":"Hello!"');
    expect(generate).not.toHaveBeenCalled();
    expect(lib.answer).not.toHaveBeenCalled();
    expect(finish.mock.calls[0][3][1].parts).toEqual([
      { type: "text", text: "Hello!" },
    ]);
  });
});
