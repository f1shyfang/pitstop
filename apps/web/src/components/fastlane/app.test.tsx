// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Pitstop from "./app";

const fixture = vi.hoisted(() => {
  const planningCalls: string[] = [];
  const planningFetch = vi.fn<
    (path: string, init?: RequestInit) => Promise<unknown>
  >(async (path: string, _init?: RequestInit) => {
    planningCalls.push(path);
    if (path === "/api/planning/objective")
      return { text: "Grow thoughtfully" };
    if (path === "/api/planning/threads") return { items: [] };
    if (path === "/api/planning/review-queue") return { items: [] };
    if (path === "/api/planning/requests/request-1")
      return {
        id: "request-1",
        version: 1,
        state: "running",
        errorCode: null,
        canCancel: true,
        cancellationPending: false,
      };
    if (path === "/api/planning/requests/request-1/cancel")
      return {
        id: "request-1",
        version: 2,
        state: "cancelled",
        errorCode: null,
        canCancel: false,
        cancellationPending: false,
      };
    if (path === "/api/planning/threads/thread-1")
      return { id: "thread-1", title: "Thread one", version: 1 };
    if (path === "/api/planning/threads/thread-1/messages")
      return {
        items: [
          {
            id: "message-1",
            sequence: 1,
            role: "assistant",
            text: "Working",
            intent: "general",
            requestId: "request-1",
            requestState: "running",
          },
        ],
        nextBeforeSequence: null,
      };
    return {};
  });
  return {
    keySequence: 0,
    sessionId: "session-a",
    path: "/home",
    state: {
      status: "ready" as "ready" | "loading" | "signed_out" | "error",
      actor: {
        id: "actor-1",
        displayName: "Ari Account",
        email: "ari@example.test",
      } as { id: string; displayName: string; email: string } | null,
      workspaces: [{ id: "workspace-1", name: "Studio", role: "owner" }],
      selectedWorkspace: {
        id: "workspace-1",
        name: "Studio",
        role: "owner",
      } as { id: string; name: string; role: string } | null,
      generation: 1,
      selectWorkspace: vi.fn(async () => undefined),
      refresh: vi.fn(async () => undefined),
      clear: vi.fn(),
      signOut: () => fixture.signOut(),
      current: () => fixture.state,
    },
    planningCalls,
    planningFetch,
    signOut: vi.fn(async () => undefined),
  };
});

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: fixture.sessionId,
  }),
  useClerk: () => ({ signOut: fixture.signOut }),
  useUser: () => ({ user: null, isLoaded: true }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement("a", { href, ...props }, children),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => fixture.path,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.state,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => `test-key-${++fixture.keySequence}`,
  usePlanningWorkspace: () => ({ generation: fixture.state.generation }),
  usePlanningFetch: () => fixture.planningFetch,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", () => ({ Settings: () => <div>Settings content</div> }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fixture.path = "/home";
  fixture.sessionId = "session-a";
  fixture.keySequence = 0;
  fixture.state.status = "ready";
  fixture.state.actor = {
    id: "actor-1",
    displayName: "Ari Account",
    email: "ari@example.test",
  };
  fixture.state.workspaces = [
    { id: "workspace-1", name: "Studio", role: "owner" },
  ];
  fixture.state.selectedWorkspace = {
    id: "workspace-1",
    name: "Studio",
    role: "owner",
  };
  fixture.state.generation = 1;
  fixture.planningCalls.splice(0);
  fixture.planningFetch.mockClear();
  vi.clearAllMocks();
});

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

describe("MVP shell", () => {
  it("creates a first workspace at the Guido entry and opens the console only after bootstrap is ready", async () => {
    fixture.path = "/home/new";
    fixture.state.selectedWorkspace = null;
    fixture.state.workspaces = [];
    let finishRefresh!: () => void;
    fixture.state.refresh.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finishRefresh = () => resolve(undefined);
        }),
    );
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            data: { workspace: { id: "first-workspace", name: "My studio" } },
          }),
          {
            status: 201,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<Pitstop />);
    expect(
      screen.getByRole("heading", { name: "Set up your workspace" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "My studio" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(fixture.state.refresh).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/identity/workspaces",
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      name: "My studio",
      operationId: expect.any(String),
    });

    fixture.state.status = "loading";
    view.rerender(<Pitstop />);
    expect(screen.queryByRole("textbox", { name: "Message Guido" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Loading your workspace…",
    );

    await act(async () => {
      fixture.state.status = "ready";
      fixture.state.generation += 2;
      fixture.state.selectedWorkspace = {
        id: "first-workspace",
        name: "My studio",
        role: "owner",
      };
      fixture.state.workspaces = [fixture.state.selectedWorkspace];
      finishRefresh();
    });
    view.rerender(<Pitstop />);
    expect(
      screen.getByRole("heading", { name: "What should we work on?" }),
    ).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message Guido" })).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Set up your workspace" }),
    ).toBeNull();
    expect(fixture.path).toBe("/home/new");
  });

  it("keeps workspace setup visible when creation fails", async () => {
    fixture.path = "/home/new";
    fixture.state.selectedWorkspace = null;
    fixture.state.workspaces = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: "CONFLICT",
                message: "Try another workspace name.",
              },
            }),
            { status: 409 },
          ),
      ),
    );
    render(<Pitstop />);
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "My studio" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await screen.findByText("Try another workspace name.");
    expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message Guido" })).toBeNull();
    expect(fixture.state.refresh).not.toHaveBeenCalled();
  });

  it("removes Billing and referral sales UI while keeping account, workspace and pilot copy", () => {
    render(<Pitstop />);
    expect(screen.getByText("Checking Pilot status…")).toBeTruthy();
    expect(screen.queryByText("FREE pilot")).toBeNull();
    expect(screen.queryByText("Usage is not available here yet.")).toBeNull();
    expect(screen.queryByText(/billing/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /refer/i })).toBeNull();
    expect(screen.queryByText("Growth")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /Studio/ }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Analytics")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /pick a plan/i })).toBeNull();
  });

  it("keeps no-workspace account controls and offers workspace creation without invitation guidance", () => {
    fixture.state.selectedWorkspace = null;
    fixture.state.workspaces = [];
    render(<Pitstop />);
    expect(
      screen.getByRole("heading", { name: "Choose a workspace" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Create a workspace" })
        .getAttribute("href"),
    ).toBe("/settings/workspaces");
    expect(
      screen.getByRole("link", { name: "Account" }).getAttribute("href"),
    ).toBe("/settings/account");
    expect(screen.queryByText(/invitation/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ari Account/ }));
    expect(screen.getByRole("link", { name: /Settings/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(fixture.signOut).toHaveBeenCalledTimes(1);
  });

  it("keeps Home composer and Thread cancellation while omitting the expired-plan notice", async () => {
    const home = render(<Pitstop />);
    expect(screen.getByRole("heading", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message Guido" })).toBeTruthy();
    expect(screen.queryByText("Plan ended.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Pick a plan" })).toBeNull();
    home.unmount();

    fixture.path = "/home/planning/thread-1";
    render(<Pitstop />);
    await screen.findByText("Working");
    expect(screen.getByRole("textbox", { name: "Message Guido" })).toBeTruthy();
    expect(screen.queryByText("Plan ended.")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel request" }),
    );
    await waitFor(() =>
      expect(fixture.planningCalls).toContain(
        "/api/planning/requests/request-1/cancel",
      ),
    );
    expect(screen.queryByRole("link", { name: "Pick a plan" })).toBeNull();
    expect(
      fixture.planningCalls.some((path) => /billing|checkout/i.test(path)),
    ).toBe(false);
  });
});

const originalPlanningFetch = fixture.planningFetch.getMockImplementation();
beforeEach(() => {
  if (originalPlanningFetch)
    fixture.planningFetch.mockImplementation(originalPlanningFetch);
});
function relayStatus(overrides = {}) {
  return {
    id: "request-1",
    version: 1,
    state: "running",
    errorCode: null,
    cancellationPending: false,
    canCancel: true,
    ...overrides,
  };
}
function relayTransport(
  handler: (path: string, init?: RequestInit) => unknown,
) {
  fixture.path = "/home/planning/thread-1";
  fixture.planningFetch.mockImplementation(
    async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/planning/requests/"))
        return await handler(path, init);
      if (!originalPlanningFetch) throw Error("Missing transport");
      return originalPlanningFetch(path, init);
    },
  );
}
it("does not present a 202 cancellation acknowledgement as a terminal cancellation", async () => {
  relayTransport(async (_path, init) =>
    init?.method === "POST"
      ? relayStatus({ version: 2, cancellationPending: true, canCancel: false })
      : relayStatus(),
  );
  render(<Pitstop />);
  await screen.findByText("Working");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText(/Cancellation requested.*awaiting reconciliation/);
  expect(
    screen.queryByText(
      "The request was cancelled in Planning. A provider call already in progress may still finish externally.",
    ),
  ).toBeNull();
  expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
});
it("reads terminal request state even when no assistant message was appended", async () => {
  let state = relayStatus();
  relayTransport(async () => state);
  render(<Pitstop />);
  await screen.findByText("Working");
  state = relayStatus({
    version: 2,
    state: "failed",
    errorCode: "GATEWAY_FAILED",
    canCancel: false,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText(/failed.*GATEWAY_FAILED/);
  expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
});
it("offers supported cancellation of failed unknown work without an execution retry", async () => {
  relayTransport(async () =>
    relayStatus({
      version: 3,
      state: "failed",
      errorCode: "OUTCOME_UNKNOWN",
      canCancel: true,
    }),
  );
  render(<Pitstop />);
  await screen.findByText("Working");
  await screen.findByText(/failed.*OUTCOME_UNKNOWN/);
  expect(screen.getByRole("button", { name: "Cancel request" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Retry execution/ })).toBeNull();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const cancellationCalls = () =>
  fixture.planningFetch.mock.calls.filter(
    ([path, init]) => path.endsWith("/cancel") && init?.method === "POST",
  );
it("retains the original cancellation key and body after loss and failed status readback", async () => {
  let failed = false;
  relayTransport(async (_path, init) => {
    if (init?.method === "POST") {
      failed = true;
      throw Error("Lost cancel reply");
    }
    if (failed) throw Error("Status read unavailable");
    return relayStatus();
  });
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText("Lost cancel reply");
  fireEvent.click(screen.getByRole("button", { name: "Retry request status" }));
  await screen.findByText("Status read unavailable");
  fireEvent.click(
    screen.getByRole("button", { name: "Retry exact cancellation" }),
  );
  await waitFor(() => expect(cancellationCalls()).toHaveLength(2));
  expect(cancellationCalls()[0]?.[1]).toEqual(cancellationCalls()[1]?.[1]);
  expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
});
it("reconciles a lost reply from authoritative status without another write", async () => {
  let committed = false;
  relayTransport(async (_path, init) => {
    if (init?.method === "POST") {
      committed = true;
      throw Error("Lost cancel reply");
    }
    return committed
      ? relayStatus({ version: 2, state: "cancelled", canCancel: false })
      : relayStatus();
  });
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText("Lost cancel reply");
  fireEvent.click(screen.getByRole("button", { name: "Retry request status" }));
  await screen.findByText("cancelled", { exact: true });
  expect(
    screen.queryByRole("button", { name: "Retry exact cancellation" }),
  ).toBeNull();
  expect(cancellationCalls()).toHaveLength(1);
});
it("ignores a held pre-cancel status read after a newer cancellation receipt", async () => {
  const old = deferred<unknown>();
  let reads = 0;
  relayTransport(async (_path, init) => {
    if (init?.method === "POST")
      return relayStatus({ version: 2, state: "cancelled", canCancel: false });
    return ++reads === 1 ? relayStatus() : old.promise;
  });
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Cancel request" });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
  await screen.findByText("cancelled", { exact: true });
  await act(async () => old.resolve(relayStatus()));
  expect(screen.getByText("cancelled", { exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
});
it("does not replace a newer request status with stale thread-message hints", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const page = deferred<unknown>();
  let current = relayStatus();
  relayTransport(async (_path, init) =>
    init?.method === "POST"
      ? relayStatus({ version: 2, state: "cancelled", canCancel: false })
      : current,
  );
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) =>
    path.includes("afterSequence=") ? page.promise : transport?.(path, init),
  );
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Cancel request" });
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
  await screen.findByText("cancelled", { exact: true });
  current = relayStatus({ version: 2, state: "cancelled", canCancel: false });
  await act(async () =>
    page.resolve({
      items: [
        {
          id: "message-new",
          sequence: 2,
          role: "assistant",
          text: "Late saved content",
          intent: "general",
          requestId: "request-1",
          requestState: "running",
        },
      ],
    }),
  );
  await screen.findByText("Late saved content");
  expect(screen.getAllByText("cancelled", { exact: true })).toHaveLength(1);
  expect(screen.queryByText("running", { exact: true })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
});
it("polls a pending acknowledgement to a terminal state without an assistant message", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let current = relayStatus();
  relayTransport(async (_path, init) => {
    if (init?.method === "POST")
      current = relayStatus({
        version: 2,
        state: "pending",
        cancellationPending: true,
        canCancel: false,
      });
    return current;
  });
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) =>
    path.includes("afterSequence=") ? { items: [] } : transport?.(path, init),
  );
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText(/Cancellation requested.*awaiting reconciliation/);
  current = relayStatus({ version: 3, state: "cancelled", canCancel: false });
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  await screen.findByText("cancelled", { exact: true });
  expect(cancellationCalls()).toHaveLength(1);
  expect(screen.queryByText(/awaiting reconciliation/)).toBeNull();
});
it("keeps unknown work unresolved while its cancellation awaits reconciliation", async () => {
  relayTransport(async (_path, init) =>
    relayStatus({
      version: init?.method === "POST" ? 4 : 3,
      state: "failed",
      errorCode: "OUTCOME_UNKNOWN",
      canCancel: init?.method !== "POST",
      cancellationPending: init?.method === "POST",
    }),
  );
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText(/Cancellation requested.*awaiting reconciliation/);
  expect(screen.getByText(/failed.*OUTCOME_UNKNOWN/)).toBeTruthy();
  expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
  expect(
    fixture.planningFetch.mock.calls.some(([path]) => path.endsWith("/retry")),
  ).toBe(false);
});
it.each(["workspace", "actor", "generation", "role", "session", "thread"])(
  "fences a held cancellation across a %s change",
  async (change) => {
    const post = deferred<unknown>();
    relayTransport(async (_path, init) =>
      init?.method === "POST" ? post.promise : relayStatus(),
    );
    const transport = fixture.planningFetch.getMockImplementation();
    fixture.planningFetch.mockImplementation(async (path, init) => {
      if (path === "/api/planning/threads/thread-2")
        return { id: "thread-2", title: "New thread", version: 1 };
      if (path === "/api/planning/threads/thread-2/messages")
        return { items: [], nextBeforeSequence: null };
      return transport?.(path, init);
    });
    const view = render(<Pitstop />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel request" }),
    );
    await waitFor(() => expect(cancellationCalls()).toHaveLength(1));
    if (change === "session") fixture.sessionId = "session-b";
    else if (change === "thread") fixture.path = "/home/planning/thread-2";
    else if (change === "actor")
      fixture.state.actor = {
        id: "actor-b",
        displayName: "Other actor",
        email: "other@example.test",
      };
    else if (change === "generation") fixture.state.generation++;
    else
      fixture.state.selectedWorkspace = {
        id: "workspace-1",
        name: "Studio",
        role: "owner",
        ...(change === "workspace"
          ? { id: "workspace-b" }
          : { role: "member" }),
      };
    view.rerender(<Pitstop />);
    if (change === "thread")
      await screen.findByRole("heading", { name: "New thread" });
    await act(async () =>
      post.resolve(
        relayStatus({ version: 9, state: "cancelled", canCancel: false }),
      ),
    );
    expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
    expect(
      screen.queryByText(/The request was cancelled in Planning/),
    ).toBeNull();
  },
);
it("surfaces status denial and preserves the pending cancellation without another automatic write", async () => {
  let deny = false;
  relayTransport(async (_path, init) => {
    if (init?.method === "POST") {
      deny = true;
      throw Error("Lost reply");
    }
    if (deny)
      throw Object.assign(Error("Request access changed"), { status: 403 });
    return relayStatus();
  });
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText("Lost reply");
  fireEvent.click(screen.getByRole("button", { name: "Retry request status" }));
  await screen.findByText("Request access changed");
  expect(
    screen.queryByRole("button", { name: "Retry exact cancellation" }),
  ).toBeNull();
  expect(cancellationCalls()).toHaveLength(1);
});

it("refuses a malformed cancellation response and retains an exact recovery intent", async () => {
  relayTransport(async (_path, init) =>
    init?.method === "POST" ? {} : relayStatus(),
  );
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText(/Request status could not be verified/);
  expect(
    screen.getByRole("button", { name: "Retry exact cancellation" }),
  ).toBeTruthy();
  expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
});
it("serializes repeated cancellation clicks before React renders", async () => {
  const post = deferred<unknown>();
  relayTransport(async (_path, init) =>
    init?.method === "POST" ? post.promise : relayStatus(),
  );
  render(<Pitstop />);
  const button = await screen.findByRole("button", { name: "Cancel request" });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(cancellationCalls()).toHaveLength(1);
  await act(async () =>
    post.resolve(
      relayStatus({ version: 2, state: "cancelled", canCancel: false }),
    ),
  );
  await screen.findByText("cancelled", { exact: true });
});
it("rejects contradictory data at the same authoritative request version", async () => {
  let current = relayStatus();
  relayTransport(async () => current);
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Cancel request" });
  current = relayStatus({ state: "cancelled", canCancel: false });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText(/same request version returned conflicting status/);
  expect(screen.queryByText("cancelled", { exact: true })).toBeNull();
});
it("does not let an old thread load overwrite the newly selected thread", async () => {
  const old = deferred<unknown>();
  fixture.path = "/home/planning/thread-1";
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1/messages") return old.promise;
    if (path === "/api/planning/threads/thread-2")
      return { id: "thread-2", title: "Current thread", version: 1 };
    if (path === "/api/planning/threads/thread-2/messages")
      return {
        items: [
          {
            id: "new",
            sequence: 1,
            role: "user",
            text: "Current message",
            intent: "general",
          },
        ],
        nextBeforeSequence: null,
      };
    return originalPlanningFetch?.(path, init);
  });
  const view = render(<Pitstop />);
  fixture.path = "/home/planning/thread-2";
  view.rerender(<Pitstop />);
  await screen.findByText("Current message");
  await act(async () =>
    old.resolve({
      items: [
        {
          id: "old",
          sequence: 1,
          role: "user",
          text: "Old held message",
          intent: "general",
          requestId: "request-1",
          requestState: "pending",
        },
      ],
      nextBeforeSequence: null,
    }),
  );
  expect(screen.queryByText("Old held message")).toBeNull();
  expect(screen.getByRole("heading", { name: "Current thread" })).toBeTruthy();
});
it("fetches an appended assistant answer when status reaches succeeded before the message poll", async () => {
  relayTransport(async () =>
    relayStatus({ version: 2, state: "succeeded", canCancel: false }),
  );
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) =>
    path.includes("afterSequence=")
      ? {
          items: [
            {
              id: "answer",
              sequence: 2,
              role: "assistant",
              text: "Saved real-path answer",
              intent: "general",
              requestId: "request-1",
              requestState: "succeeded",
            },
          ],
        }
      : transport?.(path, init),
  );
  render(<Pitstop />);
  await screen.findByText("Saved real-path answer");
  expect(screen.getAllByText("succeeded", { exact: true })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
});
it("accepts the existing terminal legacy cancellation shape without a Pilot pending field", async () => {
  const { cancellationPending: _pending, ...legacy } = relayStatus({
    version: 2,
    state: "cancelled",
    canCancel: false,
  });
  relayTransport(async (_path, init) =>
    init?.method === "POST" ? legacy : relayStatus(),
  );
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel request" }),
  );
  await screen.findByText("cancelled", { exact: true });
  expect(screen.queryByText(/awaiting reconciliation/)).toBeNull();
});
