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
    expect(body).toContain("Relay couldn't respond");
    expect(body).not.toContain("private upstream details");
    expect(finish.mock.calls[0][3]).toEqual([message]);
  });
});
