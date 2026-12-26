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
import Pitstop, { Composer } from "./app";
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
it("reviews current audience and ordered angle names and blocks stale selections until refreshed", async () => {
  const draft = {
    audienceId: threadId,
    angleIds: [
      "40000000-0000-4000-8000-000000000001",
      "50000000-0000-4000-8000-000000000001",
    ],
  };
  let proposalSelection: {
    audienceName: string | null;
    angleNames: (string | null)[];
  } = {
    audienceName: "New listeners",
    angleNames: ["Launch episode", "Meet the host"],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/identity/bootstrap") return bootstrap();
      if (
        path === `/api/planning/requests/${requestId}?workspaceId=${owner.id}`
      )
        return success({
          id: requestId,
          version: 4,
          state: "succeeded",
          canCancel: false,
          errorCode: null,
          proposal: {
            id: "20000000-0000-4000-8000-000000000001",
            state: "proposed",
            version: 1,
            acceptedCampaignId: null,
            draft,
          },
          proposalSelection,
        });
      throw Error(path);
    }),
  );
  mount();
  await screen.findByText("New listeners");
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["Launch episode", "Meet the host"]);
  const accept = screen.getByRole("button", { name: "Accept as draft" });
  const refresh = screen.getByRole("button", {
    name: "Refresh request status",
  });
  expect(accept.hasAttribute("disabled")).toBe(false);
  proposalSelection = {
    audienceName: "Returning listeners",
    angleNames: [null, "Updated introduction"],
  };
  fireEvent.click(refresh);
  await screen.findByText("Returning listeners");
  expect(screen.getByText("Angle unavailable")).toBeTruthy();
  expect(screen.queryByText("Launch episode")).toBeNull();
  expect(accept.hasAttribute("disabled")).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Reject proposal" })
      .hasAttribute("disabled"),
  ).toBe(false);
  proposalSelection = { audienceName: null, angleNames: [null, null] };
  fireEvent.click(refresh);
  await screen.findByText("Audience unavailable");
  expect(screen.queryByText("Updated introduction")).toBeNull();
});

it.each(["accept", "reject", "denied", "conflict", "retry"])(
  "rechecks a campaign proposal after %s and displays only an authorized draft link",
  async (action) => {
    const id = "20000000-0000-4000-8000-000000000001";
    const campaignId = "30000000-0000-4000-8000-000000000001";
    const writes: RequestInit[] = [];
    let decided = false;
    const decision = action === "reject" ? "reject" : "accept";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        if (path === "/api/identity/bootstrap") return bootstrap();
        if (
          path === `/api/planning/requests/${requestId}?workspaceId=${owner.id}`
        )
          return success({
            id: requestId,
            version: decided ? 5 : 4,
            state: "succeeded",
            canCancel: false,
            errorCode: null,
            proposal: {
              id,
              state: decided
                ? decision === "accept"
                  ? "accepted"
                  : "rejected"
                : "proposed",
              version: decided ? 2 : 1,
              acceptedCampaignId:
                decided && decision === "accept" ? campaignId : null,
              draft: { objectiveText: "Launch a weekly show" },
            },
          });
        if (
          path ===
          `/api/planning/proposals/${id}/${decision}?workspaceId=${owner.id}`
        ) {
          writes.push(init);
          if (action === "denied") return failure(404);
          if (action === "conflict") return failure(409);
          if (action === "retry" && writes.length === 1)
            throw Error("Connection lost");
          decided = true;
          return success({});
        }
        throw Error(path);
      }),
    );
    mount();
    await screen.findByText("Launch a weekly show");
    expect(screen.queryByText("Open campaign draft")).toBeNull();
    const button = screen.getByRole("button", {
      name: decision === "accept" ? "Accept as draft" : "Reject proposal",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].method).toBe("POST");
    expect(JSON.parse(String(writes[0].body))).toEqual({ expectedVersion: 1 });
    expect(new Headers(writes[0].headers).get("Idempotency-Key")).toBeTruthy();
    if (action === "retry") {
      await screen.findByText(/decision could not be confirmed/);
      fireEvent.click(button);
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
        new Headers(writes[0].headers).get("Idempotency-Key"),
      );
    }
    if (action === "accept" || action === "retry") {
      expect(
        (
          await screen.findByRole("link", { name: "Open campaign draft" })
        ).getAttribute("href"),
      ).toBe(`/strategy/campaign/${campaignId}`);
    } else if (action === "reject") {
      await screen.findByText("Proposal rejected.");
    } else {
      await waitFor(() =>
        expect(screen.queryByText("Launch a weekly show")).toBeNull(),
      );
    }
    expect(screen.queryByText("Accept as draft")).toBeNull();
    expect(screen.queryByText("Reject proposal")).toBeNull();
  },
);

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

it.each([
  "read 403",
  "read 404",
  "cancel 403",
  "thread 404",
  "other pending",
] as const)(
  "checks current access on the final queued history tick after %s",
  async (phase) => {
    Object.defineProperty(Element.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const timers = vi.spyOn(globalThis, "setInterval");
    const clears = vi.spyOn(globalThis, "clearInterval");
    const other = "10000000-0000-4000-8000-000000000003";
    let blocked = false,
      after = 0,
      lookups = 0,
      post = 0;
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string) => {
          if (path === "/api/identity/bootstrap") return bootstrap();
          if (path.includes("/cancel?")) {
            post++;
            return failure(403);
          }
          if (path.startsWith("/api/planning/requests/")) {
            const secondary = path.includes(other);
            if (!secondary) lookups++;
            if (!secondary && blocked)
              return failure(phase === "read 404" ? 404 : 403);
            return success({
              id: secondary ? other : requestId,
              state: "running",
              version: 2,
              canCancel: phase === "cancel 403" && !secondary,
              errorCode: null,
              cancellationPending: phase !== "cancel 403" && !secondary,
            });
          }
          if (path.includes("afterSequence=")) {
            after++;
            return phase === "thread 404"
              ? failure(404)
              : success({ items: [], nextAfterSequence: null });
          }
          if (path.includes("/messages?")) {
            const question = {
              id: "q",
              sequence: 1,
              role: "user",
              text: "First question",
              intent: "general",
              requestId,
              requestState: "running",
            };
            return success({
              items: [
                question,
                ...(phase === "other pending"
                  ? [
                      {
                        ...question,
                        id: "other",
                        sequence: 2,
                        text: "Second question",
                        requestId: other,
                      },
                    ]
                  : []),
              ],
              nextBeforeSequence: null,
            });
          }
          if (path.startsWith("/api/planning/threads/"))
            return success({ id: threadId, title: "Current chat", version: 2 });
          throw Error("Unexpected path");
        }),
      );
      render(
        <WorkspaceProvider>
          <Pitstop />
        </WorkspaceProvider>,
      );
      if (phase === "cancel 403")
        await screen.findByRole("button", { name: "Cancel request" });
      else await screen.findByText(/Cancellation requested/);
      await act(async () => {});
      const ticks = timers.mock.calls.flatMap(([handler, delay], i) => {
        const id = timers.mock.results[i]?.value;
        return delay === 3000 &&
          typeof handler === "function" &&
          !clears.mock.calls.some(([v]) => v === id)
          ? [handler]
          : [];
      });
      expect(ticks.length).toBe(phase === "other pending" ? 3 : 2);
      if (phase === "thread 404") {
        await act(async () => {
          vi.advanceTimersByTime(3000);
        });
        await screen.findByText("Chat history unavailable");
      } else {
        blocked = true;
        fireEvent.click(
          screen.getAllByRole("button", {
            name:
              phase === "cancel 403"
                ? "Cancel request"
                : "Refresh request status",
          })[0],
        );
        await screen.findByText("Request unavailable.");
      }
      after = 0;
      lookups = 0;
      await act(async () => {
        for (const tick of ticks) tick();
      });
      expect({ after, lookups, post }).toEqual({
        after: phase === "other pending" ? 1 : 0,
        lookups: 0,
        post: phase === "cancel 403" ? 1 : 0,
      });
    } finally {
      timers.mockRestore();
      clears.mockRestore();
    }
  },
);

it.each([
  "metadata unavailable then messages denied",
  "messages unavailable then metadata denied",
  "messages unavailable only",
  "metadata denied first",
  "older denial after retry",
] as const)(
  "handles a partial failure while reloading a saved message for %s",
  async (mode) => {
    Object.defineProperty(Element.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    const pending = Promise.withResolvers<Response>();
    let sent = 0,
      bootstraps = 0,
      retrying = false;
    const outage = () =>
      Response.json(
        { error: { code: "SERVICE_UNAVAILABLE", message: "Please retry." } },
        { status: 503 },
      );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === "/api/identity/bootstrap") {
          bootstraps++;
          return bootstrap();
        }
        if (path.includes("/requests/"))
          return success({
            id: requestId,
            state: "succeeded",
            version: 2,
            canCancel: false,
            cancellationPending: false,
            errorCode: null,
          });
        if (path.includes("/messages?") && init?.method === "POST") {
          sent++;
          return success({ message: { id: "saved" } });
        }
        if (path.includes("/messages?")) {
          if (sent && !retrying)
            return mode === "metadata unavailable then messages denied"
              ? pending.promise
              : outage();
          const q = {
            id: "q",
            sequence: 1,
            role: "user",
            text: "Earlier question",
            intent: "general",
            requestId,
            requestState: "succeeded",
          };
          return success({
            items: [
              q,
              {
                ...q,
                role: "assistant",
                id: "a",
                sequence: 2,
                text: retrying ? "Current answer" : "Protected answer",
              },
            ],
            nextBeforeSequence: null,
          });
        }
        if (path.startsWith("/api/planning/threads/")) {
          if (sent && mode === "metadata unavailable then messages denied")
            return outage();
          if (
            sent &&
            !retrying &&
            (mode === "messages unavailable then metadata denied" ||
              mode === "older denial after retry")
          )
            return pending.promise;
          if (sent && mode === "metadata denied first") return failure(404);
          return success({
            id: threadId,
            title: "Protected title",
            version: 1,
          });
        }
        throw Error("Unexpected path");
      }),
    );
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Protected answer");
    const input = await screen.findByRole("textbox", { name: "Message Guido" });
    fireEvent.change(input, { target: { value: "One more question" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const retry = await screen.findByRole("button", {
      name: "Retry chat history",
    });
    if (mode === "older denial after retry") {
      retrying = true;
      fireEvent.click(retry);
      await screen.findByText("Current answer");
      await act(async () => {
        pending.resolve(failure(404));
      });
      await waitFor(() => expect(bootstraps).toBe(2));
      expect(screen.getByText("Current answer")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Retry chat history" }),
      ).toBeNull();
      expect(sent).toBe(1);
      return;
    }
    if (mode.includes("then"))
      await act(async () => {
        pending.resolve(failure(404));
      });
    const withdrawn = mode !== "messages unavailable only";
    expect({
      sent,
      bootstraps,
      answer: !!screen.queryByText("Protected answer"),
      composer: !!screen.queryByRole("textbox", { name: "Message Guido" }),
    }).toEqual({
      sent: 1,
      bootstraps: withdrawn ? 2 : 1,
      answer: !withdrawn,
      composer: !withdrawn,
    });
  },
);

it.each(["interrupted", "unavailable", "revoked"] as const)(
  "only retains a Studio draft after a failed send with current membership (%s)",
  verifyDraftRecovery,
);

async function verifyDraftRecovery(
  failureMode: "interrupted" | "unavailable" | "revoked",
) {
  let bootstraps = 0;
  let selector: string | null = null;
  const id = crypto.randomUUID();
  const ref = { mediaId: id, version: 4, kind: "image" };
  const keys: string[] = [];
  const bodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap") {
        bootstraps++;
        return bootstrap(
          bootstraps > 1 && failureMode === "revoked" ? null : owner,
        );
      }
      if (path.includes("/creative/media?")) {
        selector = new URL(path, location.origin).searchParams.get(
          "forMessage",
        );
        const item = {
          id,
          version: 4,
          status: "ready",
          context: "library",
          mediaType: "image",
          mimeType: "image/png",
          bytes: 120,
          width: 20,
          height: 30,
        };
        return success({
          media: [
            item,
            { ...item, id: crypto.randomUUID(), status: "staging" },
            { ...item, id: crypto.randomUUID(), context: "persona_base" },
          ],
        });
      }
      if (path.includes("/messages?")) {
        if (init?.method === "POST") {
          keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
          bodies.push(JSON.parse(String(init.body)));
          if (keys.length === 1) {
            if (failureMode !== "interrupted") return failure(404);
            throw Error("Lost reply");
          }
          return success({});
        }
        return success({
          items:
            keys.length < 2
              ? []
              : [
                  {
                    id: "m",
                    role: "user",
                    text: "Review this asset",
                    intent: "general",
                    sequence: 1,
                    media: [ref],
                  },
                ],
          nextBeforeSequence: null,
        });
      }
      if (path.startsWith("/api/planning/threads/"))
        return success({
          id: threadId,
          title: "Private conversation",
          version: 1,
        });
      throw Error("Unexpected request");
    }),
  );
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
  const draft = await screen.findByRole("textbox", { name: "Message Guido" });
  fireEvent.change(draft, { target: { value: "Review this asset" } });
  const select = async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Attach workspace media" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose from Studio" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach image" }),
    );
  };
  fireEvent.click(
    screen.getByRole("button", { name: "Attach workspace media" }),
  );
  const picker = screen.getByLabelText("Upload an image or video");
  const invalid = new File(["text"], "draft.txt", { type: "text/plain" });
  fireEvent.change(picker, { target: { files: [invalid] } });
  await screen.findByRole("alert");
  expect(screen.queryByAltText("Attached workspace image")).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  await select();
  fireEvent.click(screen.getByRole("button", { name: "Remove attachment 1" }));
  expect(screen.queryByAltText("Attached workspace image")).toBeNull();
  await select();
  fireEvent.keyDown(draft, { key: "Enter" });
  if (failureMode === "revoked") {
    await screen.findByText("Choose a workspace");
    expect(screen.queryByDisplayValue("Review this asset")).toBeNull();
    expect(screen.queryByAltText("Attached workspace image")).toBeNull();
    expect(bootstraps).toBe(2);
    return;
  }
  if (failureMode === "unavailable")
    await waitFor(() => expect(bootstraps).toBe(2));
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue("Review this asset")).toBeTruthy();
  fireEvent.keyDown(draft, { key: "Enter" });
  await screen.findByText("Review this asset");
  expect(
    screen.queryByRole("button", { name: "Remove attachment 1" }),
  ).toBeNull();
  expect(selector).toBe("true");
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  const body = {
    text: "Review this asset",
    intent: "general",
    mediaIds: [ref],
  };
  expect(bodies).toEqual([body, body]);
  expect(
    (screen.getByAltText("Attached workspace image") as HTMLImageElement).src,
  ).toBe(
    `${location.origin}/api/workspaces/${owner.id}/creative/media/${id}/preview?version=4`,
  );
}

it("preflights ten attachments with 16,000 characters before creating a thread and retains every draft byte", async () => {
  const rows = Array.from({ length: 10 }, () => ({
    id: crypto.randomUUID(),
    version: 2,
    status: "ready",
    context: "library",
    mediaType: "image",
    mimeType: "image/png",
    bytes: 100,
    width: 10,
    height: 10,
  }));
  let requests = 0,
    chosen = 0;
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap") return bootstrap();
      if (path.includes("/creative/media?"))
        return success({ media: [rows[chosen++]] });
      if (path.startsWith("/api/planning/threads")) {
        requests++;
        if (path.includes("/messages?")) sent.push(String(init?.body));
        return success({ id: threadId });
      }
      throw Error("Unexpected request");
    }),
  );
  render(
    <WorkspaceProvider>
      <Composer />
    </WorkspaceProvider>,
  );
  const attach = screen.getByRole("button", { name: "Attach workspace media" });
  await waitFor(() => expect(attach.hasAttribute("disabled")).toBe(false));
  const draft = screen.getByRole("textbox", { name: "Message Guido" });
  const text = "a".repeat(16_000);
  fireEvent.change(draft, { target: { value: text } });
  for (let i = 0; i < 10; i++) {
    fireEvent.click(attach);
    fireEvent.click(screen.getByRole("button", { name: "Choose from Studio" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach image" }),
    );
  }
  const body = JSON.stringify({
    text,
    intent: "general",
    mediaIds: rows.map((r) => ({ mediaId: r.id, kind: "image", version: 2 })),
  });
  const over = new TextEncoder().encode(body).length - 16384;
  expect(over).toBeGreaterThan(0);
  fireEvent.keyDown(draft, { key: "Enter" });
  expect(requests).toBe(0);
  expect(screen.getByRole("alert").textContent).toContain(`${over} bytes over`);
  expect(
    screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
  ).toBe(true);
  expect((draft as HTMLTextAreaElement).value.length).toBe(16_000);
  expect(screen.getAllByAltText("Attached workspace image")).toHaveLength(10);
  const exact = text.slice(over);
  // A single two-byte character puts an otherwise valid message over budget.
  fireEvent.change(draft, { target: { value: `é${exact.slice(1)}` } });
  expect(screen.getByRole("alert").textContent).toContain("1 byte over");
  fireEvent.change(draft, { target: { value: exact } });
  expect(screen.getByText(/0 bytes remaining/)).toBeTruthy();
  fireEvent.keyDown(draft, { key: "Enter" });
  await waitFor(() => expect(sent.length).toBe(1));
  expect(new TextEncoder().encode(sent[0]).length).toBe(16384);
});
