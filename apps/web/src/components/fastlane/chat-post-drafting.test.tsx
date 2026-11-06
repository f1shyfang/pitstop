// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryReply } from "@/modules/chat/library";
import { LibraryAnswer } from "./library-answer";

const { identity } = vi.hoisted(() => ({
  identity: {
    status: "ready",
    generation: 1,
    selectedWorkspace: { id: "company-a", name: "Company A" },
    workspaces: [{ id: "company-a", name: "Company A" }],
  },
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identity,
}));
const reply: LibraryReply = {
  workspaceId: "library-a",
  workspaceName: "X references",
  answer: {
    status: "answered",
    statements: [{ text: "Try a smaller launch.", sourceIds: ["S1"] }],
    sources: [
      {
        sourceId: "S1",
        postId: "post-a",
        revisionId: "revision-a",
        platform: "x",
        author: "Reference writer",
        body: "Truncated excerpt",
        truncated: true,
      },
    ],
    model: "fixture",
    promptVersion: "fixture",
    usage: null,
  },
};
const reference = {
  post: {
    id: "post-a",
    workspace_id: "library-a",
    revision_id: "revision-a",
    observed: {
      body: "The complete authorized reference.",
      completeness: "complete",
      platform: "x",
    },
    patterns: {},
  },
  analysis: {
    id: "analysis-a",
    revisionId: "revision-a",
    version: 1,
    payload: {
      sections: [{ id: "hook", role: "hook", purpose: "Lead with an idea." }],
      requires: [],
    },
  },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  identity.generation = 1;
  identity.selectedWorkspace = { id: "company-a", name: "Company A" };
});
function mockRequests(value: unknown = reference) {
  const fetcher = vi.fn(async (path: string) => {
    if (path.includes("/api/datasets/posts/")) return Response.json(value);
    if (path.endsWith("/context"))
      return Response.json({
        brandKit: {
          version: 1,
          assertions: [
            { id: "companyName", text: "Northstar Notes", source: "brand_kit" },
          ],
          voice: "Practical",
        },
        reference: {
          proposedStructure: [
            { id: "hook", role: "hook", purpose: "Lead with an idea." },
          ],
          needsCondensation: false,
        },
      });
    if (path.includes("/drafts?")) return Response.json({ items: [] });
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
describe("X post drafting inside chat", () => {
  it("protects a partial brief when closing or choosing another reference", async () => {
    const fetcher = mockRequests();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const twoSources = {
      ...reply,
      answer: {
        ...reply.answer,
        sources: [
          ...reply.answer.sources,
          { ...reply.answer.sources[0], sourceId: "S2", postId: "post-b" },
        ],
      },
    };
    render(<LibraryAnswer reply={twoSources} messageId="message-a" />);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Draft this format" })[0],
    );
    const topic = await screen.findByLabelText("What do you want to say?");
    fireEvent.change(topic, { target: { value: "An unsaved launch idea" } });
    fireEvent.click(screen.getByRole("button", { name: "Close drafting" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Draft this format" })[1],
    );
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((topic as HTMLTextAreaElement).value).toBe("An unsaved launch idea");
    expect(fetcher.mock.calls.some(([path]) => path.includes("post-b"))).toBe(
      false,
    );
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Close drafting" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "X post drafting in chat" }),
      ).toBeNull(),
    );
    confirm.mockRestore();
  });

  it("opens the production drafting UI with a reauthorized full reference and closes it without navigation", async () => {
    const fetcher = mockRequests();
    render(<LibraryAnswer reply={reply} messageId="message-a" />);
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Draft this format" }));
    await screen.findByText("The complete authorized reference.");
    await screen.findByText("Northstar Notes");
    expect(
      screen
        .getByRole("button", {
          name: "Save context and draft three alternatives",
        })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      fetcher.mock.calls.some(([path]) => path.includes("/generate")),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Close drafting" }));
    expect(
      screen.queryByRole("region", { name: "X post drafting in chat" }),
    ).toBeNull();
  });
  it.each([
    [
      "stale revision",
      {
        ...reference,
        post: { ...reference.post, revision_id: "new-revision" },
      },
      "This reference has changed.",
    ],
    [
      "different library",
      {
        ...reference,
        post: { ...reference.post, workspace_id: "other-library" },
      },
      "This reference has changed.",
    ],
    [
      "missing analysis",
      { ...reference, analysis: null },
      "This reference needs a structure breakdown",
    ],
    [
      "revoked reference",
      { post: null, analysis: null },
      "This reference has changed.",
    ],
  ])("blocks drafting for %s", async (_name, value, error) => {
    const fetcher = mockRequests(value);
    render(<LibraryAnswer reply={reply} messageId="message-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Draft this format" }));
    await screen.findByText(new RegExp(error));
    expect(screen.queryByText("Make this format yours")).toBeNull();
    expect(fetcher.mock.calls.some(([path]) => path.endsWith("/context"))).toBe(
      false,
    );
  });
  it("discards the reference when the company changes and access fails", async () => {
    const fetcher = mockRequests();
    const view = render(<LibraryAnswer reply={reply} messageId="message-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Draft this format" }));
    await screen.findByText("The complete authorized reference.");
    fetcher.mockImplementation(async () =>
      Response.json({ error: { message: "Access revoked" } }, { status: 404 }),
    );
    identity.generation++;
    identity.selectedWorkspace = { id: "company-b", name: "Company B" };
    view.rerender(<LibraryAnswer reply={reply} messageId="message-a" />);
    await screen.findByText("Access revoked");
    expect(screen.queryByText("The complete authorized reference.")).toBeNull();
  });
});
