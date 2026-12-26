// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BootstrapDto, WorkspaceSummary } from "@/lib/api/contracts";
import {
  useWorkspace as useCreativeWorkspace,
  useWorkspaceApi as useCreativeWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import { workspaceScopeKey } from "@/modules/creative/client/workspace-scope";
import { useWorkspace, WorkspaceProvider } from "./workspace-provider";

type ClerkState = {
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  sessionId?: string | null;
};

const { clerk } = vi.hoisted(() => ({
  clerk: {
    signOut: vi.fn(async (): Promise<void> => undefined),
    state: {
      isLoaded: true,
      isSignedIn: true,
      userId: "user-a",
      sessionId: "session-a",
    } as {
      isLoaded: boolean;
      isSignedIn: boolean;
      userId: string | null;
      sessionId?: string | null;
    },
  },
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => clerk.state,
  useClerk: () => ({ signOut: clerk.signOut }),
}));

type DeferredFetch = {
  url: string;
  init?: RequestInit;
  resolve(response: Response): void;
  reject(error: unknown): void;
};

type ProbeValue = {
  workspace: ReturnType<typeof useWorkspace>;
  creative: ReturnType<typeof useCreativeWorkspace>;
  creativeApi: ReturnType<typeof useCreativeWorkspaceApi>;
};

let pending: DeferredFetch[];
let observed: ProbeValue | undefined;

const workspaceA: WorkspaceSummary = {
  id: "workspace-a",
  name: "Alpha",
  role: "owner",
  joinedAt: "2026-01-01T00:00:00.000Z",
};
const workspaceB: WorkspaceSummary = {
  ...workspaceA,
  id: "workspace-b",
  name: "Beta",
};

function Probe() {
  observed = {
    workspace: useWorkspace(),
    creative: useCreativeWorkspace(),
    creativeApi: useCreativeWorkspaceApi(),
  };
  return null;
}

function tree(children: ReactNode = <Probe />) {
  return <WorkspaceProvider>{children}</WorkspaceProvider>;
}

function bootstrap(overrides: Partial<BootstrapDto> = {}): BootstrapDto {
  return {
    actor: {
      id: "actor-a",
      displayName: "A User",
      imageUrl: null,
      email: "a@example.test",
      timezone: "UTC",
      region: null,
    },
    workspaces: [workspaceA, workspaceB],
    selectedWorkspaceId: "workspace-a",
    preferenceVersion: 3,
    nextWorkspaceCursor: null,
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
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

async function resolveFetch(index: number, data: unknown, status = 200) {
  await act(async () => pending[index].resolve(jsonResponse(data, status)));
}

async function resolveBootstrap(
  index = pending.length - 1,
  data = bootstrap(),
) {
  await resolveFetch(index, data);
}

async function mountReady() {
  const view = render(tree());
  await waitFor(() => expect(pending.length).toBeGreaterThan(0));
  await resolveBootstrap(0);
  await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
  return view;
}

function replaceClerk(state: Partial<ClerkState>) {
  clerk.state = { ...clerk.state, ...state };
}

async function startReplacement(
  view: ReturnType<typeof render>,
  state: Partial<ClerkState>,
) {
  replaceClerk(state);
  view.rerender(tree());
  await waitFor(() =>
    expect(
      pending.filter((request) =>
        request.url.includes("/api/identity/bootstrap"),
      ),
    ).toHaveLength(2),
  );
}

beforeEach(() => {
  clerk.signOut.mockReset().mockResolvedValue(undefined);
  clerk.state = {
    isLoaded: true,
    isSignedIn: true,
    userId: "user-a",
    sessionId: "session-a",
  };
  pending = [];
  observed = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      let resolve!: (response: Response) => void;
      let reject!: (error: unknown) => void;
      const response = new Promise<Response>(
        (resolvePromise, rejectPromise) => {
          resolve = resolvePromise;
          reject = rejectPromise;
        },
      );
      pending.push({ url: String(input), init, resolve, reject });
      return response;
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function currentProbe(): ProbeValue {
  if (!observed) throw Error("Workspace probe is unavailable");
  return observed;
}

describe("WorkspaceProvider bootstrap recovery", () => {
  it.each([
    [200, "transient"],
    [503, "transient"],
    [403, "unavailable"],
  ] as const)(
    "handles an interrupted HTTP %i response body",
    async (status, expected) => {
      await mountReady();
      await act(async () => {
        const refresh = currentProbe().workspace.refresh();
        const body = new ReadableStream({
          start(controller) {
            controller.error(new TypeError("Connection lost"));
          },
        });
        pending[1].resolve(new Response(body, { status }));
        await refresh;
      });
      expect(currentProbe().workspace.current()).toMatchObject({
        status: "error",
        actor: null,
        selectedWorkspace: null,
        bootstrapFailure: expected,
      });
    },
  );

  it.each([
    [502, "<html>Bad Gateway</html>", "transient"],
    [503, "", "transient"],
    [504, "null", "transient"],
    [503, '{"error":null}', "transient"],
    [200, "not JSON", "unavailable"],
    [401, "", "unavailable"],
    [403, "<html>Forbidden</html>", "unavailable"],
  ] as const)(
    "uses HTTP %i when the bootstrap envelope is malformed (%s)",
    async (status, body, expected) => {
      await mountReady();
      await act(async () => {
        const refresh = currentProbe().workspace.refresh();
        pending[1].resolve(new Response(body, { status }));
        await refresh;
      });
      expect(currentProbe().workspace.current()).toMatchObject({
        status: "error",
        actor: null,
        selectedWorkspace: null,
        bootstrapFailure: expected,
      });
    },
  );
  it.each([
    ["network", "transient"],
    ["503", "transient"],
    ["408", "transient"],
    ["429", "transient"],
    ["401", "unavailable"],
    ["403", "unavailable"],
    ["404", "unavailable"],
    ["invalid data", "unavailable"],
  ])(
    "classifies %s without exposing the previous workspace",
    async (mode, expected) => {
      await mountReady();
      await act(async () => {
        const refresh = currentProbe().workspace.refresh();
        if (mode === "network") pending[1].reject(new TypeError("Offline"));
        else
          pending[1].resolve(
            jsonResponse(null, mode === "invalid data" ? 200 : Number(mode)),
          );
        await refresh;
      });
      expect(currentProbe().workspace.current()).toMatchObject({
        status: "error",
        actor: null,
        selectedWorkspace: null,
        bootstrapFailure: expected,
      });
      await act(async () => {
        const refresh = currentProbe().workspace.refresh();
        pending[2].resolve(jsonResponse(bootstrap()));
        await refresh;
      });
      expect(currentProbe().workspace.status).toBe("ready");
      expect(currentProbe().workspace.bootstrapFailure).toBeUndefined();
    },
  );
});

describe("WorkspaceProvider session freshness", () => {
  it("keeps a failed sign-out locked until the original session is available for retry", async () => {
    const view = await mountReady();
    clerk.signOut.mockRejectedValueOnce(Error("Unavailable"));
    await act(async () => currentProbe().workspace.signOut());
    const original = clerk.state;
    const before = pending.length;
    for (const loading of [
      { isLoaded: false, isSignedIn: false, userId: null, sessionId: null },
      {
        isLoaded: false,
        isSignedIn: true,
        userId: "user-b",
        sessionId: "session-b",
      },
      { isLoaded: true, isSignedIn: true, userId: "user-a", sessionId: null },
    ]) {
      replaceClerk(loading);
      view.rerender(tree());
      expect(currentProbe().workspace.status).toBe("loading");
      expect(currentProbe().workspace.signOutFailure).toBe(false);
      await act(async () => currentProbe().workspace.signOut());
      expect(clerk.signOut).toHaveBeenCalledTimes(1);
    }
    replaceClerk(original);
    view.rerender(tree());
    expect(currentProbe().workspace.signOutFailure).toBe(true);
    expect(currentProbe().workspace.status).toBe("signed_out");
    expect(currentProbe().workspace.current().status).toBe("signed_out");
    await act(async () => currentProbe().workspace.refresh());
    expect(pending).toHaveLength(before);
    expect(currentProbe().workspace.actor).toBeNull();
    await act(async () => currentProbe().workspace.signOut());
    expect(clerk.signOut).toHaveBeenCalledTimes(2);
    expect(currentProbe().workspace.signOutFailure).toBe(false);
    expect(currentProbe().workspace.status).toBe("signed_out");
  });

  it.each(["failed", "pending"])(
    "retires the %s attempt when Clerk confirms sign-out",
    async (phase) => {
      const view = await mountReady();
      let rejectAttempt!: (cause: unknown) => void;
      clerk.signOut.mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectAttempt = reject;
          }),
      );
      let request!: Promise<void>;
      act(() => {
        request = currentProbe().workspace.signOut();
      });
      const reject = async () => {
        rejectAttempt(Error("Late failure"));
        await request;
      };
      if (phase === "failed") {
        await act(reject);
        expect(currentProbe().workspace.signOutFailure).toBe(true);
      }
      replaceClerk({
        isLoaded: true,
        isSignedIn: false,
        userId: null,
        sessionId: null,
      });
      view.rerender(tree());
      if (phase === "pending") await act(reject);
      expect(currentProbe().workspace.status).toBe("signed_out");
      expect(currentProbe().workspace.actor).toBeNull();
      expect(currentProbe().workspace.signOutFailure).toBe(false);
      expect(currentProbe().workspace.signOutPending).toBe(false);
      await act(async () => currentProbe().workspace.signOut());
      expect(clerk.signOut).toHaveBeenCalledTimes(1);
      expect(pending).toHaveLength(1);
    },
  );

  it("retains cleared content after failed sign-out and permits only explicit same-session retry", async () => {
    await mountReady();
    clerk.signOut.mockRejectedValueOnce(Error("Controlled sign-out failure"));
    const before = pending.length;
    await act(async () => currentProbe().workspace.signOut());
    expect(currentProbe().workspace.status).toBe("signed_out");
    expect(currentProbe().workspace.actor).toBeNull();
    expect(currentProbe().workspace.selectedWorkspace).toBeNull();
    expect(currentProbe().workspace.signOutFailure).toBe(true);
    expect(currentProbe().workspace.signOutPending).toBe(false);
    await act(async () => currentProbe().workspace.refresh());
    expect(pending).toHaveLength(before);
    await act(async () => currentProbe().workspace.signOut());
    expect(clerk.signOut).toHaveBeenCalledTimes(2);
    expect(currentProbe().workspace.signOutFailure).toBe(false);
    expect(currentProbe().workspace.actor).toBeNull();
    await act(async () => currentProbe().workspace.refresh());
    expect(pending).toHaveLength(before);
  });
  it("deduplicates current sign-out and ignores its late failure after a new actor signs in", async () => {
    const view = await mountReady();
    let fail!: (cause: unknown) => void;
    clerk.signOut.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    let attempt!: Promise<void>;
    act(() => {
      attempt = currentProbe().workspace.signOut();
    });
    await act(async () => currentProbe().workspace.signOut());
    expect(clerk.signOut).toHaveBeenCalledTimes(1);
    expect(currentProbe().workspace.actor).toBeNull();
    await startReplacement(view, { userId: "user-b", sessionId: "session-b" });
    await resolveBootstrap(
      1,
      bootstrap({ actor: { ...bootstrap().actor, id: "actor-b" } }),
    );
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    await act(async () => {
      fail(Error("Old session sign-out failed"));
      await attempt;
    });
    expect(currentProbe().workspace.status).toBe("ready");
    expect(currentProbe().workspace.actor?.id).toBe("actor-b");
    expect(currentProbe().workspace.signOutFailure).toBe(false);
    expect(currentProbe().workspace.signOutPending).toBe(false);
  });

  it.each(["replacement", "unmount"])(
    "denies retained sign-out before contacting Clerk after %s",
    async (change) => {
      const view = await mountReady();
      const retained = currentProbe().workspace;
      if (change === "replacement") {
        await startReplacement(view, {
          userId: "user-b",
          sessionId: "session-b",
        });
        await resolveBootstrap(
          1,
          bootstrap({ actor: { ...bootstrap().actor, id: "actor-b" } }),
        );
        await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
      } else view.unmount();
      const before = pending.length;
      await act(async () => retained.signOut());
      expect(clerk.signOut).not.toHaveBeenCalled();
      expect(pending).toHaveLength(before);
      if (change === "replacement") {
        expect(currentProbe().workspace.actor?.id).toBe("actor-b");
        expect(currentProbe().workspace.status).toBe("ready");
      }
    },
  );

  it("masks same-user replacement immediately and denies retained A callbacks", async () => {
    const view = await mountReady();
    const old = observed!.workspace;
    const oldGeneration = old.generation;

    await startReplacement(view, { sessionId: "session-b" });

    expect(observed!.workspace.status).toBe("loading");
    expect(observed!.workspace.actor).toBeNull();
    expect(observed!.workspace.selectedWorkspace).toBeNull();
    expect(observed!.workspace.current().status).toBe("loading");
    expect(observed!.workspace.generation).toBeGreaterThan(oldGeneration);
    expect(old.current().status).toBe("loading");

    await resolveBootstrap(1);
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    const bGeneration = observed!.workspace.generation;
    const callsBefore = pending.length;
    await old.refresh();
    old.clear();
    old.updatePreferenceVersion(77);
    await expect(old.selectWorkspace("workspace-b")).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(pending).toHaveLength(callsBefore);
    expect(observed!.workspace.generation).toBe(bGeneration);
    expect(observed!.workspace.preferenceVersion).toBe(3);
    expect(observed!.workspace.selectedWorkspace?.id).toBe("workspace-a");
    expect(Object.keys(observed!.workspace)).not.toContain("sessionId");
    expect(Object.keys(observed!.workspace.current())).not.toContain(
      "sessionId",
    );
    expect(
      Object.keys(observed!.workspace.current()).some((key) =>
        /epoch|binding|scope/i.test(key),
      ),
    ).toBe(false);
    expect(
      pending.every(
        (request) =>
          !request.url.includes("session-a") &&
          !request.url.includes("session-b"),
      ),
    ).toBe(true);
    expect(
      pending.every(
        (request) =>
          !String(request.init?.body).includes("session-a") &&
          !String(request.init?.body).includes("session-b"),
      ),
    ).toBe(true);
  });

  it.each(["success", "failure"] as const)(
    "does not let a held A bootstrap %s start pagination after B is ready",
    async (outcome) => {
      const view = render(tree());
      await waitFor(() => expect(pending).toHaveLength(1));
      const oldGeneration = observed!.workspace.generation;

      await startReplacement(view, { sessionId: "session-b" });
      expect(observed!.workspace.status).toBe("loading");
      await resolveBootstrap(1);
      await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
      const bGeneration = observed!.workspace.generation;

      if (outcome === "success")
        await resolveBootstrap(
          0,
          bootstrap({ nextWorkspaceCursor: "a-cursor" }),
        );
      else await resolveFetch(0, { error: "late bootstrap failure" }, 500);
      await act(async () => Promise.resolve());

      expect(pending).toHaveLength(2);
      expect(observed!.workspace.generation).toBe(bGeneration);
      expect(observed!.workspace.generation).toBeGreaterThan(oldGeneration);
      expect(observed!.workspace.status).toBe("ready");
    },
  );

  it.each([
    ["page one", "success"],
    ["page one", "failure"],
    ["page two", "success"],
    ["page two", "failure"],
  ] as const)(
    "does not publish a late A %s %s or dispatch another page",
    async (page, outcome) => {
      const view = render(tree());
      await waitFor(() => expect(pending).toHaveLength(1));
      await resolveBootstrap(0, bootstrap({ nextWorkspaceCursor: "page-one" }));
      await waitFor(() => expect(pending).toHaveLength(2));
      expect(pending[1].url).toContain("cursor=page-one");
      let stalePage = 1;

      if (page === "page two") {
        await resolveFetch(1, { items: [workspaceB], nextCursor: "page-two" });
        await waitFor(() => expect(pending).toHaveLength(3));
        expect(pending[2].url).toContain("cursor=page-two");
        stalePage = 2;
      }

      await startReplacement(view, { sessionId: "session-b" });
      const replacementBootstrap = pending.length - 1;
      await resolveBootstrap(replacementBootstrap);
      await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
      const bGeneration = observed!.workspace.generation;

      if (outcome === "success")
        await resolveFetch(stalePage, {
          items: [workspaceB],
          nextCursor: "page-three",
        });
      else await resolveFetch(stalePage, { error: "late page failure" }, 500);
      await act(async () => Promise.resolve());

      expect(pending).toHaveLength(replacementBootstrap + 1);
      expect(observed!.workspace.generation).toBe(bGeneration);
      expect(observed!.workspace.workspaces.map((row) => row.id)).toEqual([
        "workspace-a",
        "workspace-b",
      ]);
    },
  );

  it.each(["success", "failure"] as const)(
    "does not apply a pending A selection %s after B becomes ready",
    async (outcome) => {
      const view = await mountReady();
      let selection: Promise<void> | undefined;
      await act(async () => {
        selection = observed!.workspace.selectWorkspace("workspace-b");
      });
      const selectionRejected = expect(selection).rejects.toMatchObject({
        name: "AbortError",
      });
      await waitFor(() => expect(pending).toHaveLength(2));
      expect(pending[1].url).toContain("/api/identity/me/preferences");

      await startReplacement(view, { sessionId: "session-b" });
      await resolveBootstrap(2);
      await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
      const bGeneration = observed!.workspace.generation;
      const bState = observed!.workspace.current();
      const callsBeforeLateSettlement = pending.length;

      if (outcome === "success")
        await resolveFetch(1, { preferences: { version: 99 } });
      else await resolveFetch(1, { error: "late failure" }, 500);
      await selectionRejected;

      expect(observed!.workspace.generation).toBe(bGeneration);
      expect(observed!.workspace.current().selectedWorkspace?.id).toBe(
        "workspace-a",
      );
      expect(observed!.workspace.current().preferenceVersion).toBe(3);
      expect(bState.status).toBe("ready");
      expect(pending).toHaveLength(callsBeforeLateSettlement);
    },
  );

  it("requires a real session, handles loading and sign-out, and never revives A after A-B-A", async () => {
    const view = await mountReady();
    const a = observed!.workspace;
    const generationA = a.generation;

    replaceClerk({ sessionId: null });
    view.rerender(tree());
    expect(observed!.workspace.status).toBe("loading");
    expect(observed!.workspace.actor).toBeNull();

    replaceClerk({ sessionId: "session-b" });
    view.rerender(tree());
    await waitFor(() => expect(pending).toHaveLength(2));
    await resolveBootstrap(1);
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    const generationB = observed!.workspace.generation;
    expect(generationB).toBeGreaterThan(generationA);

    replaceClerk({ sessionId: "session-a" });
    view.rerender(tree());
    expect(observed!.workspace.status).toBe("loading");
    expect(observed!.workspace.current().status).toBe("loading");
    await waitFor(() => expect(pending).toHaveLength(3));
    await resolveBootstrap(2);
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    const replacementGeneration = observed!.workspace.generation;
    expect(replacementGeneration).toBeGreaterThan(generationB);
    expect(a.current().generation).not.toBe(generationA);
    expect(a.current().status).toBe("loading");

    replaceClerk({ sessionId: null });
    view.rerender(tree());
    expect(observed!.workspace.status).toBe("loading");
    expect(observed!.workspace.actor).toBeNull();

    replaceClerk({ isLoaded: false });
    view.rerender(tree());
    expect(observed!.workspace.status).toBe("loading");
    expect(observed!.workspace.current().status).toBe("loading");

    replaceClerk({ isLoaded: true, isSignedIn: false, sessionId: null });
    view.rerender(tree());
    expect(observed!.workspace.status).toBe("signed_out");
    expect(observed!.workspace.current().actor).toBeNull();
  });

  it("keeps same-session rerenders stable and applies valid current selection/preferences", async () => {
    const view = await mountReady();
    const initialGeneration = observed!.workspace.generation;

    view.rerender(tree());
    expect(observed!.workspace.status).toBe("ready");
    expect(observed!.workspace.generation).toBe(initialGeneration);
    expect(observed!.workspace.current().generation).toBe(initialGeneration);

    act(() => observed!.workspace.updatePreferenceVersion(8));
    expect(observed!.workspace.current().preferenceVersion).toBe(8);
    let selection: Promise<void> | undefined;
    await act(async () => {
      selection = observed!.workspace.selectWorkspace("workspace-b");
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(JSON.parse(String(pending[1].init?.body))).toEqual({
      selectedWorkspaceId: "workspace-b",
      version: 8,
    });
    await resolveFetch(1, { preferences: { version: 9 } });
    await selection;
    expect(observed!.workspace.status).toBe("ready");
    expect(observed!.workspace.selectedWorkspace?.id).toBe("workspace-b");
    expect(observed!.workspace.preferenceVersion).toBe(9);
    expect(observed!.workspace.generation).toBeGreaterThan(initialGeneration);
  });

  it("supports StrictMode replay, ignores stale setup work, and fences retained callbacks after unmount", async () => {
    const view = render(<StrictMode>{tree()}</StrictMode>);
    await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(2));
    const bootstrapRequests = pending.filter((request) =>
      request.url.includes("/api/identity/bootstrap"),
    );
    await resolveBootstrap(pending.indexOf(bootstrapRequests[0]));
    expect(observed!.workspace.status).not.toBe("ready");
    await resolveBootstrap(pending.indexOf(bootstrapRequests[1]));
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    const retained = observed!.workspace;

    view.unmount();
    expect(retained.current().status).not.toBe("ready");
    const before = pending.length;
    await retained.refresh();
    retained.clear();
    retained.updatePreferenceVersion(80);
    await expect(retained.selectWorkspace("workspace-b")).rejects.toMatchObject(
      {
        name: "AbortError",
      },
    );
    expect(pending).toHaveLength(before);
  });

  it("invalidates the unchanged Creative API scope and allows a fresh B request", async () => {
    const view = await mountReady();
    const oldApi = observed!.creativeApi;
    const oldKey = workspaceScopeKey(observed!.creative);
    const oldSignal = oldApi.signal;
    let oldRequest!: Promise<unknown>;

    act(() => {
      oldRequest = oldApi.request("/api/identity/workspaces", {
        method: "POST",
        body: JSON.stringify({ text: "A request" }),
      });
    });
    const oldRequestRejected = expect(oldRequest).rejects.toMatchObject({
      name: "AbortError",
    });
    await waitFor(() => expect(pending).toHaveLength(2));

    await startReplacement(view, { sessionId: "session-b" });
    expect(oldApi.isCurrent?.()).toBe(false);
    expect(oldSignal?.aborted).toBe(true);
    await resolveBootstrap(2);
    await waitFor(() => expect(observed?.workspace.status).toBe("ready"));
    expect(workspaceScopeKey(observed!.creative)).not.toBe(oldKey);

    await expect(
      oldApi.request("/api/identity/workspaces", { method: "POST" }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(pending).toHaveLength(3);

    let freshRequest!: Promise<unknown>;
    act(() => {
      freshRequest = observed!.creativeApi.request("/api/identity/workspaces");
    });
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(observed!.creativeApi.isCurrent?.()).toBe(true);

    await resolveFetch(1, { id: "old success" });
    await oldRequestRejected;
    await resolveFetch(3, { id: "fresh success" });
    await expect(freshRequest).resolves.toEqual({ id: "fresh success" });
  });
});
