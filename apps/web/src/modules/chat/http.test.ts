import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createHistoryHandler } from "./http";
import type { ChatRepository } from "./repository";

describe("chat history API", () => {
  it("requires a user before constructing the repository", async () => {
    const repository = vi.fn();
    const response = await createHistoryHandler({
      user: async () => null,
      repository,
    })(new Request("https://app.test/api/chats?workspace=harbourhack"));
    expect(response.status).toBe(401);
    expect(repository).not.toHaveBeenCalled();
  });
  it("scopes lists to the authenticated owner and workspace and disables caching", async () => {
    const list = vi.fn(async () => []);
    const handle = createHistoryHandler({
      user: async () => "owner",
      repository: () => ({ list }) as unknown as ChatRepository,
    });
    const response = await handle(
      new Request(
        "https://app.test/api/chats?workspace=harbourhack&userId=other",
      ),
    );
    expect(list).toHaveBeenCalledWith({
      userId: "owner",
      workspace: "harbourhack",
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("does not allow imported chats to choose another owner", async () => {
    const create = vi.fn(async () => ({}));
    const handle = createHistoryHandler({
      user: async () => "owner",
      repository: () => ({ create }) as unknown as ChatRepository,
    });
    const response = await handle(
      new Request("https://app.test/api/chats", {
        method: "POST",
        body: JSON.stringify({
          id: randomUUID(),
          workspace: "harbourhack",
          title: "Imported",
          ownerId: "other",
          messages: [],
        }),
      }),
    );
    expect(response.status).toBe(201);
    expect(create.mock.calls[0]).toEqual([
      { userId: "owner", workspace: "harbourhack" },
      expect.not.objectContaining({ ownerId: expect.anything() }),
    ]);
  });
  it("masks database failures", async () => {
    const handle = createHistoryHandler({
      user: async () => "owner",
      repository: () => {
        throw Error("private database host");
      },
    });
    const response = await handle(
      new Request("https://app.test/api/chats?workspace=harbourhack"),
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private database host");
  });
});

describe("library history authorization across reads and create retries", () => {
  it.each(["GET", "POST"])(
    "redacts revoked content on %s, including an existing create ID",
    async (method) => {
      const id = randomUUID();
      const saved = {
        id,
        messages: [
          {
            id: "answer",
            role: "assistant",
            parts: [
              {
                type: "data-library",
                data: {
                  workspaceId: randomUUID(),
                  answer: {
                    sources: [],
                    statements: [{ text: "revoked answer" }],
                  },
                },
              },
            ],
          },
        ],
      };
      const read = vi.fn().mockRejectedValue(new Error("source revoked"));
      const repository = () =>
        ({
          get: vi.fn(async () => saved),
          create: vi.fn(async () => saved),
        }) as unknown as ChatRepository;
      const handler = createHistoryHandler({
        user: async () => "owner",
        repository,
        library: { answer: vi.fn(), read },
      });
      const req =
        method === "GET"
          ? new Request(
              "https://app.test/api/chats/" + id + "?workspace=harbourhack",
            )
          : new Request("https://app.test/api/chats", {
              method,
              body: JSON.stringify({
                id,
                workspace: "harbourhack",
                title: "retry",
                messages: [],
              }),
            });
      const response = await handler(req, method === "GET" ? id : undefined);
      expect(response.status).toBe(method === "GET" ? 200 : 201);
      const body = await response.text();
      expect(body).not.toContain("revoked answer");
      expect(body).toContain("no longer available");
    },
  );
});
