import { randomUUID } from "node:crypto";
import { DatasetError } from "@repo/datasets";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeLibraryHistory } from "@/modules/chat/library";
import { chatLibrary } from "./chat-library";
import { relayUsage } from "./relay-usage";

const { service, factory } = vi.hoisted(() => {
  const service = {
    workspaces: vi.fn(),
    search: vi.fn(),
    planChat: vi.fn(),
    answer: vi.fn(),
    readAnswer: vi.fn(),
    usage: vi.fn(),
  };
  return { service, factory: vi.fn(() => service) };
});
const cookies = vi.hoisted(() => new Map<string, { value: string }>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => cookies.get(name),
    set: (name: string, value: string) => cookies.set(name, { value }),
  }),
}));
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
  cookies.clear();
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
  it("shows the allowance charged for a LinkedIn question and its follow-up", async () => {
    const linkedin = randomUUID();
    service.workspaces.mockResolvedValue([
      {
        id: workspace,
        name: "X",
        has_corpus: true,
        platforms: ["x"],
        first_corpus_at: "2026-10-30T00:00:00Z",
      },
      {
        id: linkedin,
        name: "LinkedIn",
        has_corpus: true,
        platforms: ["linkedin"],
        first_corpus_at: "2026-11-06T00:00:00Z",
      },
    ]);
    const used = new Map<string, number>([
      [workspace, 35],
      [linkedin, 4],
    ]);
    const debit = (id: string) => used.set(id, (used.get(id) ?? 0) + 1);
    const plan = {
      intent: "library",
      response: "",
      query: "cloud deployment",
      purpose: "answer",
      reusePrevious: false,
    };
    const answer = {
      ...reply.answer,
      sources: reply.answer.sources.map((source) => ({
        ...source,
        platform: "linkedin" as const,
      })),
    };
    service.planChat.mockImplementation(async (_user, id) => {
      debit(id);
      return plan;
    });
    service.answer.mockImplementation(async (_user, { workspaceId }) => {
      debit(workspaceId);
      return workspaceId === linkedin ? answer : reply.answer;
    });
    service.readAnswer.mockResolvedValue(answer);
    service.usage.mockImplementation(async (_user, id) => ({
      used: used.get(id),
      limit: 250,
      remaining: 250 - (used.get(id) ?? 0),
    }));

    expect(await relayUsage("owner")).toMatchObject({
      workspaceName: "X",
      used: 35,
    });
    const question = user("What do LinkedIn posts say about cloud deployment?");
    const result = await chatLibrary.respond?.(
      "owner",
      [question],
      new AbortController().signal,
    );
    if (result?.kind !== "library") throw new Error("Expected library answer");
    expect(result.reply.workspaceId).toBe(linkedin);
    expect(await relayUsage("owner")).toMatchObject({
      workspaceName: "LinkedIn",
      used: 6,
      remaining: 244,
    });

    plan.reusePrevious = true;
    plan.purpose = "draft";
    const followUp = await chatLibrary.respond?.(
      "owner",
      [
        question,
        {
          ...previous,
          parts: [{ type: "data-library", data: result.reply }],
        },
        user("Turn that into an X post"),
      ],
      new AbortController().signal,
    );
    expect(followUp).toMatchObject({
      kind: "library",
      reply: { workspaceId: linkedin, reusedSources: true },
    });
    expect(service.readAnswer).toHaveBeenCalledWith("owner", linkedin, answer);
    expect(service.planChat.mock.calls.map(([, id]) => id)).toEqual([
      linkedin,
      linkedin,
    ]);
    expect(used.get(workspace)).toBe(35);
    expect(await relayUsage("owner")).toMatchObject({
      workspaceName: "LinkedIn",
      used: 8,
      remaining: 242,
    });

    plan.reusePrevious = false;
    plan.purpose = "answer";
    const switched = await chatLibrary.respond?.(
      "owner",
      [
        {
          ...previous,
          parts: [{ type: "data-library", data: result.reply }],
        },
        user("Find X posts about writing"),
      ],
      new AbortController().signal,
    );
    expect(switched).toMatchObject({
      kind: "library",
      reply: { workspaceId: workspace, reusedSources: false },
    });
    expect(await relayUsage("owner")).toMatchObject({
      workspaceName: "X",
      used: 37,
      remaining: 213,
    });
    expect(used.get(linkedin)).toBe(8);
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
  it("blocks reuse and redacts saved citations when secondary-library access is removed", async () => {
    const linkedin = randomUUID();
    const priorReply = {
      ...reply,
      workspaceId: linkedin,
      workspaceName: "LinkedIn",
    };
    const priorMessage: UIMessage = {
      ...previous,
      parts: [{ type: "data-library", data: priorReply }],
    };
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "cloud",
      purpose: "draft",
      reusePrevious: true,
    });
    service.readAnswer.mockRejectedValue(
      new DatasetError("NOT_FOUND", 404, "Revoked"),
    );
    await expect(
      chatLibrary.respond?.(
        "owner",
        [priorMessage, user("Make it shorter")],
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "LIBRARY_UNAVAILABLE" });
    expect(service.answer).not.toHaveBeenCalled();
    expect(service.readAnswer).not.toHaveBeenCalled();
    expect(service.planChat).not.toHaveBeenCalled();
    expect(cookies.size).toBe(0);

    const [visible] = await authorizeLibraryHistory(
      "owner",
      [priorMessage],
      chatLibrary,
    );
    expect(visible.parts).toEqual([
      {
        type: "text",
        text: "This post library answer is no longer available. Its sources or your access have changed.",
      },
    ]);
    expect(service.readAnswer).toHaveBeenCalledWith(
      "owner",
      linkedin,
      priorReply.answer,
    );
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
    // Mirror the all-terms requirement of plainto_tsquery('simple', query).
    const documents = new Map([
      [workspace, "burnout prevention"],
      [linkedin, "Lyra workload and burnout"],
    ]);
    service.search.mockImplementation(async (_user, input) => {
      const words = documents.get(input.workspaceId)?.toLowerCase().split(" ");
      const terms = input.query.toLowerCase().match(/\w+/g) as string[];
      return {
        items: terms.every((term) => words?.includes(term))
          ? [{ keywordRank: 0.8 }]
          : [],
      };
    });
    await chatLibrary.respond?.(
      "owner",
      [user("What concerns do Lyra comments raise about burnout?")],
      new AbortController().signal,
    );
    expect(
      service.search.mock.calls.every(([, input]) => input.mode === "keyword"),
    ).toBe(true);
    expect(service.planChat.mock.calls[0][1]).toBe(linkedin);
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
  it.each([
    "Turn that into an X post",
    "Turn that into a short X post",
    "Turn that into a few X replies",
    "Adapt that as a Twitter thread",
    "Rewrite that as an X comment",
    "Turn that into a tweet",
    "Could you rewrite this as a concise X post?",
  ])(
    "keeps LinkedIn citations when the draft destination is X: %s",
    async (prompt) => {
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
          user(prompt),
        ],
        new AbortController().signal,
      );
      expect(service.planChat.mock.calls[0][1]).toBe(linkedin);
      expect(service.readAnswer).toHaveBeenCalledWith(
        "owner",
        linkedin,
        priorReply.answer,
      );
      expect(service.answer.mock.calls[0][1]).toMatchObject({
        workspaceId: linkedin,
        platform: "linkedin",
        mode: "keyword",
      });
      expect(service.search).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["Turn that into a how-to LinkedIn post", true],
    ["Rewrite that for executives", true],
    ["Turn that into a short LinkedIn post.\nKeep the Amazon example.", true],
    ["Could you expand on the Amazon point?", true],
    ["Please tell me more about that Amazon example", true],
    ["Could you expand on that using posts from LinkedIn?", false],
    ["How do founders write LinkedIn posts?", false],
    ["Draft a summary of LinkedIn posts", false],
    ["Write replies to LinkedIn posts", false],
    ["Write captions for LinkedIn posts", false],
    ["Write an X post about LinkedIn posts", false],
  ] as const)(
    "distinguishes follow-ups from source switches: %s",
    async (prompt, reuse) => {
      const linkedin = randomUUID();
      service.workspaces.mockResolvedValue([
        { id: workspace, name: "X", has_corpus: true },
        {
          id: linkedin,
          name: "LinkedIn",
          has_corpus: true,
          topics: ["amazon", "executives"],
        },
      ]);
      service.planChat.mockResolvedValue({
        intent: "library",
        response: "",
        query: "founders",
        purpose: "answer",
        reusePrevious: true,
      });
      const result = await chatLibrary.respond?.(
        "owner",
        [previous, user(prompt)],
        new AbortController().signal,
      );
      const expected = reuse ? workspace : linkedin;
      expect(result).toMatchObject({
        kind: "library",
        reply: { workspaceId: expected, reusedSources: reuse },
      });
      expect(service.planChat.mock.calls[0][1]).toBe(expected);
      expect(service.answer.mock.calls[0][1].workspaceId).toBe(expected);
      expect(service.readAnswer).toHaveBeenCalledTimes(reuse ? 1 : 0);
    },
  );

  it.each([
    ["Find LinkedIn posts about brands using X", "linkedin"],
    ["Find X posts about brands using LinkedIn", "x"],
    ["Find LinkedIn posts about advice from X-ray technicians", "linkedin"],
    ["Expand on that using X posts", "x"],
    ["Expand on that using X replies", "x"],
    ["Turn that into X replies using LinkedIn posts", "linkedin"],
    ["What do users of X think about Amazon?", "x"],
    ["What do users of LinkedIn think about X posts?", "linkedin"],
    ["Expand on that using LinkedIn posts", "linkedin"],
    ["According to X-ray technicians, how useful is Amazon?", "linkedin"],
  ] as const)(
    "routes by source before topic in %s",
    async (prompt, platform) => {
      const linkedin = randomUUID();
      service.workspaces.mockResolvedValue([
        { id: workspace, name: "X", has_corpus: true },
        {
          id: linkedin,
          name: "LinkedIn",
          has_corpus: true,
          topics: ["amazon"],
        },
      ]);
      await chatLibrary.respond?.(
        "owner",
        [previous, user(prompt)],
        new AbortController().signal,
      );
      const workspaceId = platform === "x" ? workspace : linkedin;
      expect(service.planChat.mock.calls[0][1]).toBe(workspaceId);
      expect(service.answer.mock.calls[0][1]).toMatchObject({
        workspaceId,
        platform,
      });
    },
  );

  it("routes a fresh topic after a demonstrative to its matching library", async () => {
    const linkedin = randomUUID();
    service.workspaces.mockResolvedValue([
      { id: workspace, name: "X", has_corpus: true },
      { id: linkedin, name: "LinkedIn", has_corpus: true, topics: ["amazon"] },
    ]);
    await chatLibrary.respond?.(
      "owner",
      [previous, user("Explain this week’s Amazon layoffs")],
      new AbortController().signal,
    );
    expect(service.planChat.mock.calls[0][1]).toBe(linkedin);
    expect(service.answer.mock.calls[0][1].workspaceId).toBe(linkedin);
    expect(service.readAnswer).not.toHaveBeenCalled();
  });

  it.each([
    "What is LinkedIn?",
    "Translate ‘She said LinkedIn is hiring’ into French",
  ])("allows a general turn with no platform corpus: %s", async (prompt) => {
    service.planChat.mockResolvedValue({
      intent: "general",
      response: "A professional network.",
      reusePrevious: false,
    });
    await expect(
      chatLibrary.respond?.(
        "owner",
        [user(prompt)],
        new AbortController().signal,
      ),
    ).resolves.toEqual({ kind: "general", text: "A professional network." });
    expect(service.planChat.mock.calls[0][1]).toBe(workspace);
    expect(service.answer).not.toHaveBeenCalled();
  });

  it("never retrieves from X for a bare LinkedIn mention", async () => {
    await expect(
      chatLibrary.respond?.(
        "owner",
        [user("What is LinkedIn?")],
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "LIBRARY_UNAVAILABLE" });
    expect(service.planChat).toHaveBeenCalledOnce();
    expect(service.answer).not.toHaveBeenCalled();
  });

  it.each([
    "/posts from LinkedIn",
    "Search LinkedIn posts",
    "/posts LinkedIn",
    "According to LinkedIn users, why did Amazon cut jobs?",
    "What do LinkedIn users think of Amazon?",
    "What are users of LinkedIn saying about Amazon?",
    "What did the authors on LinkedIn say?",
    "What are people saying about Amazon on LinkedIn?",
    "Find examples from the LinkedIn library",
  ])(
    "does not charge the primary library for a missing explicit source: %s",
    async (prompt) => {
      await expect(
        chatLibrary.respond?.(
          "owner",
          [user(prompt)],
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "LIBRARY_UNAVAILABLE" });
      expect(service.planChat).not.toHaveBeenCalled();
      expect(service.answer).not.toHaveBeenCalled();
      expect(cookies.size).toBe(0);
    },
  );

  it("does not silently replace planner-requested citations with a different library", async () => {
    const linkedin = randomUUID();
    service.workspaces.mockResolvedValue([
      { id: workspace, name: "X", has_corpus: true },
      { id: linkedin, name: "LinkedIn", has_corpus: true, topics: ["amazon"] },
    ]);
    service.planChat.mockResolvedValue({
      intent: "library",
      response: "",
      query: "Amazon",
      purpose: "answer",
      reusePrevious: true,
    });
    await expect(
      chatLibrary.respond?.(
        "owner",
        [previous, user("Why was Amazon the example?")],
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "LIBRARY_UNAVAILABLE" });
    expect(service.answer).not.toHaveBeenCalled();
    expect(service.readAnswer).not.toHaveBeenCalled();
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
