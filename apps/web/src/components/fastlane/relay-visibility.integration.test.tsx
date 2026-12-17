// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import Pitstop from "./app";
import { RelayRequestStatusPanel } from "./relay-request-status";

const threadId = "10000000-0000-4000-8000-000000000002";
const chatScope = vi.hoisted(() => ({
  path: "/home/planning/10000000-0000-4000-8000-000000000002",
  subject: "clerk-a",
  session: "session-a",
  signedIn: true,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => chatScope.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/modules/billing/client/PilotUsage", () => ({
  PilotAccountStatus: () => null,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", () => ({ Settings: () => null }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: chatScope.signedIn,
    userId: chatScope.subject,
    sessionId: chatScope.session,
  }),
  useClerk: () => ({ signOut: async () => {} }),
  useUser: () => ({ isLoaded: true, user: null }),
}));
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  Object.assign(chatScope, {
    path: `/home/planning/${threadId}`,
    subject: "clerk-a",
    session: "session-a",
    signedIn: true,
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const requestId = "10000000-0000-4000-8000-000000000001";
const owner = {
  id: "workspace-a",
  name: "Workspace",
  role: "owner",
  joinedAt: "2026-01-01T00:00:00Z",
};
const success = (data: unknown) => Response.json({ data });
const failure = (status: number) =>
  Response.json(
    {
      error: {
        code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
        message: "Request unavailable.",
      },
    },
    { status },
  );
function bootstrap(selected: typeof owner | null = owner) {
  return success({
    actor: {
      id: "actor-a",
      displayName: "Actor",
      email: "actor@example.test",
      imageUrl: null,
      timezone: "UTC",
      region: null,
    },
    workspaces: selected ? [selected] : [],
    selectedWorkspaceId: selected?.id ?? null,
    preferenceVersion: 1,
    nextWorkspaceCursor: null,
  });
}
function Content() {
  const workspace = useWorkspace();
  if (workspace.status !== "ready") return <p>{workspace.status}</p>;
  if (!workspace.selectedWorkspace) return <p>No workspace</p>;
  if (workspace.selectedWorkspace.role !== "owner")
    return <p>Membership changed</p>;
  return (
    <RelayRequestStatusPanel
      requestId={requestId}
      threadId={threadId}
      initialState="running"
      onStatus={() => {}}
    />
  );
}
function mount() {
  render(
    <WorkspaceProvider>
      <Content />
    </WorkspaceProvider>,
  );
}
it.each([403, 404])(
  "rechecks access once on %i and lets the user retry a restricted request",
  async (status) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let reads = 0,
      bootstraps = 0,
      available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/identity/bootstrap") {
          bootstraps++;
          return bootstrap();
        }
        if (
          path === `/api/planning/requests/${requestId}?workspaceId=${owner.id}`
        ) {
          reads++;
          if (available)
            return success({
              id: requestId,
              version: 2,
              state: "running",
              canCancel: true,
              errorCode: null,
              cancellationPending: false,
            });
          // Stop a broken refresh loop even before the assertion runs.
          if (reads >= 4) return new Promise<Response>(() => {});
          return failure(status);
        }
        throw Error(`Unexpected request ${path}`);
      }),
    );
    mount();
    await waitFor(() => expect(bootstraps).toBeGreaterThanOrEqual(2));
    await act(async () => vi.advanceTimersByTime(9000));
    expect(reads).toBe(1);
    expect(bootstraps).toBe(2);
    expect(screen.getByText("Request unavailable.")).toBeTruthy();
    expect(screen.queryByText("running")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
    available = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Retry request status" }),
    );
    await screen.findByRole("button", { name: "Cancel request" });
    expect(reads).toBe(2);
  },
);
it.each(["read", "cancel"] as const)(
  "ignores the last queued status tick after a denied %s until explicit retry",
  async (phase) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const intervals = vi.spyOn(globalThis, "setInterval");
    let reads = 0;
    let available = phase === "cancel";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/identity/bootstrap") return bootstrap();
        if (path.includes("/cancel?")) return failure(403);
        if (
          path === `/api/planning/requests/${requestId}?workspaceId=${owner.id}`
        ) {
          reads++;
          return available
            ? success({
                id: requestId,
                version: 2,
                state: "running",
                canCancel: true,
                errorCode: null,
                cancellationPending: false,
              })
            : failure(404);
        }
        throw Error(`Unexpected request ${path}`);
      }),
    );
    try {
      mount();
      if (phase === "cancel") {
        fireEvent.click(
          await screen.findByRole("button", { name: "Cancel request" }),
        );
      }
      await screen.findByText("Request unavailable.");
      const tick = intervals.mock.calls.find(
        ([, delay]) => delay === 3000,
      )?.[0];
      if (typeof tick !== "function") throw Error("Missing poll");
      available = true;
      await act(async () => {
        tick();
      });
      expect(reads).toBe(1);
      expect(screen.queryByText("running")).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry request status" }),
      );
      await screen.findByText("running");
      expect(reads).toBe(2);
    } finally {
      intervals.mockRestore();
    }
  },
);
it.each(["removed", "demoted", "unavailable"] as const)(
  "honors a changed workspace after denial (%s)",
  async (outcome) => {
    let bootstraps = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/identity/bootstrap") {
          if (++bootstraps === 1) return bootstrap();
          if (outcome === "unavailable") throw Error("Unavailable");
          return bootstrap(
            outcome === "demoted" ? { ...owner, role: "member" } : null,
          );
        }
        return failure(404);
      }),
    );
    mount();
    await screen.findByText(
      outcome === "unavailable"
        ? "error"
        : outcome === "demoted"
          ? "Membership changed"
          : "No workspace",
    );
    expect(
      screen.queryByRole("button", { name: "Retry request status" }),
    ).toBeNull();
    expect(bootstraps).toBe(2);
  },
);
it("clears the workspace on a signed-out response", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path === "/api/identity/bootstrap" ? bootstrap() : failure(401),
    ),
  );
  mount();
  await screen.findByText("signed_out");
  expect(
    screen.queryByRole("button", { name: "Retry request status" }),
  ).toBeNull();
});
it.each(["denied", "lost reply"] as const)(
  "preserves the thread through an unchanged workspace render after %s",
  async (condition) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    Object.defineProperty(Element.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    const keys: string[] = [];
    let threads = 0,
      statuses = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === "/api/identity/bootstrap") return bootstrap();
        if (path.includes("/cancel?")) {
          const key = new Headers(init?.headers).get("Idempotency-Key");
          if (key) keys.push(key);
          throw Error("Lost reply");
        }
        if (path.startsWith("/api/planning/requests/")) {
          statuses++;
          if (condition === "denied") return failure(404);
          return success({
            id: requestId,
            state: "running",
            version: 1,
            canCancel: true,
            errorCode: null,
            cancellationPending: false,
          });
        }
        if (path.includes("afterSequence=")) return success({ items: [] });
        if (path.includes("/messages?"))
          return success({
            items: [
              {
                id: "m",
                role: "user",
                text: "Question",
                intent: "general",
                sequence: 1,
                requestId,
                requestState: "running",
              },
            ],
            nextBeforeSequence: null,
          });
        if (path.startsWith("/api/planning/threads/")) {
          threads++;
          return success({ id: threadId, title: "Current chat", version: 1 });
        }
        throw Error(`Unexpected request ${path}`);
      }),
    );
    const shell = () => (
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>
    );
    const view = render(shell());
    if (condition === "denied") {
      await screen.findByText("Request unavailable.");
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Cancel request" }),
      );
      await screen.findByText("Lost reply");
    }
    fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
      target: { value: "Unsent draft" },
    });
    view.rerender(shell());
    await screen.findByText("Question");
    expect(threads).toBe(1);
    expect(statuses).toBe(1);
    expect(screen.getByDisplayValue("Unsent draft")).toBeTruthy();
    if (condition === "denied") {
      expect(screen.getByText("Request unavailable.")).toBeTruthy();
      expect(keys).toHaveLength(0);
    } else {
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact cancellation" }),
      );
      await waitFor(() => expect(keys).toHaveLength(2));
      expect(keys[1]).toBe(keys[0]);
    }
  },
);
it("refreshes a withheld answer before a later visible message", async () => {
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  const first = {
    id: "q",
    sequence: 1,
    role: "user",
    requestId,
    text: "First question",
    intent: "general",
    requestState: "succeeded",
  };
  const later = {
    id: "later",
    sequence: 3,
    role: "user",
    text: "Later question",
    intent: "general",
  };
  const answer = {
    ...first,
    id: "answer",
    role: "assistant",
    sequence: 2,
    text: "Recovered earlier answer",
  };
  let available = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/identity/bootstrap") return bootstrap();
      if (path.includes("/requests/"))
        return available
          ? success({
              id: requestId,
              state: "succeeded",
              version: 2,
              canCancel: false,
              errorCode: null,
            })
          : failure(404);
      if (path.includes("/messages?")) {
        const after = Number(
          new URL(path, "https://local.test").searchParams.get(
            "afterSequence",
          ) ?? 0,
        );
        return success({
          items: [first, ...(available ? [answer] : []), later].filter(
            (row) => row.sequence > after,
          ),
          nextBeforeSequence: null,
          nextAfterSequence: null,
        });
      }
      return success({ id: threadId, title: "Conversation", version: 1 });
    }),
  );
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Request unavailable.");
  expect(screen.queryByText(answer.text)).toBeNull();
  available = true;
  fireEvent.click(screen.getByRole("button", { name: "Retry request status" }));
  await screen.findByText(answer.text);
  expect(screen.getAllByText(later.text)).toHaveLength(1);
});
it("checks again after another denial overlaps a membership read", async () => {
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  const secondId = "10000000-0000-4000-8000-000000000003";
  let bootstraps = 0;
  const held = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const first = {
    id: "q",
    sequence: 1,
    role: "user",
    requestId,
    text: "First question",
    intent: "general",
    requestState: "running",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/identity/bootstrap") {
        bootstraps++;
        if (bootstraps === 1) return bootstrap();
        if (bootstraps === 2) return held.promise;
        return bootstrap(null);
      }
      if (path.includes(secondId)) return second.promise;
      if (path.includes("/requests/")) return failure(404);
      if (path.includes("/messages?"))
        return success({
          items: [
            first,
            {
              ...first,
              id: "q2",
              sequence: 2,
              requestId: secondId,
              text: "Second question",
            },
          ],
          nextBeforeSequence: null,
        });
      return success({ id: threadId, title: "Conversation", version: 1 });
    }),
  );
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Request unavailable.");
  expect(bootstraps).toBe(2);
  await act(async () => second.resolve(failure(403)));
  expect(screen.getAllByText("Request unavailable.")).toHaveLength(2);
  await act(async () => held.resolve(bootstrap()));
  await screen.findByText("Choose a workspace");
  expect(screen.queryByText(first.text)).toBeNull();
  expect(bootstraps).toBe(3);
});

it("shows a reloaded saved attachment with an exact protected preview and no execution controls", async () => {
  const mediaId = "30000000-0000-4000-8000-000000000001";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/identity/bootstrap") return bootstrap();
      if (path.includes(`/threads/${threadId}/messages`))
        return success({
          items: [
            {
              id: "message-media",
              sequence: 1,
              role: "user",
              text: "Saved photo",
              intent: "general",
              requestId,
              requestState: "unavailable",
              errorCode: "MEDIA_CONTEXT_UNAVAILABLE",
              media: [
                {
                  id: mediaId,
                  version: 4,
                  status: "ready",
                  mediaType: "image",
                  mimeType: "image/png",
                  bytes: 128,
                },
              ],
            },
          ],
          nextBeforeSequence: null,
          nextAfterSequence: null,
        });
      if (path.includes(`/threads/${threadId}?`))
        return success({ id: threadId, title: "Media chat", version: 1 });
      if (path.includes(`/requests/${requestId}?`))
        return success({
          id: requestId,
          version: 1,
          state: "unavailable",
          errorCode: "MEDIA_CONTEXT_UNAVAILABLE",
          canCancel: false,
        });
      return success({ items: [], nextCursor: null });
    }),
  );
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Saved photo");
  fireEvent.click(
    await screen.findByRole("button", { name: `Preview ${mediaId} version 4` }),
  );
  expect(
    screen
      .getByRole("img", { name: `Saved attachment ${mediaId} version 4` })
      .getAttribute("src"),
  ).toBe(
    `/api/workspaces/workspace-a/creative/media/${mediaId}/preview?version=4`,
  );
  expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
  expect(screen.getByText(/AI cannot use these attachments/)).toBeTruthy();
});
it("refreshes attachment availability without replacing the saved version or losing unsent text", async () => {
  const mediaId = "30000000-0000-4000-8000-000000000001";
  let available = true;
  const calls = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/identity/bootstrap") return bootstrap();
    if (path.includes(`/threads/${threadId}/messages`))
      return success({
        items: [
          {
            id: "saved-ref",
            sequence: 1,
            role: "user",
            text: "Saved image ref",
            intent: "general",
            requestId,
            requestState: "unavailable",
            errorCode: "MEDIA_CONTEXT_UNAVAILABLE",
            media: [
              available
                ? {
                    id: mediaId,
                    version: 4,
                    status: "ready",
                    mediaType: "image",
                    mimeType: "image/png",
                    bytes: 128,
                  }
                : { id: mediaId, version: 4, status: "unavailable" },
            ],
          },
        ],
        nextBeforeSequence: null,
      });
    if (path.includes(`/threads/${threadId}?`))
      return success({ id: threadId, title: "Media chat", version: 1 });
    if (init?.method === "POST") throw Error("Unexpected write");
    return success({ items: [], nextCursor: null });
  });
  vi.stubGlobal("fetch", calls);
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Saved image ref");
  fireEvent.change(screen.getByRole("textbox", { name: "Message Guido" }), {
    target: { value: "Keep unsent edits" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: `Preview ${mediaId} version 4` }),
  );
  expect(
    screen.getByRole("img", { name: `Saved attachment ${mediaId} version 4` }),
  ).toBeTruthy();
  available = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh saved attachments" }),
  );
  await screen.findByText(
    `Attachment ${mediaId} version 4 is unavailable. Its saved version was not replaced.`,
  );
  expect(
    screen.queryByRole("img", {
      name: `Saved attachment ${mediaId} version 4`,
    }),
  ).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message Guido" })).toHaveProperty(
    "value",
    "Keep unsent edits",
  );
  expect(
    calls.mock.calls.some(
      ([path, init]) =>
        path.startsWith("/api/planning/") && init?.method === "POST",
    ),
  ).toBe(false);
});

const p18Id = "30000000-0000-4000-8000-000000000001";
const p18Media = {
  id: p18Id,
  version: 4,
  status: "ready" as const,
  mediaType: "image",
  context: "library",
  mimeType: "image/png",
  bytes: 128,
  width: 200,
  height: 100,
  durationMs: null,
};
const p18Text = "Preserve draft and exact attachment";
const p18Input = () =>
  screen.getByRole("textbox", { name: "Message Guido" }) as HTMLTextAreaElement;
const p18Tap = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const p18Base = (path: string, init?: RequestInit) => {
  if (path === "/api/identity/bootstrap") return bootstrap();
  if (path.includes("/creative/media?"))
    return success({ media: [p18Media], nextCursor: null });
  if (path.includes(`/threads/${threadId}/messages`))
    return success({
      items: [
        {
          id: "head",
          sequence: 3,
          role: "user",
          text: "Current message",
          intent: "general",
        },
      ],
      nextBeforeSequence: 3,
    });
  if (path.includes(`/threads/${threadId}?`))
    return success({ id: threadId, title: "Test thread", version: 1 });
  if (init?.method === "POST") throw Error("Unexpected POST");
  return success({ items: [], nextCursor: null });
};
it.each(["unsent", "held", "lost", "role change", "no refresh"] as const)(
  "P18 original attachment and message recovery across a %s read",
  async (scenario) => {
    const writes: RequestInit[] = [];
    let settle: (() => void) | undefined;
    let changed = false;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap" && changed)
        return bootstrap({ ...owner, role: "member" });
      if (
        path.includes(`/threads/${threadId}/messages`) &&
        init?.method === "POST"
      ) {
        writes.push(init);
        if (scenario === "held")
          return new Promise((_, reject) => {
            settle = () => reject(Error("lost"));
          });
        throw Error("lost after save");
      }
      return p18Base(path, init);
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Current message");
    fireEvent.change(p18Input(), { target: { value: p18Text } });
    p18Tap("Attach saved media");
    await screen.findByRole("button", { name: `Select ${p18Id} version 4` });
    p18Tap(`Select ${p18Id} version 4`);
    p18Tap("Done choosing media");
    if (scenario !== "unsent") {
      await act(async () => {
        fireEvent.keyDown(p18Input(), { key: "Enter" });
      });
      expect(writes).toHaveLength(1);
      if (scenario !== "held")
        await screen.findByRole("button", { name: "Retry exact send" });
    }
    changed = scenario === "role change";
    if (scenario !== "no refresh") {
      await act(async () => {
        window.dispatchEvent(
          new Event(scenario === "held" ? "online" : "focus"),
        );
      });
      await screen.findByText("Current message");
    }
    await act(async () => {
      settle?.();
    });
    const value = p18Input().value;
    const attached = !!screen.queryByRole("button", {
      name: `Remove ${p18Id} version 4`,
    });
    const retry = !!screen.queryByRole("button", { name: "Retry exact send" });
    expect(writes).toHaveLength(scenario === "unsent" ? 0 : 1);
    expect({ value, attached, retry }).toEqual({
      value: changed ? "" : p18Text,
      attached: !changed,
      retry: !changed && scenario !== "unsent",
    });
    if (retry) {
      await act(async () => {
        p18Tap("Retry exact send");
      });
      expect(writes).toHaveLength(2);
      expect(writes[1].body).toBe(writes[0].body);
      expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
        new Headers(writes[0].headers).get("Idempotency-Key"),
      );
      await act(async () => {
        settle?.();
      });
    }
  },
);

it.each([
  "double read",
  "superseding refresh",
  "denied",
  "older only",
] as const)(
  "P18 withdraws a previously readable older attachment on %s",
  async (scenario) => {
    const older = (ready: boolean) =>
      success({
        items: [
          {
            id: "older",
            sequence: 2,
            text: "Older message",
            intent: "general",
            role: "user",
            requestId,
            requestState: "unavailable",
            errorCode: "MEDIA_CONTEXT_UNAVAILABLE",
            media: [
              ready
                ? p18Media
                : { id: p18Id, version: 4, status: "unavailable" },
            ],
          },
        ],
        nextBeforeSequence: null,
      });
    const deferred: ((response: Response) => void)[] = [];
    let currentReads = 0;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.includes("/messages?") && path.includes("beforeSequence="))
        return new Promise((resolve: (response: Response) => void) => {
          deferred.push(resolve);
        });
      if (
        path.includes(`/threads/${threadId}/messages`) &&
        ++currentReads > 1 &&
        scenario === "denied"
      )
        return failure(403);
      return p18Base(path, init);
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Current message");
    p18Tap("Load older messages");
    if (scenario === "double read" || scenario === "superseding refresh")
      p18Tap("Load older messages");
    await act(async () => {
      deferred[0](older(true));
    });
    await screen.findByText("Older message");
    p18Tap(`Preview ${p18Id} version 4`);
    const preview = () =>
      screen.queryByRole("img", {
        name: `Saved attachment ${p18Id} version 4`,
      });
    expect(preview()).toBeTruthy();
    if (scenario !== "double read")
      await act(async () => {
        p18Tap("Refresh saved attachments");
      });
    if (deferred[1])
      await act(async () => {
        deferred[1](older(scenario !== "double read"));
      });
    if (scenario === "double read" && deferred.length === 1) return;
    expect(preview()).toBeNull();
    if (scenario === "double read")
      expect(screen.getByText(/version 4 is unavailable/)).toBeTruthy();
  },
);

it.each([
  "list denied",
  "page denied",
  "membership removed",
  "other error",
  "newer revision",
] as const)(
  "P18 suppresses stale picker choices and previews after %s",
  async (scenario) => {
    const another = "30000000-0000-4000-8000-000000000002";
    let changed = false;
    const log: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      log.push(path);
      if (
        path === "/api/identity/bootstrap" &&
        changed &&
        scenario === "membership removed"
      )
        return bootstrap(null);
      if (path.includes("/creative/media?")) {
        if (!changed)
          return success({
            media: [p18Media, { ...p18Media, id: another }],
            nextCursor: "more",
          });
        if (scenario === "other error") return failure(503);
        if (scenario === "newer revision")
          return success({
            media: [{ ...p18Media, version: 5 }],
            nextCursor: null,
          });
        return failure(scenario === "list denied" ? 403 : 404);
      }
      return p18Base(path, init);
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Current message");
    fireEvent.change(p18Input(), { target: { value: p18Text } });
    p18Tap("Attach saved media");
    await screen.findByRole("button", { name: `Select ${p18Id} version 4` });
    p18Tap(`Select ${p18Id} version 4`);
    p18Tap(`Preview ${p18Id} version 4`);
    const image = () =>
      screen.queryByRole("img", {
        name: `Saved attachment ${p18Id} version 4`,
      });
    expect(image()).toBeTruthy();
    changed = true;
    await act(async () => {
      p18Tap(
        scenario === "page denied"
          ? "Load more saved media"
          : "Refresh saved media",
      );
    });
    expect(log.filter((p) => p.includes("/creative/media?"))).toHaveLength(2);
    if (scenario === "newer revision") {
      expect(
        screen.queryByRole("button", { name: `Selected ${p18Id} version 5` }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: `Remove ${p18Id} version 4` }),
      ).toBeTruthy();
      return;
    }
    if (scenario === "other error") {
      expect(p18Input().value).toBe(p18Text);
      expect(
        screen.getByRole("button", { name: `Remove ${p18Id} version 4` }),
      ).toBeTruthy();
      return;
    }
    expect(log.filter((p) => p === "/api/identity/bootstrap")).toHaveLength(2);
    const choice = screen.queryByRole("button", {
      name: `Select ${another} version 4`,
    }) as HTMLButtonElement | null;
    expect({
      preview: !!image(),
      canSelect: !!choice && !choice.disabled,
    }).toEqual({ preview: false, canSelect: false });
  },
);

it.each(["unsent", "lost"] as const)(
  "recovers plain text and intent across repeated same-member refreshes: %s",
  async (scenario) => {
    const writes: RequestInit[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (
        path.includes(`/threads/${threadId}/messages`) &&
        init?.method === "POST"
      ) {
        writes.push(init);
        throw Error("lost");
      }
      return p18Base(path, init);
    });
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Current message");
    fireEvent.change(p18Input(), { target: { value: "Plain draft remains" } });
    p18Tap("Script");
    if (scenario === "lost") {
      fireEvent.keyDown(p18Input(), { key: "Enter" });
      await screen.findByRole("button", { name: "Retry exact send" });
    }
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    await screen.findByText("Current message");
    expect(p18Input().value).toBe("Plain draft remains");
    expect(
      screen
        .getByRole("button", { name: "Script" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(writes).toHaveLength(scenario === "lost" ? 1 : 0);
    if (scenario === "lost") {
      p18Tap("Retry exact send");
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1].body).toBe(writes[0].body);
      expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
        new Headers(writes[0].headers).get("Idempotency-Key"),
      );
    }
  },
);
it("preserves both exact selected versions and user order during a healthy refresh", async () => {
  const second = "30000000-0000-4000-8000-000000000002";
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    path.includes("/creative/media?")
      ? success({
          media: [p18Media, { ...p18Media, id: second, version: 7 }],
          nextCursor: null,
        })
      : p18Base(path, init),
  );
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Current message");
  fireEvent.change(p18Input(), { target: { value: "Ordered draft" } });
  p18Tap("Attach saved media");
  await screen.findByRole("button", { name: `Select ${p18Id} version 4` });
  p18Tap(`Select ${p18Id} version 4`);
  p18Tap(`Select ${second} version 7`);
  p18Tap(`Move ${second} earlier`);
  p18Tap("Done choosing media");
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText("Current message");
  expect(
    screen
      .getAllByRole("button", { name: /^Remove .* version / })
      .map((button) => button.textContent),
  ).toEqual([`Remove ${second} version 7`, `Remove ${p18Id} version 4`]);
  expect(p18Input().value).toBe("Ordered draft");
});
it.each([
  "actor",
  "session",
  "subject",
  "workspace",
  "role",
  "joinedAt",
  "removed",
  "pathname",
  "signout",
] as const)(
  "never restores private draft after %s departure and return",
  async (scenario) => {
    let changed = false;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap" && changed) {
        if (scenario === "removed") return bootstrap(null);
        const response = await bootstrap().json();
        if (scenario === "actor") response.data.actor.id = "actor-b";
        if (scenario === "workspace") {
          response.data.workspaces[0].id = "workspace-b";
          response.data.selectedWorkspaceId = "workspace-b";
        }
        if (scenario === "role") response.data.workspaces[0].role = "member";
        if (scenario === "joinedAt")
          response.data.workspaces[0].joinedAt = "2026-12-17T01:00:00Z";
        return Response.json(response);
      }
      return p18Base(path, init);
    });
    const view = render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Current message");
    fireEvent.change(p18Input(), {
      target: { value: "Do not recover across authority" },
    });
    changed = true;
    if (scenario === "session") chatScope.session = "session-b";
    if (scenario === "subject") chatScope.subject = "clerk-b";
    if (scenario === "pathname") chatScope.path = "/home";
    if (scenario === "signout") chatScope.signedIn = false;
    view.rerender(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(
        screen.queryByDisplayValue("Do not recover across authority"),
      ).toBeNull(),
    );
    changed = false;
    chatScope.session = "session-a";
    chatScope.subject = "clerk-a";
    chatScope.signedIn = true;
    chatScope.path = `/home/planning/${threadId}`;
    view.rerender(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByText("Current message");
    expect(p18Input().value).toBe("");
  },
);
it("holds a new Home thread command through revalidation without automatic message follow-up", async () => {
  chatScope.path = "/home";
  const creates: RequestInit[] = [],
    messages: RequestInit[] = [];
  let release: (response: Response) => void = () => {
    throw Error("not held");
  };
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/planning/threads?") && init?.method === "POST") {
      creates.push(init);
      if (creates.length === 1)
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return success({
        id: threadId,
        workspace_id: owner.id,
        title: "New chat",
        version: 1,
        changed: false,
      });
    }
    if (
      path.includes(`/threads/${threadId}/messages`) &&
      init?.method === "POST"
    ) {
      messages.push(init);
      throw Error("lost message");
    }
    return p18Base(path, init);
  });
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByRole("textbox", { name: "Message Guido" });
  fireEvent.change(p18Input(), { target: { value: "Home pending text" } });
  p18Tap("Send");
  await waitFor(() => expect(creates).toHaveLength(1));
  await act(async () => window.dispatchEvent(new Event("online")));
  await screen.findByRole("textbox", { name: "Message Guido" });
  expect(p18Input().value).toBe("Home pending text");
  expect(
    screen.getByRole("button", { name: "Retry exact send" }),
  ).toHaveProperty("disabled", true);
  await act(async () =>
    release(
      success({
        id: threadId,
        workspace_id: owner.id,
        title: "New chat",
        version: 1,
        changed: true,
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Retry exact send" }),
    ).toHaveProperty("disabled", false),
  );
  expect(messages).toHaveLength(0);
  p18Tap("Retry exact send");
  await waitFor(() => expect(messages).toHaveLength(1));
  expect(creates).toHaveLength(2);
  expect(creates[1].body).toBe(creates[0].body);
  expect(new Headers(creates[1].headers).get("Idempotency-Key")).toBe(
    new Headers(creates[0].headers).get("Idempotency-Key"),
  );
});
it("keeps the original send age across refresh instead of granting a new retry window", async () => {
  const writes: RequestInit[] = [];
  const started = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(started);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (
      path.includes(`/threads/${threadId}/messages`) &&
      init?.method === "POST"
    ) {
      writes.push(init);
      throw Error("lost");
    }
    return p18Base(path, init);
  });
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Current message");
  fireEvent.change(p18Input(), {
    target: { value: "Do not renew the uncertain send" },
  });
  fireEvent.keyDown(p18Input(), { key: "Enter" });
  await screen.findByRole("button", { name: "Retry exact send" });
  vi.spyOn(Date, "now").mockReturnValue(started + 86400001);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText("Current message");
  expect(screen.queryByRole("button", { name: "Retry exact send" })).toBeNull();
  expect(
    screen.getByText(/earlier page draft expired or its access was withdrawn/),
  ).toBeTruthy();
  expect(writes).toHaveLength(1);
});
it("does not admit an older-page read while a newer full snapshot is pending", async () => {
  let currentReads = 0,
    olderReads = 0;
  let finish: (response: Response) => void = () => {
    throw Error("not started");
  };
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (
      path.includes(`/threads/${threadId}/messages`) &&
      init?.method === "POST"
    )
      throw Error("lost reply");
    if (path.includes("beforeSequence=")) {
      olderReads++;
      return success({ items: [], nextBeforeSequence: null });
    }
    if (path.includes(`/threads/${threadId}/messages`) && ++currentReads > 1)
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return p18Base(path, init);
  });
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Current message");
  fireEvent.change(p18Input(), { target: { value: "Keep after full read" } });
  fireEvent.keyDown(p18Input(), { key: "Enter" });
  await screen.findByRole("button", { name: "Retry exact send" });
  p18Tap("Review saved chat");
  await waitFor(() => expect(currentReads).toBe(2));
  expect(
    screen.getByRole("button", { name: "Load older messages" }),
  ).toHaveProperty("disabled", true);
  p18Tap("Load older messages");
  expect(olderReads).toBe(0);
  await act(async () =>
    finish(
      success({
        items: [
          {
            id: "head",
            sequence: 3,
            role: "user",
            text: "Current message",
            intent: "general",
          },
        ],
        nextBeforeSequence: 3,
      }),
    ),
  );
  expect(p18Input().value).toBe("Keep after full read");
});

it.each([
  "bootstrap failure after loss",
  "bootstrap failure before send",
  "changed session",
  "changed role",
  "long edit on live page",
  "fresh edit on live page",
  "held then interrupted",
  "ordinary lost",
] as const)("P18 scoped recovery remains usable after %s", async (scenario) => {
  const started = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  const writes: RequestInit[] = [];
  let outage = false;
  let changed = false;
  let interrupt: (() => void) | undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/identity/bootstrap") {
      if (outage) throw Error("Temporarily offline");
      if (changed && scenario === "changed role")
        return bootstrap({ ...owner, role: "member" });
    }
    if (
      path.includes(`/threads/${threadId}/messages`) &&
      init?.method === "POST"
    ) {
      writes.push(init);
      if (scenario === "held then interrupted" && writes.length === 1)
        return new Promise((_, reject) => {
          interrupt = () => reject(Error("Reply lost"));
        });
      throw Error("Reply lost");
    }
    return p18Base(path, init);
  });
  const view = render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  await screen.findByText("Current message");
  fireEvent.change(p18Input(), { target: { value: p18Text } });
  p18Tap("Attach saved media");
  await screen.findByRole("button", { name: `Select ${p18Id} version 4` });
  p18Tap(`Select ${p18Id} version 4`);
  p18Tap("Done choosing media");
  if (scenario.endsWith("on live page")) {
    clock.mockReturnValue(
      started + (scenario.startsWith("long") ? 900001 : 895000),
    );
    p18Tap("Workspace");
    expect({
      preserved: !!screen.queryByDisplayValue(p18Text),
      attached: !!screen.queryByRole("button", {
        name: `Remove ${p18Id} version 4`,
      }),
      writes: writes.length,
    }).toEqual({ preserved: true, attached: true, writes: 0 });
    return;
  }
  const sent = scenario !== "bootstrap failure before send";
  if (sent)
    await act(async () => {
      fireEvent.keyDown(p18Input(), { key: "Enter" });
    });
  if (
    scenario.startsWith("bootstrap failure") ||
    scenario.startsWith("changed")
  ) {
    outage = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.queryByDisplayValue(p18Text)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry exact send" }),
    ).toBeNull();
    await screen.findAllByText(/Workspace identity could not be loaded/);
    outage = false;
    changed = true;
    if (scenario === "changed session") {
      chatScope.session = "session-new";
      view.rerender(
        <WorkspaceProvider>
          <Pitstop />
        </WorkspaceProvider>,
      );
    } else {
      await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
      });
    }
  } else if (scenario === "held then interrupted") {
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => {
      interrupt?.();
    });
  }
  await screen.findByText("Current message");
  const shouldRecover = !scenario.startsWith("changed");
  expect({
    value: p18Input().value,
    attached: !!screen.queryByRole("button", {
      name: `Remove ${p18Id} version 4`,
    }),
    retry: !!screen.queryByRole("button", { name: "Retry exact send" }),
    writes: writes.length,
  }).toEqual({
    value: shouldRecover ? p18Text : "",
    attached: shouldRecover,
    retry: sent && shouldRecover,
    writes: sent ? 1 : 0,
  });
  if (sent && shouldRecover) {
    const warns = !!screen.queryByText(
      /duplicate|could not confirm|unconfirmed|previous send may have/i,
    );
    await act(async () => {
      p18Tap("Retry exact send");
    });
    expect(writes).toHaveLength(2);
    expect(writes[1].body).toBe(writes[0].body);
    expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
      new Headers(writes[0].headers).get("Idempotency-Key"),
    );
    expect(warns).toBe(true);
  }
});
