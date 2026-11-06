// @vitest-environment jsdom
import {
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
import { ChatThread } from "./chat";

const { identity } = vi.hoisted(() => ({
  identity: { user: { id: "owner" }, isLoaded: true },
}));
vi.mock("@clerk/nextjs", () => ({ useUser: () => identity }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./ui", () => ({
  GuidoAvatar: () => null,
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
  it("selects the library, streams a cited message, saves references and rehydrates after reload", async () => {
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
      read: vi.fn(async () => reply),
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
    fireEvent.click(screen.getByRole("button", { name: "X post" }));
    fireEvent.change(input, { target: { value: "Find cloud posts" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Cloud example from the posts.");
    fireEvent.click(screen.getByRole("link", { name: "Read post source 1" }));
    expect(screen.getByText("Actual source excerpt")).toBeDefined();
    await waitFor(() => expect(saved.messages).toHaveLength(2));
    expect(JSON.stringify(saved.messages)).not.toContain(
      "Actual source excerpt",
    );
    expect(library.answer).toHaveBeenCalledWith(
      "owner",
      "Find reference X posts for: Find cloud posts",
      expect.any(AbortSignal),
    );
    expect(library.answer).toHaveBeenCalledTimes(1);
    view.unmount();
    render(<ChatThread id={saved.id} workspace="harbourhack" />);
    await screen.findByText("Cloud example from the posts.");
    expect(library.answer).toHaveBeenCalledTimes(1);
  });
});
