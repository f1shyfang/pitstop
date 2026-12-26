// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatHandler } from "@/modules/chat/handler";
import { createHistoryHandler } from "@/modules/chat/http";
import type { LibraryReply } from "@/modules/chat/library";
import type { SavedChat } from "@/modules/chat/model";
import type { ChatRepository } from "@/modules/chat/repository";
import { ChatThread, Composer } from "./chat";

const { identity } = vi.hoisted(() => ({
  identity: { user: { id: "owner" }, isLoaded: true },
}));
vi.mock("@clerk/nextjs", () => ({ useUser: () => identity }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./ui", () => ({
  GuidoAvatar: () => null,
  useStored: () => ["fallback"],
  Icon: () => null,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Button: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick: () => void;
  }) => (
    <button onClick={onClick} type="button">
      {children}
    </button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("main Guido library stream", () => {
  it("polls status for unchanged plain chats and reloads history when another device saves", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    let saved: SavedChat = {
      id: crypto.randomUUID(),
      title: "Plain chat",
      updatedAt: Date.now(),
      version: 1,
      busy: false,
      messages: [
        {
          id: "first",
          role: "assistant",
          parts: [{ type: "text", text: "Original saved response" }],
        },
      ],
    };
    const get = vi.fn(async () => saved);
    const status = vi.fn(async () => ({
      version: saved.version,
      busy: saved.busy,
    }));
    const history = createHistoryHandler({
      user: async () => "owner",
      repository: () => ({ get, status }) as unknown as ChatRepository,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, options?: RequestInit) =>
        history(new Request(`https://app.test${input}`, options), saved.id),
      ),
    );
    render(<ChatThread id={saved.id} workspace="harbourhack" />);
    await screen.findByText("Original saved response");
    await act(async () => {});
    fireEvent.focus(window);
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledTimes(1);
    saved = {
      ...saved,
      version: 2,
      messages: [
        {
          id: "second",
          role: "assistant",
          parts: [{ type: "text", text: "Response saved on another device" }],
        },
      ],
    };
    fireEvent.focus(window);
    await screen.findByText("Response saved on another device");
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("recovers initially redacted library history without a chat version change", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const reply: LibraryReply = {
      workspaceId: crypto.randomUUID(),
      workspaceName: "Library",
      answer: {
        status: "answered",
        statements: [{ text: "Library access recovered", sourceIds: [] }],
        sources: [],
        model: "fixture",
        promptVersion: "v1",
        usage: null,
      },
    };
    const saved: SavedChat = {
      id: crypto.randomUUID(),
      title: "Library",
      version: 1,
      updatedAt: Date.now(),
      busy: false,
      messages: [
        {
          id: "answer",
          role: "assistant",
          parts: [{ type: "data-library", data: reply }],
        },
      ],
    };
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValue(reply);
    const history = createHistoryHandler({
      user: async () => "owner",
      repository: () =>
        ({
          get: async () => saved,
          status: async () => ({ version: 1, busy: false, hasLibrary: true }),
        }) as unknown as ChatRepository,
      library: { read } as never,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, options?: RequestInit) =>
        history(new Request(`https://app.test${input}`, options), saved.id),
      ),
    );
    render(<ChatThread id={saved.id} workspace="harbourhack" />);
    await screen.findByText(
      "This post library answer is no longer available. Its sources or your access have changed.",
    );
    // Let the loaded chat install its focus listener before simulating focus.
    await act(async () => {});
    fireEvent.focus(window);
    await screen.findByText("Library access recovered");
    expect(read).toHaveBeenCalledTimes(2);
    expect(saved.version).toBe(1);
  });
  it("automatically retrieves, drafts a follow-up with citations and restores both turns after reload", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    let saved: SavedChat = {
      id: crypto.randomUUID(),
      title: "Library question",
      messages: [],
      updatedAt: Date.now(),
      version: 0,
      busy: false,
    };
    const reply: LibraryReply = {
      workspaceId: crypto.randomUUID(),
      workspaceName: "X post library",
      answer: {
        status: "answered",
        statements: [
          { text: "Cloud example from the posts.", sourceIds: ["S1"] },
        ],
        sources: [
          {
            sourceId: "S1",
            postId: crypto.randomUUID(),
            revisionId: crypto.randomUUID(),
            platform: "x",
            author: "Chris Yoo",
            body: "Actual source excerpt",
            truncated: false,
          },
        ],
        model: "small",
        promptVersion: "v1",
        usage: null,
      },
    };
    const library = {
      answer: vi.fn(async () => reply),
      read: vi.fn(async (_user: string, value: LibraryReply) => ({
        ...value,
        answer: { ...value.answer, sources: reply.answer.sources },
      })),
      respond: vi.fn(
        async (_user: string, messages: import("ai").UIMessage[]) => ({
          kind: "library" as const,
          reply:
            messages.length > 1
              ? {
                  ...reply,
                  purpose: "draft" as const,
                  reusedSources: true,
                  answer: {
                    ...reply.answer,
                    statements: [
                      {
                        text: "An original cloud post draft.",
                        sourceIds: ["S1"],
                      },
                    ],
                  },
                }
              : reply,
        }),
      ),
    };
    const repository = () =>
      ({
        get: vi.fn(async () => saved),
        begin: vi.fn(async (_s, _id, _v, messages) => {
          saved = {
            ...saved,
            messages,
            busy: true,
            version: saved.version + 1,
          };
        }),
        finish: vi.fn(async (_s, _id, _token, messages) => {
          saved = {
            ...saved,
            messages,
            busy: false,
            version: saved.version + 1,
          };
        }),
      }) as unknown as ChatRepository;
    const chat = createChatHandler(async () => "owner", repository, library);
    const history = createHistoryHandler({
      user: async () => "owner",
      repository,
      library,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, options?: RequestInit) => {
        const req = new Request(`https://app.test${input}`, options);
        return input === "/api/chat" ? chat(req) : history(req, saved.id);
      }),
    );
    const view = render(<ChatThread id={saved.id} workspace="harbourhack" />);
    const input = await screen.findByRole("textbox", { name: "Message Guido" });
    expect(
      screen
        .getByRole("button", { name: "Post library" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    fireEvent.change(input, {
      target: { value: "What does Chris say about cloud deployment?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Cloud example from the posts.");
    fireEvent.click(screen.getByRole("link", { name: "Read post source 1" }));
    expect(screen.getByText("Actual source excerpt")).toBeDefined();
    await waitFor(() => expect(saved.messages).toHaveLength(2));
    expect(JSON.stringify(saved.messages)).not.toContain(
      "Actual source excerpt",
    );
    expect(library.answer).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull(),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
      target: { value: "Turn that into a short X post" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("An original cloud post draft.");
    expect(screen.getByText(/Draft inspired by posts/)).toBeDefined();
    expect(
      screen.getByText("Uses the earlier sources in this conversation."),
    ).toBeDefined();
    await waitFor(() => expect(saved.messages).toHaveLength(4));
    expect(library.respond).toHaveBeenCalledTimes(2);
    view.unmount();
    render(<ChatThread id={saved.id} workspace="harbourhack" />);
    await screen.findByText("Cloud example from the posts.");
    await screen.findByText("An original cloud post draft.");
    expect(library.respond).toHaveBeenCalledTimes(2);
  });
});

it("uses goal presence and the selected tool locally, respecting the library message limit", async () => {
  const fetcher = vi.fn(async () => Response.json({ usage: null }));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<Composer workspace="Private name" hasGoal />);
  await act(async () => {});
  const before = fetcher.mock.calls.length;
  const input = screen.getByRole("textbox", {
    name: "Message Guido",
  }) as HTMLTextAreaElement;
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("Suggest a prompt");
  expect(
    screen.getByText(/connect this update to our workspace goal/),
  ).toBeTruthy();
  fireEvent.change(input, { target: { value: "New API feature" } });
  click("Explain this feature to a technical buyer.");
  expect(input.value).toEqual(
    "New API feature\n\nExplain this feature to a technical buyer.",
  );
  click("Post library");
  click("Suggest a prompt");
  expect(
    screen.getByText(/Find examples of technical product launches/),
  ).toBeTruthy();
  fireEvent.change(input, { target: { value: "x".repeat(1999) } });
  expect(screen.getByText(/Shorten your message/)).toBeTruthy();
  expect(
    screen.queryByText(/Find examples of technical product launches/),
  ).toBeNull();
  expect(fetcher.mock.calls).toHaveLength(before);
  view.rerender(<Composer workspace="Other" hasGoal={false} />);
  expect(screen.queryByText(/Suggestions for Private name/)).toBeNull();
  click("Suggest a prompt");
  expect(screen.getByText(/define a measurable goal/)).toBeTruthy();
  await act(async () => {});
});

it("checks the final question when switching tools or typing a library command", async () => {
  const fetcher = vi.fn(async () => Response.json({ usage: null }));
  vi.stubGlobal("fetch", fetcher);
  render(<Composer workspace="Studio" />);
  await act(async () => {});
  const before = fetcher.mock.calls.length;
  const input = screen.getByRole("textbox", {
    name: "Message Guido",
  }) as HTMLTextAreaElement;
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const long = "x".repeat(2001);
  fireEvent.change(input, { target: { value: long } });
  click("Post library");
  expect(screen.getByRole("alert").textContent).toContain("2,000");
  expect(
    (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe(long);
  click("Post library");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(input, { target: { value: `/posts ${long.slice(1)}` } });
  click("Suggest a prompt");
  expect(screen.getByText(/Shorten your message/)).toBeTruthy();
  fireEvent.change(input, { target: { value: "/posts " } });
  click("Find examples of technical product launches and cite the sources.");
  expect(input.value).toContain("Find examples of technical product launches");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetcher.mock.calls).toHaveLength(before);
});
