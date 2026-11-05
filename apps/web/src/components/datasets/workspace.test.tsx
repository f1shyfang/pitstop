// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DatasetWorkspace from "./workspace";

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("./relay", () => ({ default: () => null }));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    status: "ready",
    actor: { id: "polling-test-actor" },
    selectedWorkspace: null,
    workspaces: [],
  }),
}));

function response(value: unknown) {
  return { ok: true, json: async () => value };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advancePoll() {
  await act(async () => {
    vi.advanceTimersByTime(5000);
    await Promise.resolve();
  });
}

describe("DatasetWorkspace polling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  it("waits for one corpus round before starting the next poll", async () => {
    const pendingCorpus = deferred<ReturnType<typeof response>>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [{ id: "workspace-a", name: "A", role: "administrator" }],
        }),
      )
      .mockReturnValueOnce(pendingCorpus.promise)
      .mockResolvedValue(response({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<DatasetWorkspace initialView="search" />);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advancePoll();
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingCorpus.resolve(response({ items: [] }));
      await Promise.resolve();
    });
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("allows a later poll after a failed request", async () => {
    const failedCorpus = deferred<ReturnType<typeof response>>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [{ id: "workspace-a", name: "A", role: "administrator" }],
        }),
      )
      .mockReturnValueOnce(failedCorpus.promise)
      .mockResolvedValue(response({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<DatasetWorkspace initialView="search" />);
    await flush();

    await act(async () => {
      failedCorpus.reject(new Error("Temporary failure"));
      await Promise.resolve();
    });
    await flush();
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps the round in flight while loading the selected tab data", async () => {
    const pendingPosts = deferred<ReturnType<typeof response>>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [{ id: "workspace-a", name: "A", role: "administrator" }],
        }),
      )
      .mockResolvedValueOnce(response({ items: [] }))
      .mockResolvedValueOnce(response({ items: [] }))
      .mockReturnValueOnce(pendingPosts.promise)
      .mockResolvedValue(response({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<DatasetWorkspace initialView="search" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await act(async () => {
      pendingPosts.resolve(response({ items: [], nextCursor: null }));
      await Promise.resolve();
    });
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("skips hidden intervals and polls again when visible", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [{ id: "workspace-a", name: "A", role: "administrator" }],
        }),
      )
      .mockResolvedValue(response({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<DatasetWorkspace initialView="search" />);
    await flush();

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not start another request after the workspace effect is torn down", async () => {
    const pendingCorpus = deferred<ReturnType<typeof response>>();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [{ id: "workspace-a", name: "A", role: "administrator" }],
        }),
      )
      .mockResolvedValueOnce(response({ items: [] }))
      .mockReturnValueOnce(pendingCorpus.promise)
      .mockResolvedValue(response({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = render(<DatasetWorkspace initialView="search" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    unmount();
    await advancePoll();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      pendingCorpus.resolve(response({ items: [] }));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
