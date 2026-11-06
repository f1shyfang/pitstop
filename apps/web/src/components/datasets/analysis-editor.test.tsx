// @vitest-environment jsdom

import type { AnalysisPayload, AnalysisRecord } from "@repo/datasets/analysis";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AnalysisEditor from "./analysis-editor";
import type { LibraryPost } from "./post-library";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const body = "😀First passage, then a useful second passage.";
const post = (analysis: AnalysisRecord | null = null) =>
  ({
    id: "post-a",
    revision_id: "revision-a",
    observed: { body },
    patterns: null,
    analysis,
  }) as unknown as LibraryPost;

function responseRecord(payload: AnalysisPayload, version = 1): AnalysisRecord {
  return {
    id: "analysis-saved",
    postId: "post-a",
    revisionId: "revision-a",
    version,
    payload,
    origin: "human",
    actorId: "curator-a",
    model: null,
    promptVersion: null,
    createdAt: "2026-11-05T00:00:00.000Z",
  };
}

function stubFetch() {
  const fetchMock = vi.fn(async () =>
    Response.json({
      analysis: responseRecord({
        schemaVersion: 1,
        taxonomyVersion: "post-library-v1",
        funnel: {
          stage: "awareness",
          explanation: "Separate funnel reason.",
          evidence: [{ start: 1, end: 6, quote: "First" }],
        },
        contentTypes: [],
        sections: [],
        requires: [],
      }),
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  let sequence = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `request-id-${++sequence}` });
  return fetchMock;
}

function fillFunnel() {
  fireEvent.change(screen.getByLabelText("Funnel explanation"), {
    target: { value: "Separate funnel reason." },
  });
  fireEvent.change(screen.getByLabelText("Funnel evidence quote 1"), {
    target: { value: "First" },
  });
}

describe("AnalysisEditor", () => {
  it("creates the first manual analysis at expected version zero and uses Unicode code-point spans", async () => {
    const fetchMock = stubFetch();
    const onSaved = vi.fn();
    render(<AnalysisEditor post={post()} onSaved={onSaved} />);
    fillFunnel();
    fireEvent.click(
      screen.getByRole("button", { name: "Save manual analysis" }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/datasets/posts/post-a/analysis");
    expect(init.method).toBe("PATCH");
    const request = JSON.parse(init.body as string);
    expect(request.expectedVersion).toBe(0);
    expect(request.payload.funnel.evidence).toEqual([
      { start: 1, end: 6, quote: "First" },
    ]);
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        expect.objectContaining({ version: 1 }),
      ),
    );
  });

  it("rejects a quote that is not an exact passage from the source", async () => {
    const fetchMock = stubFetch();
    render(<AnalysisEditor post={post()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Funnel explanation"), {
      target: { value: "Separate funnel reason." },
    });
    fireEvent.change(screen.getByLabelText("Funnel evidence quote 1"), {
      target: { value: "First passage with invented words" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save manual analysis" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "match the original post exactly",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a separate explanation and evidence passage for each content type", async () => {
    const fetchMock = stubFetch();
    const existing = responseRecord(
      {
        schemaVersion: 1,
        taxonomyVersion: "post-library-v1",
        funnel: {
          stage: "awareness",
          explanation: "Existing funnel reason.",
          evidence: [{ start: 1, end: 6, quote: "First" }],
        },
        contentTypes: [],
        sections: [],
        requires: [],
      },
      4,
    );
    render(<AnalysisEditor post={post(existing)} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Educational" }));
    fireEvent.change(screen.getByLabelText("Educational explanation"), {
      target: { value: "This type teaches a practical technique." },
    });
    fireEvent.change(screen.getByLabelText("Educational evidence quote 1"), {
      target: { value: "useful second passage" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(request.expectedVersion).toBe(4);
    expect(request.payload.funnel.explanation).toBe("Existing funnel reason.");
    expect(request.payload.contentTypes).toEqual([
      {
        type: "educational",
        explanation: "This type teaches a practical technique.",
        evidence: [{ start: 23, end: 44, quote: "useful second passage" }],
      },
    ]);
  });

  it("requires section passages to stay in exact source order", async () => {
    const fetchMock = stubFetch();
    render(<AnalysisEditor post={post()} onSaved={vi.fn()} />);
    fillFunnel();
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.change(screen.getByLabelText("Section 1 quote"), {
      target: { value: "useful second passage" },
    });
    fireEvent.change(screen.getByLabelText("Section 1 purpose"), {
      target: { value: "Explain the useful point." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.change(screen.getByLabelText("Section 2 quote"), {
      target: { value: "First passage" },
    });
    fireEvent.change(screen.getByLabelText("Section 2 purpose"), {
      target: { value: "Open the post." },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save manual analysis" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "match the original post exactly",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("can add a section after reopening a saved manual analysis", async () => {
    const fetchMock = stubFetch();
    const existing = responseRecord({
      schemaVersion: 1,
      taxonomyVersion: "post-library-v1",
      funnel: {
        stage: "awareness",
        explanation: "Introduces a lesson.",
        evidence: [],
      },
      contentTypes: [],
      requires: [],
      sections: [
        {
          id: "manual-section-1",
          role: "hook",
          start: 1,
          end: 14,
          quote: "First passage",
          purpose: "Open the lesson.",
          format: "line",
        },
      ],
    });
    render(<AnalysisEditor post={post(existing)} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.change(screen.getByLabelText("Section 2 quote"), {
      target: { value: "useful second passage" },
    });
    fireEvent.change(screen.getByLabelText("Section 2 purpose"), {
      target: { value: "Give a useful takeaway." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const input = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(
      new Set(
        input.payload.sections.map((section: { id: string }) => section.id),
      ).size,
    ).toBe(2);
    expect(input.expectedRevision).toBe("revision-a");
  });
});
