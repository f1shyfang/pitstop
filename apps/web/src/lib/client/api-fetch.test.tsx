// @vitest-environment jsdom

import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceApi } from "./api-fetch";

const workspaceContext = vi.hoisted(() => ({ current: vi.fn() }));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspaceContext.current(),
}));

type WorkspaceContext = {
  actor: { id: string } | null;
  generation: number;
  selectedWorkspace: { id: string } | null;
  status: "loading" | "ready" | "signed_out" | "error";
  current: () => WorkspaceContext;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};

type PendingFetch = {
  signal: AbortSignal | null;
  resolve(response: Response): void;
  reject(error: unknown): void;
};

type Request = ReturnType<typeof useWorkspaceApi>["request"];

let activeWorkspace: WorkspaceContext;

function makeWorkspace(
  overrides: Partial<WorkspaceContext> = {},
): WorkspaceContext {
  return {
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: { id: "workspace-a" },
    status: "ready",
    current: () => activeWorkspace,
    clear: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200) {
  const body =
    status >= 400
      ? {
          error: {
            code: status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
            message: "Request failed.",
          },
        }
      : { data };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch({ respectAbort = true } = {}) {
  const pending: PendingFetch[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init?.signal ?? null;
          let settled = false;
          const finish = (callback: () => void) => {
            if (settled) return;
            settled = true;
            callback();
          };
          pending.push({
            signal,
            resolve: (response) => finish(() => resolve(response)),
            reject: (error) => finish(() => reject(error)),
          });
          if (respectAbort && signal) {
            const abort = () =>
              finish(() =>
                reject(
                  signal.reason ?? new DOMException("Aborted", "AbortError"),
                ),
              );
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          }
        }),
    ),
  );
  return pending;
}

function Child({
  request,
  onResult,
  onError,
  init,
}: {
  request: Request;
  onResult: (value: unknown) => void;
  onError: (error: unknown) => void;
  init?: RequestInit;
}) {
  useEffect(() => {
    void request("/api/workspaces/:workspaceId/items", init).then(
      onResult,
      onError,
    );
  }, [init, onError, onResult, request]);
  return null;
}

function Parent(props: {
  onResult: (value: unknown) => void;
  onError: (error: unknown) => void;
  init?: RequestInit;
}) {
  const { request } = useWorkspaceApi();
  return <Child {...props} request={request} />;
}

function CaptureRequest({ capture }: { capture: (request: Request) => void }) {
  const { request } = useWorkspaceApi();
  useEffect(() => capture(request), [capture, request]);
  return null;
}

beforeEach(() => {
  activeWorkspace = makeWorkspace();
  workspaceContext.current.mockImplementation(() => activeWorkspace);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("workspace API request lifecycle", () => {
  it("keeps a child passive-effect request alive on the parent's initial mount", async () => {
    const pending = mockFetch();
    const onResult = vi.fn();
    const onError = vi.fn();

    render(<Parent onResult={onResult} onError={onError} />);

    expect(pending).toHaveLength(1);
    expect(pending[0].signal?.aborted).toBe(false);
    await act(async () => pending[0].resolve(jsonResponse("initial result")));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith("initial result"),
    );
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([
    ["actor", { actor: { id: "actor-b" } }],
    ["workspace", { selectedWorkspace: { id: "workspace-b" } }],
    ["generation", { generation: 2 }],
  ] as const)(
    "aborts old requests and preserves new requests after the %s changes",
    async (_label, change) => {
      const pending = mockFetch();
      const onResult = vi.fn();
      const onError = vi.fn();
      const view = render(<Parent onResult={onResult} onError={onError} />);
      expect(pending).toHaveLength(1);
      const oldSignal = pending[0].signal;

      activeWorkspace = makeWorkspace(change);
      view.rerender(<Parent onResult={onResult} onError={onError} />);

      await waitFor(() => expect(pending).toHaveLength(2));
      expect(oldSignal?.aborted).toBe(true);
      expect(pending[1].signal?.aborted).toBe(false);
      await act(async () => pending[1].resolve(jsonResponse("new result")));
      await waitFor(() => expect(onResult).toHaveBeenCalledWith("new result"));
    },
  );

  it("aborts old requests when readiness changes and does not start a replacement request", async () => {
    const pending = mockFetch();
    const onError = vi.fn();
    const view = render(<Parent onResult={vi.fn()} onError={onError} />);
    const oldSignal = pending[0].signal;

    activeWorkspace = makeWorkspace({ status: "loading", generation: 2 });
    view.rerender(<Parent onResult={vi.fn()} onError={onError} />);

    expect(oldSignal?.aborted).toBe(true);
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ code: "UNAUTHENTICATED" }),
      ),
    );
    expect(pending).toHaveLength(1);
  });

  it.each([
    ["status", { status: "loading" }],
    ["actor", { actor: { id: "actor-b" } }],
    ["workspace", { selectedWorkspace: { id: "workspace-b" } }],
    ["generation", { generation: 2 }],
  ] as const)(
    "rejects a retained old POST callback before fetch after %s changes",
    async (_label, change) => {
      mockFetch();
      let retained: Request | undefined;
      const capture = (request: Request) => {
        retained ??= request;
      };
      render(<CaptureRequest capture={capture} />);
      await waitFor(() => expect(retained).toBeTypeOf("function"));

      activeWorkspace = makeWorkspace(change);

      await expect(
        retained!("/api/workspaces/:workspaceId/items", {
          method: "POST",
          body: JSON.stringify({ action: "write" }),
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("rejects a retained callback after an A-to-B-to-A scope cycle", async () => {
    mockFetch();
    let retained: Request | undefined;
    const capture = (request: Request) => {
      retained ??= request;
    };
    const view = render(<CaptureRequest capture={capture} />);
    await waitFor(() => expect(retained).toBeTypeOf("function"));
    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    });
    view.rerender(<CaptureRequest capture={capture} />);
    activeWorkspace = makeWorkspace();
    view.rerender(<CaptureRequest capture={capture} />);

    await expect(
      retained!("/api/workspaces/:workspaceId/items", { method: "POST" }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a caller signal that was already aborted without fetching", async () => {
    mockFetch();
    const controller = new AbortController();
    controller.abort(new DOMException("Caller cancelled", "AbortError"));
    const onError = vi.fn();
    render(
      <Parent
        onResult={vi.fn()}
        onError={onError}
        init={{ signal: controller.signal }}
      />,
    );

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "AbortError",
          message: "Caller cancelled",
        }),
      ),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([200, 401, 403, 404, "network"] as const)(
    "suppresses an ignored-abort status-only late %s result and its side effects",
    async (lateStatus) => {
      const pending = mockFetch({ respectAbort: false });
      const onResult = vi.fn();
      const onError = vi.fn();
      const oldWorkspace = activeWorkspace;
      const view = render(<Parent onResult={onResult} onError={onError} />);
      const oldSignal = pending[0].signal;

      activeWorkspace = makeWorkspace({ status: "loading" });
      view.rerender(<Parent onResult={onResult} onError={onError} />);
      expect(oldSignal?.aborted).toBe(true);
      expect(pending).toHaveLength(1);

      await act(async () => {
        if (lateStatus === "network")
          pending[0].reject(new Error("Late network failure"));
        else pending[0].resolve(jsonResponse(null, lateStatus));
      });
      await waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ name: "AbortError" }),
        ),
      );
      expect(onResult).not.toHaveBeenCalled();
      expect(oldWorkspace.clear).not.toHaveBeenCalled();
      expect(oldWorkspace.refresh).not.toHaveBeenCalled();
      expect(activeWorkspace.clear).not.toHaveBeenCalled();
      expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    },
  );

  it("keeps a replacement request registered when an ignored old request settles", async () => {
    const pending = mockFetch({ respectAbort: false });
    const view = render(<Parent onResult={vi.fn()} onError={vi.fn()} />);
    const oldSignal = pending[0].signal;

    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    });
    view.rerender(<Parent onResult={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    const replacementSignal = pending[1].signal;
    expect(oldSignal?.aborted).toBe(true);
    expect(replacementSignal?.aborted).toBe(false);

    await act(async () => pending[0].resolve(jsonResponse("late old result")));
    expect(replacementSignal?.aborted).toBe(false);
    view.unmount();
    expect(replacementSignal?.aborted).toBe(true);
  });

  it("does not refresh the workspace after an opted-out resource 404", async () => {
    const pending = mockFetch();
    const { result } = renderHook(() => useWorkspaceApi());

    await act(async () => {
      const request = result.current.request(
        "/api/workspaces/:workspaceId/drafts/foreign",
        undefined,
        { refreshOnNotFound: false },
      );
      pending[0].resolve(jsonResponse(null, 404));
      await expect(request).rejects.toMatchObject({ status: 404 });
    });

    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.clear).not.toHaveBeenCalled();
  });

  it.each([
    [401, "clear"],
    [403, "refresh"],
    [404, "refresh"],
  ] as const)(
    "keeps default %i workspace recovery behavior",
    async (status, expected) => {
      const pending = mockFetch();
      const { result } = renderHook(() => useWorkspaceApi());

      await act(async () => {
        const request = result.current.request(
          "/api/workspaces/:workspaceId/items",
        );
        pending[0].resolve(jsonResponse(null, status));
        await expect(request).rejects.toMatchObject({ status });
      });

      expect(activeWorkspace.clear).toHaveBeenCalledTimes(
        expected === "clear" ? 1 : 0,
      );
      expect(activeWorkspace.refresh).toHaveBeenCalledTimes(
        expected === "refresh" ? 1 : 0,
      );
    },
  );

  it.each([200, 401, 403])(
    "does not expose or apply an old HTTP %i result to a new identity",
    async (status) => {
      const pending = mockFetch({ respectAbort: false });
      const onResult = vi.fn();
      const onError = vi.fn();
      const oldIdentity = activeWorkspace;
      const view = render(<Parent onResult={onResult} onError={onError} />);
      expect(pending).toHaveLength(1);

      activeWorkspace = makeWorkspace({
        actor: { id: "actor-b" },
        generation: 2,
        selectedWorkspace: { id: "workspace-b" },
      });
      view.rerender(<Parent onResult={onResult} onError={onError} />);
      await waitFor(() => expect(pending).toHaveLength(2));

      await act(async () => pending[0].resolve(jsonResponse(null, status)));
      await waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ name: "AbortError" }),
        ),
      );
      expect(activeWorkspace.clear).not.toHaveBeenCalled();
      expect(activeWorkspace.refresh).not.toHaveBeenCalled();
      expect(oldIdentity.clear).not.toHaveBeenCalled();
      expect(oldIdentity.refresh).not.toHaveBeenCalled();
      await act(async () =>
        pending[1].resolve(jsonResponse("new identity result")),
      );
      await waitFor(() =>
        expect(onResult).toHaveBeenCalledWith("new identity result"),
      );
    },
  );

  it("aborts active requests on unmount", () => {
    const pending = mockFetch();
    const view = render(<Parent onResult={vi.fn()} onError={vi.fn()} />);

    view.unmount();

    expect(pending[0].signal?.aborted).toBe(true);
  });

  it("forwards an external AbortSignal", async () => {
    const pending = mockFetch();
    const controller = new AbortController();
    const onError = vi.fn();
    render(
      <Parent
        onResult={vi.fn()}
        onError={onError}
        init={{ signal: controller.signal }}
      />,
    );

    expect(pending[0].signal?.aborted).toBe(false);
    controller.abort(new DOMException("Caller cancelled", "AbortError"));

    expect(pending[0].signal?.aborted).toBe(true);
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "AbortError",
          message: "Caller cancelled",
        }),
      ),
    );
  });

  it("keeps the Strict Mode replay request alive and lets it complete", async () => {
    const pending = mockFetch();
    const onResult = vi.fn();
    render(
      <StrictMode>
        <Parent onResult={onResult} onError={vi.fn()} />
      </StrictMode>,
    );

    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);
    expect(pending[1].signal?.aborted).toBe(false);
    await act(async () => pending[1].resolve(jsonResponse("strict result")));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith("strict result"));
  });
});
