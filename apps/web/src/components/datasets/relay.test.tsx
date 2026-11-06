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
import DatasetRelay from "./relay";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const result = {
  status: "answered",
  statements: [
    {
      text: "The author recommends concrete opening lines.",
      sourceIds: ["S1"],
    },
  ],
  sources: [
    {
      sourceId: "S1",
      postId: "post-a",
      revisionId: "revision-a",
      platform: "x",
      author: "A Writer",
      body: "Use a concrete opening line.",
      truncated: false,
    },
  ],
  model: "fixture/model",
  usage: { inputTokens: 12, outputTokens: 6 },
};
function submit() {
  fireEvent.change(screen.getByLabelText("What would you like to find out?"), {
    target: { value: "What makes a good opening?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ask Guido" }));
}
describe("dataset Guido", () => {
  it("asks within the selected workspace, renders cited sources, and never retries", async () => {
    const fetch = vi.fn(async () => Response.json(result));
    vi.stubGlobal("fetch", fetch);
    render(<DatasetRelay workspaceId="workspace-a" />);
    submit();
    await screen.findByText(result.statements[0].text);
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(request[1].body as string)).toMatchObject({
      workspaceId: "workspace-a",
      platform: "x",
      mode: "hybrid",
    });
    expect(
      screen.getByRole("link", { name: "Read source 1" }).getAttribute("href"),
    ).toBe("#relay-source-S1");
    fireEvent.click(screen.getByText("[1] A Writer"));
    expect(screen.getByText(result.sources[0].body)).toBeTruthy();
  });
  it("starts on LinkedIn for a LinkedIn-only collection", async () => {
    const fetch = vi.fn(async () => Response.json(result));
    vi.stubGlobal("fetch", fetch);
    render(
      <DatasetRelay
        workspaceId="linkedin-workspace"
        defaultPlatform="linkedin"
      />,
    );
    expect(
      (screen.getByLabelText("Posts from") as HTMLSelectElement).value,
    ).toBe("linkedin");
    submit();
    await screen.findByText(result.statements[0].text);
    const request = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(request[1].body as string)).toMatchObject({
      workspaceId: "linkedin-workspace",
      platform: "linkedin",
    });
  });
  it("explains insufficient evidence and errors without fabricated answers or retries", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          status: "insufficient_evidence",
          sources: [],
          statements: [],
          usage: null,
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: "Workspace AI call allowance exhausted." } },
          { status: 429 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    render(<DatasetRelay workspaceId="workspace-a" />);
    submit();
    await screen.findByText(/couldn’t find enough evidence/);
    fireEvent.click(screen.getByRole("button", { name: "Ask Guido" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain(
      "allowance exhausted",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("aborts and discards late answers on stop and workspace unmount", async () => {
    let resolve: (value: Response) => void = () => {};
    const fetch = vi.fn(
      (_path: string, _init: RequestInit) =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const view = render(<DatasetRelay workspaceId="workspace-a" />);
    submit();
    const signal = fetch.mock.calls[0][1].signal;
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      resolve(Response.json(result));
    });
    expect(screen.queryByText(result.statements[0].text)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask Guido" }));
    const second = fetch.mock.calls[1][1].signal;
    view.unmount();
    await waitFor(() => expect(second?.aborted).toBe(true));
  });
});
