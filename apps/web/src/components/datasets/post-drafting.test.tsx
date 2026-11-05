// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PostDrafting from "./post-drafting";
import type { LibraryPost } from "./post-library";

const identity = vi.hoisted(() => ({
  status: "ready",
  generation: 1,
  selectedWorkspace: { id: "company-a", name: "Cedar" },
  workspaces: [{ id: "company-a", name: "Cedar" }],
  selectWorkspace: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identity,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const post = {
  id: "post-a",
  revision_id: "source-revision",
  observed: { body: "An idea worth trying." },
  analysis: {
    id: "analysis-a",
    payload: {
      requires: [],
      sections: [
        { id: "hook", role: "hook", purpose: "Make a direct opening" },
      ],
    },
  },
} as unknown as LibraryPost;
const draft = {
  id: "draft-a",
  workspaceId: "company-a",
  brief: {
    audience: "Founders",
    topic: "Smaller launches",
    objective: "Try it",
    takeaway: "Start small",
  },
  reference: { body: "An idea worth trying.", sections: [] },
  sourceStatus: "available",
  context: { assertions: [] },
  structure: [{ id: "hook", role: "hook" }],
  slots: [
    {
      slot: 1,
      text: "First original",
      revision: 1,
      validation: null,
      acceptedAt: null,
    },
    {
      slot: 2,
      text: "Second original",
      revision: 1,
      validation: null,
      acceptedAt: null,
    },
  ],
  createdAt: "2026-11-05T00:00:00Z",
  updatedAt: "2026-11-05T00:00:00Z",
};

describe("company drafting", () => {
  it("requires explicit company fact and structure confirmation and sends exact source versions", async () => {
    const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/context"))
        return Response.json({
          brandKit: {
            version: 7,
            assertions: [
              { id: "companyName", text: "Cedar", source: "brand_kit" },
              {
                id: "businessSummary",
                text: "Tools for founders",
                source: "brand_kit",
              },
            ],
          },
          reference: {
            needsCondensation: false,
            proposedStructure: [{ id: "hook", role: "hook" }],
          },
        });
      if (path.endsWith("/generate"))
        return Response.json({
          job: {
            id: "job-a",
            draftId: "draft-a",
            state: "pending",
            error: null,
          },
        });
      if (init?.method === "POST" && path.endsWith("/drafts"))
        return Response.json({ draft });
      return Response.json({ items: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<PostDrafting post={post} datasetWorkspaceId="dataset-a" />);
    const company = await screen.findByRole("checkbox", { name: "Cedar" });
    expect((company as HTMLInputElement).checked).toBe(false);
    const generate = screen.getByRole("button", {
      name: "Save context and draft three alternatives",
    }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    fireEvent.click(company);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Tools for founders" }),
    );
    for (const [label, value] of [
      ["Who is this for?", "Founders"],
      ["What do you want to say?", "Smaller launches"],
      ["What should the reader do?", "Try it"],
      ["What should the reader remember?", "Start small"],
    ])
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("checkbox", { name: /I confirm/ }));
    fireEvent.click(generate);
    await screen.findByRole("heading", { name: "Alternative 1" });
    const call = fetcher.mock.calls.find(
      ([path, init]) => path.endsWith("/drafts") && init?.method === "POST",
    );
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      workspaceId: "company-a",
      sourcePostId: "post-a",
      expectedSourceRevision: "source-revision",
      expectedAnalysisId: "analysis-a",
      expectedBrandVersion: 7,
      confirmedAssertions: ["companyName", "businessSummary"],
      structureConfirmed: true,
    });
    expect(
      screen
        .getAllByRole("button", { name: /Copy accepted text/ })[0]
        .hasAttribute("disabled"),
    ).toBe(true);
  });
  it("saving one alternative preserves unsaved edits in another", async () => {
    const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === "PATCH")
        return Response.json({
          draft: {
            ...draft,
            slots: [
              { ...draft.slots[0], text: "Saved first", revision: 2 },
              draft.slots[1],
            ],
          },
        });
      if (path.includes("/drafts/draft-a")) return Response.json({ draft });
      return Response.json({ items: [draft] });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<PostDrafting datasetWorkspaceId="dataset-a" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Smaller launches/ }),
    );
    fireEvent.change(await screen.findByLabelText("Alternative 1 post text"), {
      target: { value: "Saved first" },
    });
    fireEvent.change(screen.getByLabelText("Alternative 2 post text"), {
      target: { value: "Unsaved second" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Save edit" })[0]);
    await waitFor(() =>
      expect(
        (
          screen.getByLabelText(
            "Alternative 2 post text",
          ) as HTMLTextAreaElement
        ).value,
      ).toBe("Unsaved second"),
    );
    await screen.findByText(
      "Text saved. Validate this revision before accepting it.",
    );
    expect(
      (screen.getByLabelText("Alternative 2 post text") as HTMLTextAreaElement)
        .value,
    ).toBe("Unsaved second");
  });
});
