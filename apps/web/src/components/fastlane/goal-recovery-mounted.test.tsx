// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type React from "react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { GoalDraftScope } from "./goal-draft-scope";
import { Strategy } from "./strategy";

const fixture = vi.hoisted(() => ({
  session: "session-a",
  path: "/strategy",
  notify: vi.fn(),
  push: vi.fn(),
  member: true,
  identity: {
    actor: "actor-a",
    role: "owner",
    joinedAt: "2026-01-01T00:00:00.000Z",
    workspace: "workspace-a",
    failure: 0,
  },
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "subject-a",
    sessionId: fixture.session,
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: fixture.push }),
  usePathname: () => fixture.path,
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/modules/publishing/client/calendar-client", () => ({
  CalendarClient: () => null,
}));
function Route() {
  return (
    <GoalDraftScope>
      {fixture.path === "/strategy" ? <StrategyRoute /> : <p>Other route</p>}
    </GoalDraftScope>
  );
}
function StrategyRoute() {
  const state = useWorkspace();
  return state.status === "ready" && state.selectedWorkspace ? (
    <Strategy key={state.generation} path="/strategy" notify={fixture.notify} />
  ) : (
    <p>Checking membership</p>
  );
}
function response(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(status === 200 ? { data } : { error: data }),
    { status, headers: { "content-type": "application/json" } },
  );
}
function bootstrap() {
  if (fixture.identity.failure)
    return response(
      { code: "UNAVAILABLE", message: "Unavailable" },
      fixture.identity.failure,
    );
  return response({
    actor: {
      id: fixture.identity.actor,
      displayName: "Actor",
      imageUrl: null,
      email: null,
      timezone: "UTC",
      region: null,
    },
    workspaces: fixture.member
      ? [
          {
            id: fixture.identity.workspace,
            name: "Workspace",
            role: fixture.identity.role,
            joinedAt: fixture.identity.joinedAt,
          },
        ]
      : [],
    selectedWorkspaceId: fixture.member ? fixture.identity.workspace : null,
    preferenceVersion: 1,
    nextWorkspaceCursor: null,
  });
}
function setup(
  objective: (init?: RequestInit) => Promise<Response>,
  brand: () => Response | Promise<Response> = () =>
    response({ workspaceId: fixture.identity.workspace, fields: {} }),
  audiences = () => response({ items: [] }),
) {
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      paths.push(url);
      if (url === "/api/identity/bootstrap")
        return Promise.resolve(bootstrap());
      const pathname = new URL(url, "http://controlled.test").pathname;
      if (pathname === `/api/brand/${fixture.identity.workspace}/profile`)
        return Promise.resolve(brand());
      if (pathname === "/api/planning/objective") {
        expect(
          new URL(url, "http://controlled.test").searchParams.get(
            "workspaceId",
          ),
        ).toBe(fixture.identity.workspace);
        return objective(init);
      }
      if (pathname.endsWith("/audiences")) return Promise.resolve(audiences());
      if (pathname.endsWith("/campaigns"))
        return Promise.resolve(response({ items: [] }));
      throw new Error(`Unexpected controlled path ${pathname}`);
    }),
  );
  return paths;
}
async function open() {
  await screen.findByRole("button", { name: "Change" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Change" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
    target: { value: "Mine" },
  });
}
beforeEach(() => {
  fixture.session = "session-a";
  fixture.path = "/strategy";
  fixture.member = true;
  fixture.identity = {
    actor: "actor-a",
    role: "owner",
    joinedAt: "2026-01-01T00:00:00.000Z",
    workspace: "workspace-a",
    failure: 0,
  };
  fixture.notify.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("Goal recovery with mounted Identity and Planning transport", () => {
  it.each([403, 404])(
    "keeps the goal available after a restricted audience read (%i)",
    async (status) => {
      fixture.identity.role = "member";
      let reads = 0;
      const paths = setup(
        async () => response({ text: "Shared goal", version: 1 }),
        undefined,
        () => {
          // Stop a regression from remounting indefinitely.
          if (++reads > 1) return response({ items: [] });
          return response(
            {
              code: status === 403 ? "FORBIDDEN" : "NOT_FOUND",
              message: "Audience unavailable",
            },
            status,
          );
        },
      );
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      await screen.findByText("Shared goal", { exact: false });
      await open();
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Mine",
      );
      expect(reads).toBe(1);
      expect(
        paths.filter((path) => path === "/api/identity/bootstrap"),
      ).toHaveLength(2);
    },
  );

  it("offers editable presets for the current Brand and only saves on explicit submission", async () => {
    const writes: unknown[] = [];
    let current = { text: "Original", version: 4 };
    setup(
      async (init) => {
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body));
          writes.push(body);
          current = { text: body.text, version: 5 };
        }
        return response(current);
      },
      () =>
        response({
          workspaceId: fixture.identity.workspace,
          fields: { name: { value: "Acorn" } },
        }),
    );
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    const goal = screen.getByRole("textbox", { name: "Goal" });
    for (const name of [
      "Get more leads for Acorn",
      "Get more sales for Acorn",
      "Grow awareness of Acorn",
    ]) {
      fireEvent.click(await screen.findByRole("button", { name }));
      expect(goal).toHaveProperty("value", name);
    }
    expect(writes).toEqual([]);
    fireEvent.change(goal, {
      target: { value: "Grow awareness of Acorn locally" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    expect(writes).toEqual([
      { text: "Grow awareness of Acorn locally", expectedVersion: 4 },
    ]);
  });
  it.each([
    { workspaceId: "other", fields: { name: { value: "Private" } } },
    { workspaceId: "workspace-a", fields: {} },
  ])(
    "keeps free text without presets for an empty or mismatched Brand profile %#",
    async (profile) => {
      const reply = Promise.withResolvers<Response>();
      const paths = setup(
        async () => response(null),
        () => reply.promise,
      );
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      await open();
      expect(paths).toContain("/api/brand/workspace-a/profile");
      await act(async () => reply.resolve(response(profile)));
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Mine",
      );
      expect(
        screen.queryAllByRole("button", { name: /Get more|Grow awareness/ }),
      ).toHaveLength(0);
    },
  );
  it("reviews real 409 envelopes and saves only after explicit review at the new CAS version", async () => {
    let current = { text: "Original", version: 4 };
    const writes: RequestInit[] = [];
    const paths = setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        if (writes.length === 1) {
          current = { text: "Other", version: 5 };
          return response(
            {
              code: "CONFLICT",
              message: "The goal changed. Reload and try again.",
            },
            409,
          );
        }
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({ text: "Mine", expectedVersion: 5 });
        current = { text: body.text, version: 6 };
      }
      return response(current);
    });
    render(
      <StrictMode>
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>
      </StrictMode>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload current goal" }),
    );
    await screen.findByRole("button", { name: "Keep my goal" });
    expect(writes).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep my goal" }));
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    expect(writes).toHaveLength(2);
    expect(writes[1]?.headers).not.toEqual(writes[0]?.headers);
    expect(
      paths.filter((p) => p.includes("/objective?")).length,
    ).toBeGreaterThanOrEqual(4);
  });
  it("replays lost transport with the same scoped body and key and reads current state after historical ACK", async () => {
    const writes: RequestInit[] = [];
    let current = { text: "Original", version: 4 };
    setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        if (writes.length === 1) {
          current = { text: "Newer remote goal", version: 6 };
          throw new TypeError("Lost response");
        }
        return response({ text: "Mine", version: 5 });
      }
      return response(current);
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact goal save" }),
    );
    await screen.findByRole("button", { name: "Keep my goal" });
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body).toBe(writes[0]?.body);
    expect(writes[1]?.headers).toEqual(writes[0]?.headers);
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Mine",
    );
    expect(sessionStorage.length).toBe(0);
  });
  it("suppresses a late write and readback after actual current membership loss", async () => {
    let finish!: (r: Response) => void;
    const writes: RequestInit[] = [];
    const paths = setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return response({ text: "Original", version: 4 });
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    fixture.member = false;
    await act(async () => fireEvent(window, new Event("focus")));
    await screen.findByText("Checking membership");
    const before = paths.filter((p) => p.includes("/objective?")).length;
    await act(async () => finish(response({ text: "Mine", version: 5 })));
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(paths.filter((p) => p.includes("/objective?"))).toHaveLength(before);
    expect(writes).toHaveLength(1);
  });
});

describe("Goal edits across a same-member workspace refresh", () => {
  it.each([
    ["focus", true],
    ["online", true],
    ["focus", false],
    ["online", false],
  ] as const)(
    "retains exact recovery after %s with held transport %s",
    async (event, held) => {
      let current = { text: "Original", version: 4 };
      const writes: RequestInit[] = [];
      const reply = Promise.withResolvers<Response>();
      const paths = setup(async (init) => {
        if (init?.method === "PATCH") {
          writes.push(init);
          current = { text: "Mine", version: 5 };
          if (writes.length > 1) return response(current);
          if (held) return reply.promise;
          throw new TypeError("Lost response");
        }
        return response(current);
      });
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
      await waitFor(() => expect(writes).toHaveLength(1));
      if (!held) await screen.findByText(/Goal save is unconfirmed/);
      fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
        target: { value: "Later unsaved private edit" },
      });
      const before = paths.filter(
        (path) => path === "/api/identity/bootstrap",
      ).length;
      await act(async () => fireEvent(window, new Event(event)));
      await waitFor(() =>
        expect(
          paths.filter((path) => path === "/api/identity/bootstrap").length,
        ).toBeGreaterThan(before),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Change" })).toHaveProperty(
          "disabled",
          false,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
      expect
        .soft(screen.queryByRole("button", { name: "Retry exact goal save" }))
        .not.toBeNull();
      expect
        .soft(screen.getByRole("textbox", { name: "Goal" }))
        .toHaveProperty("value", "Later unsaved private edit");
      expect(writes).toHaveLength(1);
      if (held) await act(async () => reply.resolve(response(current)));
      expect(fixture.notify).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact goal save" }),
      );
      await screen.findByText("Goal save confirmed. Current goal checked.");
      expect(writes).toHaveLength(2);
      expect(writes[1]?.body).toBe(writes[0]?.body);
      expect(writes[1]?.headers).toEqual(writes[0]?.headers);
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Later unsaved private edit",
      );
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    },
  );

  it("rechecks the current version after an unsent private edit survives focus", async () => {
    let current = { text: "Original", version: 4 };
    let writes = 0;
    setup(async (init) => {
      if (init?.method === "PATCH") writes++;
      return response(current);
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    current = { text: "Newer workspace goal", version: 5 };
    await act(async () => fireEvent(window, new Event("focus")));
    await screen.findByText(/Newer workspace goal/);
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Mine",
    );
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current goal" }),
    );
    await screen.findByRole("button", { name: "Keep my goal" });
    expect(writes).toBe(0);
  });
});

describe("Goal page private draft boundaries", () => {
  it.each([
    "actor",
    "session",
    "workspace",
    "role",
    "rejoin",
    "removed",
    "forbidden",
    "signed out",
    "rejoin after outage",
    "route",
  ] as const)(
    "withdraws the old draft, retry and late confirmation on %s even when the original identity returns",
    async (scenario) => {
      const reply = Promise.withResolvers<Response>();
      const writes: RequestInit[] = [];
      const paths = setup(async (init) => {
        if (init?.method === "PATCH") {
          writes.push(init);
          return reply.promise;
        }
        return response({ text: "Original", version: 4 });
      });
      const view = () => (
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>
      );
      const { rerender } = render(view());
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
      await waitFor(() => expect(writes).toHaveLength(1));
      fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
        target: { value: "Private after request" },
      });
      const previous = fixture.identity;
      const initialReads = paths.filter((p) =>
        p.includes("/objective?"),
      ).length;
      if (scenario === "session") fixture.session = "session-b";
      if (scenario === "actor")
        fixture.identity = { ...previous, actor: "actor-b" };
      if (scenario === "workspace")
        fixture.identity = { ...previous, workspace: "workspace-b" };
      if (scenario === "role")
        fixture.identity = { ...previous, role: "member" };
      if (scenario === "rejoin after outage") {
        fixture.identity = { ...previous, failure: 503 };
        await act(async () => fireEvent(window, new Event("focus")));
        await screen.findByText("Checking membership");
      }
      if (scenario === "rejoin" || scenario === "rejoin after outage")
        fixture.identity = {
          ...previous,
          joinedAt: "2026-01-02T00:00:00.000Z",
        };
      if (scenario === "removed") fixture.member = false;
      if (scenario === "forbidden" || scenario === "signed out")
        fixture.identity = {
          ...previous,
          failure: scenario === "forbidden" ? 403 : 401,
        };
      if (scenario === "route") fixture.path = "/home";

      async function reload() {
        if (scenario === "route" || scenario === "session") rerender(view());
        else await act(async () => fireEvent(window, new Event("focus")));
      }
      await reload();
      if (scenario === "removed" || fixture.identity.failure)
        await screen.findByText("Checking membership");
      else if (scenario === "route") await screen.findByText("Other route");
      else {
        await waitFor(() =>
          expect(
            paths.filter((p) => p.includes("/objective?")).length,
          ).toBeGreaterThan(initialReads),
        );
        await screen.findByText(/Original/);
        fireEvent.click(screen.getByRole("button", { name: "Change" }));
        expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
          "value",
          "Original",
        );
        expect(
          screen.queryByRole("button", { name: "Retry exact goal save" }),
        ).toBeNull();
      }
      fixture.member = true;
      fixture.identity = previous;
      fixture.session = "session-a";
      fixture.path = "/strategy";
      await reload();
      await screen.findByText(/Original/);
      await act(async () =>
        reply.resolve(response({ text: "Mine", version: 5 })),
      );
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Original",
      );
      expect(
        screen.queryByRole("button", { name: "Retry exact goal save" }),
      ).toBeNull();
      expect(fixture.notify).not.toHaveBeenCalled();
      expect(writes).toHaveLength(1);
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    },
  );
});

it.each([
  { text: "Private malformed", version: 5, workspace_id: "another-workspace" },
  { text: "Private malformed", version: 0 },
  { text: "Private malformed", version: "1" },
  { text: "Private malformed" },
  { text: " ", version: 4 },
])(
  "does not open a goal from an invalid initial response %j",
  async (invalid) => {
    let reads = 0;
    setup(async () =>
      response(++reads === 1 ? invalid : { text: "Original", version: 4 }),
    );
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(reads).toBe(1));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Retry goal load" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/Private malformed/)).toBeNull();
    expect(screen.getByRole("button", { name: "Change" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry goal load" }));
    await screen.findByText(/Original/);
    await open();
    expect(reads).toBe(2);
  },
);

it("does not regress below the newest page read after the same member returns to an uncertain save", async () => {
  let writes = 0;
  let reads = 0;
  setup(async (init) => {
    if (init?.method === "PATCH") {
      if (++writes === 1) throw new TypeError("lost");
      return response({ text: "Mine", version: 5 });
    }
    reads++;
    if (reads === 1) return response({ text: "Original", version: 4 });
    if (reads === 3) return response({ text: "Mine", version: 5 });
    return response({ text: "Newer workspace goal", version: 6 });
  });
  render(
    <WorkspaceProvider>
      <Route />
    </WorkspaceProvider>,
  );
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
  await screen.findByText(/Goal save is unconfirmed/);
  await act(async () => fireEvent(window, new Event("focus")));
  await screen.findByText(/Newer workspace goal/);
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Retry exact goal save" }),
  );
  await waitFor(() => expect(reads).toBe(3));
  expect(fixture.notify).not.toHaveBeenCalled();
  expect(screen.queryByText(/Newer workspace goal/)).not.toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: "Check saved goal" }),
  );
  await screen.findByRole("button", { name: "Keep my goal" });
  expect(writes).toBe(2);
  expect(reads).toBe(4);
});

describe("Goal recovery after a temporary bootstrap failure", () => {
  it.each(["unsent", "unconfirmed", "acknowledged"] as const)(
    "hides the %s draft until the same member returns",
    async (phase) => {
      const writes: RequestInit[] = [];
      let current = { text: "Original", version: 4 };
      let offline = false;
      setup(async (init) => {
        if (init?.method === "PATCH") {
          writes.push(init);
          current = { text: "Mine", version: 5 };
          if (phase === "unconfirmed" && writes.length === 1)
            throw new TypeError("Lost reply");
          if (phase === "acknowledged") offline = true;
          return response(current);
        }
        if (offline) throw new TypeError("Read failed");
        return response(current);
      });
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      await open();
      if (phase !== "unsent") {
        fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
        await screen.findByRole("alert");
      }
      fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
        target: { value: "Later draft" },
      });
      fixture.identity.failure = 503;
      await act(async () => fireEvent(window, new Event("focus")));
      await screen.findByText("Checking membership");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByDisplayValue("Later draft")).toBeNull();
      expect(localStorage.length + sessionStorage.length).toBe(0);

      offline = false;
      fixture.identity.failure = 0;
      await act(async () => fireEvent(window, new Event("online")));
      await screen.findByText(new RegExp(current.text));
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Later draft",
      );
      expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
        "disabled",
        true,
      );
      if (phase === "unsent") {
        fireEvent.click(
          screen.getByRole("button", { name: "Reload current goal" }),
        );
        await screen.findByRole("button", { name: "Keep my goal" });
        expect(writes).toHaveLength(0);
      } else {
        expect(writes).toHaveLength(1);
        const name =
          phase === "acknowledged"
            ? "Check saved goal"
            : "Retry exact goal save";
        fireEvent.click(screen.getByRole("button", { name }));
        await screen.findByText("Goal save confirmed. Current goal checked.");
        if (phase === "acknowledged") expect(writes).toHaveLength(1);
        else {
          expect(writes).toHaveLength(2);
          expect(writes[1]?.body).toBe(writes[0]?.body);
          expect(writes[1]?.headers).toEqual(writes[0]?.headers);
        }
        expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
          "value",
          "Later draft",
        );
      }
      expect(fixture.notify).not.toHaveBeenCalled();
    },
  );
});

describe("Goal completions after the editor closes", () => {
  it.each(["write", "readback", "validation"] as const)(
    "keeps a later edit when the %s arrives after Escape",
    async (phase) => {
      const gate = Promise.withResolvers<void>();
      const writes: RequestInit[] = [];
      let current = { text: "Original", version: 4 };
      let waiting = false;
      setup(async (init) => {
        if (init?.method === "PATCH") {
          writes.push(init);
          if (writes.length === 1 && phase !== "readback") {
            waiting = true;
            await gate.promise;
            if (phase === "validation")
              return response(
                { code: "VALIDATION_ERROR", message: "Rejected" },
                422,
              );
          }
          const body = JSON.parse(String(init.body));
          current = { text: body.text, version: current.version + 1 };
        } else if (writes.length === 1 && phase === "readback") {
          waiting = true;
          await gate.promise;
        }
        return response(current);
      });
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
      await waitFor(() => expect(waiting).toBe(true));
      fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
        target: { value: "Next goal" },
      });
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => gate.resolve());
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Next goal",
      );
      expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(fixture.notify).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Reload current goal" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Keep my goal" }),
      );
      expect(writes).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(JSON.parse(String(writes[1]?.body))).toEqual({
        text: "Next goal",
        expectedVersion: phase === "validation" ? 4 : 5,
      });
      await waitFor(() =>
        expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
      );
    },
  );

  it("does not dismiss an audiences drawer opened while a goal save is pending", async () => {
    const gate = Promise.withResolvers<void>();
    let saved = false;
    setup(async (init) => {
      if (init?.method === "PATCH") {
        await gate.promise;
        saved = true;
      }
      return response(
        saved ? { text: "Mine", version: 5 } : { text: "Original", version: 4 },
      );
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "0 audiences" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New audience" }), {
      target: { value: "Returning customers" },
    });
    await act(async () => gate.resolve());
    await screen.findByText(/Mine/);
    expect(
      screen.getByRole("textbox", { name: "New audience" }),
    ).toHaveProperty("value", "Returning customers");
  });
});
