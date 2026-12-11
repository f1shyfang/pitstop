// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { type ReactNode, StrictMode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceApi } from "./workspace-client";

type MockWorkspace = {
  status: "ready" | "loading" | "signed_out";
  actor: { id: string } | null;
  selectedWorkspace: { id: string } | null;
  generation: number;
  current: () => MockWorkspace;
};

function PassiveApiReader({
  api,
}: {
  api: ReturnType<typeof useWorkspaceApi>;
}) {
  useEffect(() => {
    void api.request("/api/workspaces/test").catch(() => {});
  }, [api]);
  return null;
}

function HookParentWithPassiveReader() {
  const api = useWorkspaceApi();
  return <PassiveApiReader api={api} />;
}

const { identity } = vi.hoisted(() => {
  const state: {
    snapshot: MockWorkspace;
    nextRequest: (
      path: string,
      init?: RequestInit,
      options?: { refreshOnNotFound?: boolean },
    ) => Promise<unknown>;
  } = {
    snapshot: undefined as never,
    nextRequest: vi.fn(),
  };
  state.snapshot = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a" },
    generation: 1,
    current: () => state.snapshot,
  };
  return { identity: state };
});

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identity.snapshot,
}));

vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => {
    const request = identity.nextRequest;
    return {
      request: (
        path: string,
        init?: RequestInit,
        options?: { refreshOnNotFound?: boolean },
      ) => request(path, init, options),
    };
  },
}));

function snapshot(
  status: MockWorkspace["status"] = "ready",
  actorId: string | null = "actor-a",
  workspaceId: string | null = "workspace-a",
  generation = 1,
): MockWorkspace {
  return {
    status,
    actor: actorId ? { id: actorId } : null,
    selectedWorkspace: workspaceId ? { id: workspaceId } : null,
    generation,
    current: () => identity.snapshot,
  };
}

describe("Creative workspace API hook", () => {
  afterEach(cleanup);

  beforeEach(() => {
    identity.snapshot = snapshot();
    identity.nextRequest = vi.fn().mockResolvedValue("default");
  });

  it("keeps one API object per scope and uses the latest Identity request", async () => {
    const firstRequest = vi.fn().mockResolvedValue("first");
    const latestRequest = vi.fn().mockResolvedValue("latest");
    identity.nextRequest = firstRequest;
    const { result, rerender } = renderHook(() => useWorkspaceApi());
    const originalApi = result.current;

    identity.snapshot = snapshot();
    identity.nextRequest = latestRequest;
    rerender();

    expect(result.current).toBe(originalApi);
    await act(async () => {
      await expect(
        result.current.request("/api/workspaces/test"),
      ).resolves.toBe("latest");
    });
    expect(firstRequest).not.toHaveBeenCalled();
    expect(latestRequest).toHaveBeenCalledOnce();
  });

  it("allows requests after React Strict Mode replays the effect", async () => {
    const request = vi.fn().mockResolvedValue("ready");
    identity.nextRequest = request;
    const { result } = renderHook(() => useWorkspaceApi(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StrictMode>{children}</StrictMode>
      ),
    });

    expect(result.current.isCurrent?.()).toBe(true);
    await act(async () => {
      await expect(
        result.current.request("/api/workspaces/test"),
      ).resolves.toBe("ready");
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("sets up the parent scope before a child passive request replays", async () => {
    const request = vi.fn().mockResolvedValue("ready");
    identity.nextRequest = request;
    render(
      <StrictMode>
        <HookParentWithPassiveReader />
      </StrictMode>,
    );

    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  });

  it("forwards explicit per-request workspace recovery options", async () => {
    const request = vi.fn().mockResolvedValue("not found");
    identity.nextRequest = request;
    const { result } = renderHook(() => useWorkspaceApi());

    await act(async () => {
      await result.current.request("/api/workspaces/test/resource", undefined, {
        refreshOnNotFound: false,
      });
    });

    expect(request).toHaveBeenCalledWith(
      "/api/workspaces/test/resource",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { refreshOnNotFound: false },
    );
  });

  it("does not revive APIs captured before ready or across scope changes", async () => {
    identity.snapshot = snapshot("loading");
    const { result, rerender } = renderHook(() => useWorkspaceApi());
    const loadingApi = result.current;
    expect(loadingApi.isCurrent?.()).toBe(false);

    identity.snapshot = snapshot("ready");
    rerender();
    const readyApi = result.current;
    expect(readyApi).not.toBe(loadingApi);
    expect(loadingApi.isCurrent?.()).toBe(false);
    expect(readyApi.isCurrent?.()).toBe(true);

    identity.snapshot = snapshot("signed_out", "actor-a", "workspace-a", 1);
    rerender();
    expect(readyApi.isCurrent?.()).toBe(false);
    expect(readyApi.signal?.aborted).toBe(true);

    identity.snapshot = snapshot("ready", "actor-a", "workspace-a", 1);
    rerender();
    expect(result.current.isCurrent?.()).toBe(true);
    expect(readyApi.isCurrent?.()).toBe(false);
    await expect(
      readyApi.request("/api/workspaces/test"),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(identity.nextRequest).not.toHaveBeenCalled();
  });

  it("links caller abort signals and aborts the scope signal on unmount", async () => {
    let receivedSignal: AbortSignal | undefined;
    let resolveRequest!: (value: string) => void;
    identity.nextRequest = vi.fn((_path: string, init?: RequestInit) => {
      receivedSignal = init?.signal ?? undefined;
      return new Promise<string>((resolve) => {
        resolveRequest = resolve;
      });
    });
    const { result, unmount } = renderHook(() => useWorkspaceApi());
    const api = result.current;
    const external = new AbortController();
    let pending!: Promise<string>;

    act(() => {
      pending = api.request("/api/workspaces/test", {
        signal: external.signal,
      });
    });
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal).not.toBe(external.signal);
    external.abort();
    expect(receivedSignal?.aborted).toBe(true);
    resolveRequest("settled");
    await expect(pending).resolves.toBe("settled");

    unmount();
    expect(api.signal?.aborted).toBe(true);
  });
});
