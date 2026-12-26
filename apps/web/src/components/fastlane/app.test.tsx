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
            role: "user",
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
  usePlanningWorkspace: () => ({
    generation: fixture.state.generation,
    isCurrent: (generation: number) => generation === fixture.state.generation,
  }),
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
        id: change === "workspace" ? "workspace-b" : "workspace-1",
        name: "Studio",
        role: change === "workspace" ? "owner" : "member",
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

it("retries the same workspace chat rename after a lost response and requires a reload on conflict", async () => {
  fixture.path = "/home/planning/thread-1";
  const title = `x${"🎤".repeat(119)}`;
  const writes: RequestInit[] = [];
  let current = { id: "thread-1", title: "Thread one", version: 1 };
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1") {
      if (init?.method !== "PATCH") return current;
      writes.push(init);
      if (writes.length === 1) {
        current = { ...current, title, version: 2 };
        throw Error("Response lost");
      }
      if (writes.length === 2) return current;
      current = { ...current, title: "Changed elsewhere", version: 3 };
      throw Object.assign(Error("Conflict"), { status: 409 });
    }
    return originalPlanningFetch?.(path, init);
  });
  render(<Pitstop />);
  fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
  const input = screen.getByRole("textbox", {
    name: "Chat name",
  }) as HTMLInputElement;
  expect(input.maxLength).not.toBe(120);
  fireEvent.change(input, { target: { value: title } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("dialog").textContent).toContain("Retry");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText(title);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(JSON.parse(String(writes[1].body))).toEqual({
    title,
    expectedVersion: 1,
  });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Chat name" }), {
    target: { value: "My update" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reload chat" }));
  await screen.findByText("Changed elsewhere");
  expect(writes).toHaveLength(3);
});

it.each(["available", "missing", "revoked"])(
  "rechecks membership for a protected chat link with %s access",
  async (mode) => {
    fixture.path = "/home/planning/thread-1";
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", {
      clipboard: mode === "missing" ? undefined : { writeText },
    });
    let reads = 0;
    fixture.planningFetch.mockImplementation(async (path, init) => {
      if (
        path === "/api/planning/threads/thread-1" &&
        ++reads > 1 &&
        mode === "revoked"
      )
        throw Object.assign(Error("Access lost"), { status: 404 });
      return originalPlanningFetch?.(path, init);
    });
    render(<Pitstop />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    const url = window.location.origin + fixture.path;
    if (mode === "available") {
      await screen.findByText("Chat link copied.");
      expect(writeText).toHaveBeenCalledWith(url);
    } else if (mode === "missing") {
      expect(await screen.findByDisplayValue(url)).toBeTruthy();
    } else {
      await screen.findByRole("button", { name: "Retry chat history" });
      expect(screen.queryByText("Working")).toBeNull();
      expect(screen.queryByDisplayValue(url)).toBeNull();
      expect(writeText).not.toHaveBeenCalled();
    }
    expect(reads).toBe(2);
  },
);

it.each(["allowed", "blocked", "revoked", "wrong thread", "stale session"])(
  "starts clipboard.write during the gesture and gates the promised chat link on verification (%s)",
  async (mode) => {
    fixture.path = "/home/planning/thread-1";
    const url = window.location.origin + fixture.path;
    let finish!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    const check = new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    let reads = 0;
    fixture.planningFetch.mockImplementation(async (path, init) => {
      if (path === "/api/planning/threads/thread-1" && ++reads === 2)
        return check;
      return originalPlanningFetch?.(path, init);
    });
    let data!: Promise<Blob>;
    class Item {
      constructor(values: Record<string, Promise<Blob>>) {
        data = values["text/plain"];
      }
    }
    vi.stubGlobal("ClipboardItem", Item);
    const written = vi.fn();
    const write = vi.fn(async () => {
      if (mode === "blocked") throw Error("Clipboard permission denied");
      const blob = await data;
      const reader = new FileReader();
      reader.onload = () => written(reader.result);
      reader.readAsText(blob);
    });
    vi.stubGlobal("navigator", { clipboard: { write } });
    const view = render(<Pitstop />);
    const copy = await screen.findByRole("button", { name: "Copy link" });
    fireEvent.click(copy);
    // The browser consumes transient activation before the next async turn.
    expect(write).toHaveBeenCalledTimes(1);
    expect(data).toBeInstanceOf(Promise);
    expect(screen.queryByDisplayValue(url)).toBeNull();
    expect(written).not.toHaveBeenCalled();
    if (mode === "stale session") {
      fixture.sessionId = "session-b";
      view.rerender(<Pitstop />);
    }
    await act(async () => {
      if (mode === "revoked")
        fail(Object.assign(Error("Access lost"), { status: 404 }));
      else finish({ id: mode === "wrong thread" ? "other" : "thread-1" });
    });
    if (mode === "allowed") {
      await screen.findByText("Chat link copied.");
      await waitFor(() => expect(written).toHaveBeenCalledWith(url));
    } else if (mode === "blocked") {
      expect(await screen.findByDisplayValue(url)).toBeTruthy();
    } else {
      await expect(data).rejects.toThrow();
      expect(written).not.toHaveBeenCalled();
      expect(screen.queryByDisplayValue(url)).toBeNull();
      expect(screen.queryByText("Chat link copied.")).toBeNull();
    }
  },
);

it.each(["Image", "Video", "Script", "Campaign", "General"])(
  "creates a workspace thread before sending the selected %s intent",
  async (choice) => {
    fixture.path = "/home/planning/new";
    const writes: Array<[string, unknown]> = [];
    fixture.planningFetch.mockImplementation(async (path, init) => {
      if (init?.method === "POST") {
        writes.push([path, JSON.parse(String(init.body))]);
        return { id: "saved-thread" };
      }
      return originalPlanningFetch?.(path, init);
    });
    render(<Pitstop />);
    const editor = await screen.findByRole("textbox", {
      name: "Message Guido",
    });
    const intent = choice === "General" ? "Image" : choice;
    const chip = screen.getByRole("button", { name: intent });
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    if (choice === "General")
      fireEvent.click(
        screen.getByRole("button", { name: "Remove image intent" }),
      );
    fireEvent.change(editor, { target: { value: "Remember this" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(writes).toEqual([
        ["/api/planning/threads", { title: "New chat" }],
        [
          "/api/planning/threads/saved-thread/messages",
          { text: "Remember this", intent: choice.toLowerCase() },
        ],
      ]),
    );
  },
);

it("does not let repeated older history clicks race the chat cursor", async () => {
  fixture.path = "/home/planning/thread-1";
  let finish!: (result: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const message = (sequence: number) => ({
    id: String(sequence),
    sequence,
    role: "user",
    text: `Entry ${sequence}`,
    intent: "general",
  });
  let reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.endsWith("/messages"))
      return { items: [message(3)], nextBeforeSequence: 3 };
    if (path.endsWith("/messages?beforeSequence=3")) {
      reads++;
      return pending;
    }
    return originalPlanningFetch?.(path, init);
  });
  render(<Pitstop />);
  const older = await screen.findByRole("button", {
    name: "Load older messages",
  });
  fireEvent.click(older);
  fireEvent.click(older);
  expect(reads).toBe(1);
  finish({ items: [message(1), message(2)], nextBeforeSequence: null });
  await screen.findByText("Entry 1");
  expect(
    screen.getAllByText(/^Entry /).map((item) => item.textContent),
  ).toEqual(["Entry 1", "Entry 2", "Entry 3"]);
  expect(
    screen.queryByRole("button", { name: "Load older messages" }),
  ).toBeNull();
});

it("allows retry after a failed chat read and withholds chat controls until recovery", async () => {
  fixture.path = "/home/planning/thread-1";
  let reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1/messages" && ++reads === 1)
      throw Error("Controlled history outage");
    return originalPlanningFetch?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByText("Controlled history outage");
  expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message Guido" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry chat history" }));
  await screen.findByText("Working");
  expect(screen.queryByText("Controlled history outage")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message Guido" })).toBeTruthy();
  expect(reads).toBe(2);
});
it("does not display a response from a different chat", async () => {
  fixture.path = "/home/planning/thread-1";
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1")
      return { id: "thread-2", title: "Other thread", version: 2 };
    return originalPlanningFetch?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Retry chat history" });
  expect(screen.queryByText("Other thread")).toBeNull();
  expect(screen.queryByText("Working")).toBeNull();
});
it("recovers the final answer after an older message poll overlaps success", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const held = deferred<unknown>();
  let current = relayStatus(),
    messageReads = 0;
  relayTransport(async () => current);
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.includes("afterSequence=")) {
      messageReads++;
      if (messageReads === 1) return held.promise;
      return {
        items: [
          {
            id: "final-answer",
            sequence: 2,
            role: "assistant",
            text: "Final saved answer",
            intent: "general",
            requestId: "request-1",
            requestState: "succeeded",
          },
        ],
      };
    }
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Cancel request" });
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  expect(messageReads).toBe(1);
  current = relayStatus({ version: 2, state: "succeeded", canCancel: false });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText("succeeded", { exact: true });
  await act(async () => held.resolve({ items: [] }));
  await screen.findByText("Final saved answer");
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await act(async () => {
    vi.advanceTimersByTime(9000);
  });
  expect(messageReads).toBe(2);
  expect(screen.getAllByText("Final saved answer")).toHaveLength(1);
});

it("can finish loading a succeeded request after a message failure and a partial page", async () => {
  relayTransport(async () =>
    relayStatus({ version: 2, state: "succeeded", canCancel: false }),
  );
  const transport = fixture.planningFetch.getMockImplementation();
  let reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.endsWith("afterSequence=1")) {
      if (++reads === 1) throw Error("Messages briefly unavailable");
      return {
        items: [
          {
            id: "ask",
            sequence: 2,
            role: "user",
            text: "Other question",
            intent: "general",
          },
        ],
        nextAfterSequence: 2,
      };
    }
    if (path.endsWith("afterSequence=2"))
      return {
        items: [
          {
            id: "answer",
            sequence: 3,
            role: "assistant",
            text: "Recovered final answer",
            intent: "general",
            requestId: "request-1",
            requestState: "succeeded",
          },
        ],
        nextAfterSequence: null,
      };
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByText("Messages briefly unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry new messages" }));
  await screen.findByText("Other question");
  expect(screen.queryByText("Messages briefly unavailable")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Load more new messages" }),
  );
  await screen.findByText("Recovered final answer");
  expect(
    screen.queryByRole("button", { name: "Load more new messages" }),
  ).toBeNull();
  expect(screen.getAllByText("succeeded", { exact: true })).toHaveLength(1);
});
it("rechecks the missing answer at the same successful request version", async () => {
  relayTransport(async () =>
    relayStatus({ version: 2, state: "succeeded", canCancel: false }),
  );
  const transport = fixture.planningFetch.getMockImplementation();
  let reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.includes("afterSequence="))
      return {
        items:
          ++reads === 1
            ? []
            : [
                {
                  id: "answer",
                  sequence: 2,
                  role: "assistant",
                  text: "Delayed answer",
                  intent: "general",
                  requestId: "request-1",
                  requestState: "succeeded",
                },
              ],
      };
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByText("succeeded", { exact: true });
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText("Delayed answer");
  expect(reads).toBe(2);
});
it("advances through a filtered message page using the server cursor", async () => {
  relayTransport(async () =>
    relayStatus({ version: 2, state: "succeeded", canCancel: false }),
  );
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.endsWith("afterSequence=1"))
      return { items: [], nextAfterSequence: 51 };
    if (path.endsWith("afterSequence=51"))
      return {
        items: [
          {
            id: "answer",
            sequence: 52,
            role: "assistant",
            text: "Answer after filtered page",
            intent: "general",
            requestId: "request-1",
            requestState: "succeeded",
          },
        ],
        nextAfterSequence: null,
      };
    return transport?.(path, init);
  });
  render(<Pitstop />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more new messages" }),
  );
  await screen.findByText("Answer after filtered page");
  expect(
    screen.queryByRole("button", { name: "Load more new messages" }),
  ).toBeNull();
});
it("retries only the history read after sending a message", async () => {
  fixture.path = "/home/planning/thread-1";
  let posts = 0,
    reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1/messages") {
      if (init?.method === "POST") {
        posts++;
        return { id: "saved" };
      }
      if (++reads === 2) throw Error("Latest history unavailable");
      if (reads === 3)
        return {
          items: [
            {
              id: "saved",
              text: "Saved once",
              intent: "general",
              role: "user",
              sequence: 2,
            },
          ],
          nextBeforeSequence: null,
        };
    }
    return originalPlanningFetch?.(path, init);
  });
  render(<Pitstop />);
  const input = await screen.findByRole("textbox", { name: "Message Guido" });
  fireEvent.change(input, { target: { value: "Saved once" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("Latest history unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry chat history" }));
  await screen.findByText("Saved once");
  expect(posts).toBe(1);
  expect(reads).toBe(3);
  expect(screen.queryByText("Latest history unavailable")).toBeNull();
});
it("hides restricted answers, pauses message reads and allows deliberate status recovery", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let allowed = true,
    reads = 0;
  relayTransport(async () => {
    if (!allowed)
      throw Object.assign(Error("Answer is unavailable."), { status: 404 });
    return relayStatus({ version: 3, state: "succeeded", canCancel: false });
  });
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path === "/api/planning/threads/thread-1/messages")
      return {
        items: [
          {
            id: "q",
            sequence: 1,
            role: "user",
            text: "Question",
            intent: "general",
            requestId: "request-1",
            requestState: "succeeded",
          },
          {
            id: "a",
            sequence: 2,
            role: "assistant",
            text: "Scoped answer",
            intent: "general",
            requestId: "request-1",
            requestState: "succeeded",
          },
        ],
        nextBeforeSequence: null,
      };
    if (path.includes("afterSequence=")) {
      reads++;
      return { items: [] };
    }
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByText("Scoped answer");
  allowed = false;
  fireEvent.click(
    await screen.findByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText("Answer is unavailable.");
  expect(screen.queryByText("Scoped answer")).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(9000);
  });
  expect(reads).toBe(0);
  allowed = true;
  fireEvent.click(screen.getByRole("button", { name: "Retry request status" }));
  await screen.findByText("Scoped answer");
});
it("stops automatic polling and stale cancellation notices when a pending request becomes unavailable", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let allowed = true,
    reads = 0;
  relayTransport(async () => {
    if (!allowed)
      throw Object.assign(Error("Access changed."), { status: 403 });
    return relayStatus({
      version: 2,
      cancellationPending: true,
      canCancel: false,
    });
  });
  const transport = fixture.planningFetch.getMockImplementation();
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.includes("afterSequence=")) {
      reads++;
      return { items: [] };
    }
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByText(/Cancellation requested/);
  allowed = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText("Access changed.");
  await act(async () => {
    vi.advanceTimersByTime(9000);
  });
  expect(reads).toBe(0);
  expect(screen.queryByText(/Cancellation requested/)).toBeNull();
});
it("withdraws chat contents when reading newer messages loses access", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  relayTransport(async () => relayStatus());
  const transport = fixture.planningFetch.getMockImplementation();
  let reads = 0;
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.includes("afterSequence=")) {
      reads++;
      throw Object.assign(Error("Chat access changed."), { status: 404 });
    }
    return transport?.(path, init);
  });
  render(<Pitstop />);
  await screen.findByRole("button", { name: "Cancel request" });
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  await screen.findByText("Chat access changed.");
  expect(screen.queryByText("Working")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message Guido" })).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(9000);
  });
  expect(reads).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry chat history" }));
  await screen.findByText("Working");
});
it("rechecks a newer answer after a held post-send snapshot replaces the thread", async () => {
  let done = false,
    pages = 0,
    answerReads = 0;
  const reload = deferred<unknown>();
  relayTransport(async () =>
    done
      ? relayStatus({ version: 2, state: "succeeded", canCancel: false })
      : relayStatus(),
  );
  const transport = fixture.planningFetch.getMockImplementation();
  const first = {
    id: "first",
    sequence: 1,
    role: "user",
    text: "Earlier question",
    intent: "general",
    requestId: "request-1",
    requestState: "running",
  };
  const second = {
    id: "second",
    sequence: 2,
    role: "user",
    text: "Next question",
    intent: "general",
  };
  const answer = {
    id: "answer",
    sequence: 3,
    role: "assistant",
    text: "Current answer",
    intent: "general",
    requestId: "request-1",
    requestState: "succeeded",
  };
  fixture.planningFetch.mockImplementation(async (path, init) => {
    if (path.endsWith("/messages")) {
      if (init?.method === "POST") return { message: second };
      if (++pages === 1) return { items: [first], nextBeforeSequence: null };
      return reload.promise;
    }
    if (path.includes("afterSequence=")) {
      answerReads++;
      return { items: [second, answer], nextAfterSequence: null };
    }
    return transport?.(path, init);
  });
  render(<Pitstop />);
  const input = await screen.findByRole("textbox", { name: "Message Guido" });
  fireEvent.change(input, { target: { value: second.text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(pages).toBe(2));
  done = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh request status" }),
  );
  await screen.findByText(answer.text);
  await act(async () =>
    reload.resolve({ items: [first, second], nextBeforeSequence: null }),
  );
  await screen.findByText(answer.text);
  expect(screen.getAllByText(second.text)).toHaveLength(1);
  expect(answerReads).toBe(2);
});
it.each([true, false])(
  "retains an exact pending cancellation through older history and denial %s",
  async (initiallyDenied) => {
    let sent = false;
    let restricted = false;
    const held = deferred<unknown>();
    const statusRead = vi.fn();
    const keys: string[] = [];
    relayTransport(async (_path, init) => {
      if (init?.method === "POST") {
        const key = new Headers(init.headers).get("Idempotency-Key");
        if (key) keys.push(key);
        throw Error("Lost reply");
      }
      if (restricted && sent) {
        statusRead();
        return held.promise;
      }
      if (restricted)
        throw Object.assign(Error("Request restricted."), { status: 404 });
      return relayStatus();
    });
    const transport = fixture.planningFetch.getMockImplementation();
    const first = {
      id: "first",
      sequence: 1,
      role: "user",
      text: "Oldest question",
      intent: "general",
      requestId: "request-1",
      requestState: "running",
    };
    const messages = Array.from({ length: 50 }, (_, index) => ({
      id: String(index + 2),
      sequence: index + 2,
      role: "user",
      intent: "general",
      text: `Later ${index + 2}`,
    }));
    fixture.planningFetch.mockImplementation(async (path, init) => {
      if (path.endsWith("/messages")) {
        if (init?.method === "POST") {
          sent = true;
          return { message: messages.at(-1) };
        }
        return {
          items: sent ? messages : [first, ...messages.slice(0, 49)],
          nextBeforeSequence: sent ? 2 : null,
        };
      }
      if (path.includes("beforeSequence=2"))
        return { items: [first], nextBeforeSequence: null };
      return transport?.(path, init);
    });
    render(<Pitstop />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel request" }),
    );
    await screen.findByText("Lost reply");
    if (initiallyDenied) {
      restricted = true;
      fireEvent.click(
        screen.getByRole("button", { name: "Retry request status" }),
      );
      await screen.findByText("Request restricted.");
      expect(
        screen.queryByRole("button", { name: "Retry exact cancellation" }),
      ).toBeNull();
    }
    const input = screen.getByRole("textbox", { name: "Message Guido" });
    fireEvent.change(input, { target: { value: "Later 51" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("Later 51");
    expect(screen.queryByText(first.text)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Load older messages" }),
    );
    await screen.findByText(first.text);
    if (initiallyDenied) {
      expect(
        screen.queryByRole("button", { name: "Retry exact cancellation" }),
      ).toBeNull();
      expect(screen.queryByText("running", { exact: true })).toBeNull();
      // Older text can be visible before its status subscription starts.
      await waitFor(() => expect(statusRead).toHaveBeenCalled());
      await act(async () =>
        held.reject(Object.assign(Error("Read unavailable."), { status: 503 })),
      );
      await screen.findByText("Read unavailable.");
      expect(
        screen.queryByRole("button", { name: "Retry exact cancellation" }),
      ).toBeNull();
      expect(keys).toHaveLength(1);
      restricted = false;
      fireEvent.click(
        screen.getByRole("button", { name: "Retry request status" }),
      );
    }
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact cancellation" }),
    );
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
  },
);

it("suggests prompts for the current Planning task without creating a thread or sharing workspace data", async () => {
  fixture.path = "/home/planning/new";
  const view = render(<Pitstop />);
  const input = (await screen.findByRole("textbox", {
    name: "Message Guido",
  })) as HTMLTextAreaElement;
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const changelog = "Turn this changelog into a post.";
  const original = "Release notes: exported reports now preserve dates.";
  fireEvent.change(input, { target: { value: original } });
  expect(screen.queryByText(changelog)).toBeNull();
  click("Suggest a prompt");
  expect(screen.getByText(/Suggestions for Studio/)).toBeTruthy();
  expect(screen.getByText(/define a measurable goal/)).toBeTruthy();
  click("Campaign");
  expect(screen.queryByText(changelog)).toBeNull();
  expect(screen.getByText(/Plan a launch campaign/)).toBeTruthy();
  click("Campaign");
  click(changelog);
  expect(input.value).toEqual(`${original}\n\n${changelog}`);
  expect(document.activeElement).toBe(input);
  expect(fixture.planningFetch).not.toHaveBeenCalled();
  click("Suggest a prompt");
  fixture.state.selectedWorkspace = {
    id: "workspace-2",
    name: "Second",
    role: "member",
  };
  fixture.state.generation++;
  view.rerender(<Pitstop />);
  expect(screen.queryByText(/Suggestions for Studio/)).toBeNull();
  expect(
    (
      screen.getByRole("textbox", {
        name: "Message Guido",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("");
  click("Suggest a prompt");
  expect(screen.getByText(/Suggestions for Second/)).toBeTruthy();
  expect(screen.getByText(/questions to ask my team/)).toBeTruthy();
  expect(screen.queryByText(/define a measurable goal/)).toBeNull();
  expect(fixture.planningFetch).not.toHaveBeenCalled();
});
