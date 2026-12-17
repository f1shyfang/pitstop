// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import Pitstop from "./app";
import { RelayRequestStatusPanel } from "./relay-request-status";

const threadId = "10000000-0000-4000-8000-000000000002";
vi.mock("next/navigation", () => ({
  usePathname: () => `/home/planning/${threadId}`,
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
    isSignedIn: true,
    userId: "clerk-a",
    sessionId: "session-a",
  }),
  useClerk: () => ({ signOut: async () => {} }),
  useUser: () => ({ isLoaded: true, user: null }),
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
