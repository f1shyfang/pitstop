// @vitest-environment jsdom

import type { Observation } from "@repo/datasets";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { libraryQuery, readLibraryFilters } from "./library-client";
import PostLibrary from "./post-library";

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    status: "loading",
    generation: 1,
    selectedWorkspace: null,
    workspaces: [],
  }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/datasets");
});
const body = "Try a smaller launch.\nLearn from one customer.";
const post = {
  id: "00000000-0000-4000-8000-000000000001",
  revision_id: "00000000-0000-4000-8000-000000000002",
  observed: {
    body,
    author: "A founder",
    platform: "x",
    metrics: [
      { kind: "likes", raw: "1.2K", value: 1200, precision: "approximate" },
    ],
  } as Observation,
  patterns: null,
  analysis: {
    id: "analysis-1",
    postId: "post-1",
    revisionId: "revision-1",
    version: 1,
    origin: "model",
    actorId: null,
    model: "fixture",
    promptVersion: "test",
    createdAt: "2026-11-05T00:00:00Z",
    payload: {
      schemaVersion: 1,
      taxonomyVersion: "post-library-v1",
      funnel: {
        stage: "awareness",
        explanation: "Introduces a practical idea.",
        evidence: [{ start: 0, end: 21, quote: "Try a smaller launch." }],
      },
      contentTypes: [
        {
          type: "educational",
          explanation: "Offers a useful lesson.",
          evidence: [],
        },
      ],
      sections: [
        {
          id: "hook",
          role: "hook",
          start: 0,
          end: 21,
          quote: "Try a smaller launch.",
          purpose: "Open with advice.",
          format: "line",
        },
        {
          id: "lesson",
          role: "takeaway",
          start: 22,
          end: Array.from(body).length,
          quote: "Learn from one customer.",
          purpose: "Give the reader a next step.",
          format: "line",
        },
      ],
      requires: [],
    },
  },
};
const result = (items: unknown[]) => ({
  schemaVersion: 1,
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  facets: {
    funnel: { awareness: 1, unclassified: items.length - 1 },
    contentTypes: { educational: 1 },
  },
  allowance: { used: 2, limit: 10 },
});

describe("post library", () => {
  it("restores filters and submits multiple content types without changing the dataset scope", () => {
    const filters = readLibraryFilters(
      "?query=launch&contentTypes=educational,opinion&funnel=awareness&page=3",
    );
    const query = libraryQuery(filters, "authorized-dataset");
    expect(query.get("workspaceId")).toBe("authorized-dataset");
    expect(query.get("contentTypes")).toBe("educational,opinion");
    expect(query.get("page")).toBe("3");
    expect(readLibraryFilters("?page=-9&mode=bad")).toMatchObject({
      page: 1,
      mode: "keyword",
    });
  });
  it("shows interpretations, exact sections and observed metrics, and persists clicked category filters", async () => {
    const fetcher = vi.fn(async (_path: string) =>
      Response.json(result([post])),
    );
    vi.stubGlobal("fetch", fetcher);
    render(<PostLibrary workspaceId="dataset-a" membershipRole="consumer" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "View breakdown" }),
    );
    expect(screen.getByText("Open with advice.")).toBeTruthy();
    expect(
      screen.getByText("Model interpretation · analysis version 1"),
    ).toBeTruthy();
    expect(screen.getByText("(approximate)")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Correct classifications" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Educational 1/ }));
    await waitFor(() =>
      expect(window.location.search).toContain("contentTypes=educational"),
    );
    expect(fetcher.mock.calls.at(-1)?.[0]).toContain("workspaceId=dataset-a");
  });
  it("keeps unclassified posts browsable without allowing unanalysed reference drafting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(result([{ ...post, analysis: null }]))),
    );
    render(<PostLibrary workspaceId="dataset-a" membershipRole="consumer" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "View breakdown" }),
    );
    expect(screen.getByText("This post needs a breakdown")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Draft for my company" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Analyze this post" }),
    ).toBeNull();
  });
  it("discards a late response from a previous dataset", async () => {
    let oldResponse: ((r: Response) => void) | undefined;
    const fetcher = vi.fn((path: string) =>
      path.includes("workspaceId=dataset-a")
        ? new Promise<Response>((resolve) => {
            oldResponse = resolve;
          })
        : Promise.resolve(
            Response.json(
              result([
                {
                  ...post,
                  observed: { ...post.observed, author: "Current dataset" },
                },
              ]),
            ),
          ),
    );
    vi.stubGlobal("fetch", fetcher);
    const view = render(
      <PostLibrary workspaceId="dataset-a" membershipRole="consumer" />,
    );
    view.rerender(
      <PostLibrary workspaceId="dataset-b" membershipRole="consumer" />,
    );
    await screen.findByText("Current dataset");
    oldResponse?.(Response.json(result([post])));
    await waitFor(() => expect(screen.queryByText("A founder")).toBeNull());
  });
});
