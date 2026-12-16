import { randomUUID } from "node:crypto";
import { DatasetError } from "@repo/datasets";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatLibrary } from "./chat-library";

const { service, factory } = vi.hoisted(() => {
  const service = {
    workspaces: vi.fn(),
    search: vi.fn(),
    planChat: vi.fn(),
    answer: vi.fn(),
    readAnswer: vi.fn(),
  };
  return { service, factory: vi.fn(() => service) };
});
vi.mock("./dataset-composition", () => ({ datasetService: factory }));
const workspace = randomUUID();
const reply = {
  workspaceId: workspace,
  workspaceName: "X post library",
  purpose: "answer" as const,
  answer: {
    status: "answered" as const,
    statements: [
      { text: "Chris describes an easy cloud deployment.", sourceIds: ["S1"] },
    ],
    sources: [
      {
        sourceId: "S1",
        postId: randomUUID(),
        revisionId: randomUUID(),
        platform: "x" as const,
        author: "Chris Yoo",
        body: "Private source excerpt",
        truncated: false,
      },
    ],
    model: "small",
    promptVersion: "v2",
    usage: null,
  },
};
const user = (text: string): UIMessage => ({
  id: randomUUID(),
  role: "user",
  parts: [{ type: "text", text }],
});
const previous: UIMessage = {
  id: randomUUID(),
  role: "assistant",
  parts: [{ type: "data-library", data: reply }],
};
beforeEach(() => {
  vi.clearAllMocks();
  factory.mockImplementation(() => service);
  service.workspaces.mockResolvedValue([
    { id: workspace, name: "X post library", has_corpus: true },
  ]);
  service.planChat.mockResolvedValue({
    intent: "library",
    response: "",
    query: "Chris Yoo cloud deployment",
    purpose: "answer",
    reusePrevious: false,
  });
  service.search.mockResolvedValue({ items: [] });
  service.answer.mockResolvedValue(reply.answer);
  service.readAnswer.mockResolvedValue(reply.answer);
});
describe("automatic contextual library", () => {
  it("keeps retrieval on the original admitted library when another sorts first", async () => {
    service.workspaces.mockResolvedValue([
      {
        id: randomUUID(),
        name: "LinkedIn",
        has_corpus: true,
        first_corpus_at: "2026-11-04T13:25:00Z",
      },
      {
        id: workspace,
        name: "X",
        has_corpus: true,
        first_corpus_at: "2026-10-30T10:08:00Z",
      },
    ]);
    await chatLibrary.respond?.(
      "owner",
      [user("What does Chris say about cloud deployment?")],
      new AbortController().signal,
    );
    expect(service.answer).toHaveBeenCalledWith(
      "owner",
      expect.objectContaining({ workspaceId: workspace }),
      expect.any(AbortSignal),
      expect.any(Object),
    );
  });
  it("routes source-specific questions without requiring keywords or a composer toggle", async () => {
    const result = await chatLibrary.respond?.(
      "owner",
      [user("What does Chris Yoo say about cloud deployment?")],
      new AbortController().signal,
    );
    expect(result?.kind).toBe("library");
    expect(service.answer).toHaveBeenCalledWith(
      "owner",
      expect.objectContaining({
        question: "What does Chris Yoo say about cloud deployment?",
        mode: "hybrid",
      }),
      expect.any(AbortSignal),
      expect.objectContaining({
        preferKeywords: true,
        query: "Chris Yoo cloud deployment",
      }),
    );
  });
  it("resolves a draft follow-up using reauthorized references and prior answer context", async () => {
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "cloud deployment",
      purpose: "draft",
      reusePrevious: true,
    });
    const result = await chatLibrary.respond?.(
      "owner",
      [
        user("What does Chris say about cloud deployment?"),
        previous,
        user("Turn that into a short X post"),
      ],
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "library",
      reply: { purpose: "draft", reusedSources: true },
    });
    expect(service.readAnswer).toHaveBeenCalledWith(
      "owner",
      workspace,
      reply.answer,
    );
    expect(service.answer.mock.calls[0][3]).toMatchObject({
      references: [
        {
          postId: reply.answer.sources[0].postId,
          revisionId: reply.answer.sources[0].revisionId,
        },
      ],
      context: { purpose: "draft" },
    });
    expect(service.answer.mock.calls[0][3].context.conversation).toContain(
      "Chris describes an easy cloud deployment",
    );
    const planner = service.planChat.mock.calls[0][2];
    expect(planner).not.toContain("Private source excerpt");
    expect(planner).not.toContain("Chris describes an easy cloud deployment");
    expect(service.answer.mock.calls[0][1].mode).toBe("keyword");
  });
  it("does not synthesize from revoked prior sources", async () => {
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "cloud",
      purpose: "draft",
      reusePrevious: true,
    });
    service.readAnswer.mockRejectedValue(new Error("revoked"));
    await expect(
      chatLibrary.respond?.(
        "owner",
        [previous, user("Make it shorter")],
        new AbortController().signal,
      ),
    ).rejects.toThrow("revoked");
    expect(service.answer).not.toHaveBeenCalled();
  });
  it("answers unrelated turns without retrieval or a second model call", async () => {
    service.planChat.mockResolvedValue({
      intent: "general",
      response: "Hello!",
      query: "",
      purpose: "answer",
      reusePrevious: false,
    });
    expect(
      await chatLibrary.respond?.(
        "owner",
        [previous, user("Hello")],
        new AbortController().signal,
      ),
    ).toEqual({ kind: "general", text: "Hello!" });
    expect(service.answer).not.toHaveBeenCalled();
    expect(service.readAnswer).not.toHaveBeenCalled();
  });
  it("retrieves new sources for a topic switch without copying previous answer content", async () => {
    await chatLibrary.respond?.(
      "owner",
      [previous, user("Find other posts about pricing")],
      new AbortController().signal,
    );
    expect(service.readAnswer).not.toHaveBeenCalled();
    expect(service.answer.mock.calls[0][3].references).toBeUndefined();
    expect(
      service.answer.mock.calls[0][3].context.conversation,
    ).toBeUndefined();
  });
  it("routes imported-company questions to LinkedIn instead of the first X library", async () => {
    const linkedin = randomUUID();
    service.workspaces.mockResolvedValue([
      {
        id: workspace,
        name: "X post library",
        has_corpus: true,
        platforms: ["x"],
      },
      {
        id: linkedin,
        name: "LinkedIn post library",
        has_corpus: true,
        platforms: ["linkedin"],
      },
    ]);
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "Lyra burnout",
      purpose: "answer",
      reusePrevious: false,
    });
    service.search.mockImplementation(async (_user, input) => ({
      items: input.workspaceId === linkedin ? [{ keywordRank: 0.8 }] : [],
    }));
    await chatLibrary.respond?.(
      "owner",
      [user("What concerns do Lyra comments raise about burnout?")],
      new AbortController().signal,
    );
    expect(service.answer.mock.calls[0][1]).toMatchObject({
      workspaceId: linkedin,
      platform: "linkedin",
    });
  });
  it("routes company topics to LinkedIn when the full query has no exact keyword hit", async () => {
    const linkedin = randomUUID();
    service.workspaces.mockResolvedValue([
      {
        id: workspace,
        name: "X post library",
        has_corpus: true,
        platforms: ["x"],
        first_corpus_at: "2026-10-30T00:00:00Z",
      },
      {
        id: linkedin,
        name: "LinkedIn post library",
        has_corpus: true,
        platforms: ["linkedin"],
        topics: ["amazon"],
        first_corpus_at: "2026-11-06T00:00:00Z",
      },
    ]);
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "Amazon layoffs sentiment",
      purpose: "answer",
      reusePrevious: false,
    });
    await chatLibrary.respond?.(
      "owner",
      [user("What concerns do comments on Amazon posts raise?")],
      new AbortController().signal,
    );
    expect(service.answer.mock.calls[0][1]).toMatchObject({
      workspaceId: linkedin,
      platform: "linkedin",
    });
  });
  it("keeps LinkedIn citations for follow-ups even when the requested draft is an X post", async () => {
    const linkedin = randomUUID();
    const priorReply = {
      ...reply,
      workspaceId: linkedin,
      workspaceName: "LinkedIn post library",
      answer: {
        ...reply.answer,
        sources: reply.answer.sources.map((s) => ({
          ...s,
          platform: "linkedin" as const,
        })),
      },
    };
    service.workspaces.mockResolvedValue([
      {
        id: workspace,
        name: "X post library",
        has_corpus: true,
        platforms: ["x"],
      },
      {
        id: linkedin,
        name: "LinkedIn post library",
        has_corpus: true,
        platforms: ["linkedin"],
      },
    ]);
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "burnout",
      purpose: "draft",
      reusePrevious: true,
    });
    service.readAnswer.mockResolvedValue(priorReply.answer);
    await chatLibrary.respond?.(
      "owner",
      [
        {
          id: randomUUID(),
          role: "assistant",
          parts: [{ type: "data-library", data: priorReply }],
        },
        user("Turn that into an X post"),
      ],
      new AbortController().signal,
    );
    expect(service.answer.mock.calls[0][1]).toMatchObject({
      workspaceId: linkedin,
      platform: "linkedin",
      mode: "keyword",
    });
    expect(service.search).not.toHaveBeenCalled();
  });
  it("falls back to ordinary chat when no authorized corpus exists or datasets are disabled", async () => {
    service.workspaces.mockResolvedValue([]);
    expect(
      await chatLibrary.respond?.(
        "owner",
        [user("Hello")],
        new AbortController().signal,
      ),
    ).toBeUndefined();
    expect(service.planChat).not.toHaveBeenCalled();
    factory.mockImplementation(() => {
      throw new DatasetError("DATASETS_DISABLED", 503, "disabled");
    });
    expect(
      await chatLibrary.respond?.(
        "owner",
        [user("Hello")],
        new AbortController().signal,
      ),
    ).toBeUndefined();
  });
});
