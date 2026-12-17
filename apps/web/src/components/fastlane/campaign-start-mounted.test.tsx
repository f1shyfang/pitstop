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
import { clearCampaignStartMemory } from "./campaign-start-recovery";
import { Strategy } from "./strategy";

const fixture = vi.hoisted(() => ({
  push: vi.fn(),
  session: "session-a",
  member: true,
  path: "/strategy/new",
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
const audience = "22222222-2222-4222-8222-222222222222";
const campaign = "11111111-1111-4111-8111-111111111111";
function Route() {
  const state = useWorkspace();
  return state.status === "ready" && state.selectedWorkspace ? (
    <Strategy key={state.generation} path={fixture.path} notify={vi.fn()} />
  ) : (
    <p>Checking current membership</p>
  );
}
function response(data: unknown) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
beforeEach(() => {
  clearCampaignStartMemory();
  sessionStorage.clear();
  fixture.push.mockReset();
  fixture.member = true;
  fixture.session = "session-a";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("Manual campaign starts with current WorkspaceProvider", () => {
  it.each([
    ["/strategy/new", true],
    [`/strategy/${audience}/plan`, true],
    ["/strategy/new", false],
    [`/strategy/${audience}/plan`, false],
  ] as const)(
    "handles interrupted POST at %s with membership retained %s",
    async (path, retained) => {
      fixture.path = path;
      let bootstraps = 0;
      const writes: RequestInit[] = [];
      const rows = new Map<string, { id: string }>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) => {
          const pathname = new URL(url, "http://controlled.test").pathname;
          if (url === "/api/identity/bootstrap") {
            bootstraps++;
            return Promise.resolve(
              response({
                actor: {
                  id: "actor-a",
                  displayName: "Actor",
                  imageUrl: null,
                  email: null,
                  timezone: "UTC",
                  region: null,
                },
                workspaces: fixture.member
                  ? [
                      {
                        id: "workspace-a",
                        name: "Workspace",
                        role: "owner",
                        joinedAt: "2026-01-01T00:00:00.000Z",
                      },
                    ]
                  : [],
                selectedWorkspaceId: fixture.member ? "workspace-a" : null,
                preferenceVersion: 1,
                nextWorkspaceCursor: null,
              }),
            );
          }
          if (pathname.endsWith("/campaigns") && init?.method === "POST") {
            writes.push(init);
            const key = (init.headers as Record<string, string>)[
              "Idempotency-Key"
            ];
            const existing = rows.get(key);
            if (existing) return Promise.resolve(response(existing));
            rows.set(key, { id: campaign });
            return new Promise<Response>((_, reject) => {
              init.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("interrupted", "AbortError")),
                { once: true },
              );
            });
          }
          if (pathname.endsWith("/audiences"))
            return Promise.resolve(
              response({
                items: [
                  { id: audience, label: "Audience", version: 1, active: true },
                ],
              }),
            );
          if (pathname.endsWith("/campaigns"))
            return Promise.resolve(response({ items: [...rows.values()] }));
          if (pathname.endsWith("/objective"))
            return Promise.resolve(response(null));
          throw new Error(`Unexpected controlled request ${url}`);
        }),
      );
      render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name:
            path === "/strategy/new"
              ? "Plan for this audience"
              : "Open planner",
        }),
      );
      await waitFor(() => expect(writes).toHaveLength(1));
      fixture.member = retained;
      await act(async () => {
        fireEvent(window, new Event("focus"));
      });
      await waitFor(() => expect(bootstraps).toBe(2));
      if (!retained) {
        await screen.findByText("Checking current membership");
        expect(
          screen.queryByRole("button", { name: "Retry exact campaign start" }),
        ).toBeNull();
        expect(writes).toHaveLength(1);
        expect(rows.size).toBe(1);
        expect(fixture.push).not.toHaveBeenCalled();
        return;
      }
      const retry = await screen.findByRole("button", {
        name: "Retry exact campaign start",
      });
      await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
      fireEvent.click(retry);
      await waitFor(() =>
        expect(fixture.push).toHaveBeenCalledWith(
          `/strategy/campaign/${campaign}`,
        ),
      );
      expect(writes).toHaveLength(2);
      expect(writes[1].body).toBe(writes[0].body);
      expect(writes[1].headers).toEqual(writes[0].headers);
      expect(rows.size).toBe(1);
    },
  );
  let independentRows: Array<{ id: string }> = [];
  function independentTransport(
    post: (init: RequestInit) => Promise<Response>,
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        const pathname = new URL(url, "http://controlled.test").pathname;
        if (url === "/api/identity/bootstrap")
          return Promise.resolve(
            response({
              actor: {
                id: "actor-a",
                displayName: "Actor",
                imageUrl: null,
                email: null,
                timezone: "UTC",
                region: null,
              },
              workspaces: [
                {
                  id: "workspace-a",
                  name: "Workspace",
                  role: "owner",
                  joinedAt: "2026-01-01T00:00:00.000Z",
                },
              ],
              selectedWorkspaceId: "workspace-a",
              preferenceVersion: 1,
              nextWorkspaceCursor: null,
            }),
          );
        if (pathname.endsWith("/campaigns") && init?.method === "POST")
          return post(init);
        if (pathname.endsWith("/audiences"))
          return Promise.resolve(
            response({
              items: [
                { id: audience, label: "Audience", version: 1, active: true },
              ],
            }),
          );
        if (pathname.endsWith("/campaigns"))
          return Promise.resolve(response({ items: independentRows }));
        if (pathname.endsWith("/objective"))
          return Promise.resolve(response(null));
        throw Error("Unexpected controlled path");
      }),
    );
  }
  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])(
    "rejects stale real-provider path roundtrip returned=%s strict=%s",
    async (returned, strict) => {
      fixture.path = `/strategy/${audience}/plan`;
      let release: (response: Response) => void = () => {
        throw new Error("Held transport not started");
      };
      const writes: RequestInit[] = [];
      independentTransport((init) => {
        writes.push(init);
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      });
      const tree = () =>
        strict ? (
          <StrictMode>
            <WorkspaceProvider>
              <Route />
            </WorkspaceProvider>
          </StrictMode>
        ) : (
          <WorkspaceProvider>
            <Route />
          </WorkspaceProvider>
        );
      const view = render(tree());
      fireEvent.click(
        await screen.findByRole("button", { name: "Open planner" }),
      );
      await waitFor(() => expect(writes).toHaveLength(1));
      fixture.path = "/strategy/33333333-3333-4333-8333-333333333333/plan";
      view.rerender(tree());
      if (returned) {
        fixture.path = `/strategy/${audience}/plan`;
        view.rerender(tree());
      }
      expect(writes[0].signal?.aborted).toBe(false);
      await act(async () => release(response({ id: campaign })));
      expect(fixture.push).not.toHaveBeenCalled();
      expect(writes).toHaveLength(1);
    },
  );
  it("retains missing-marker ownership until exact retry or deliberate separate creation", async () => {
    fixture.path = `/strategy/${audience}/plan`;
    const writes: RequestInit[] = [];
    const rows = new Map<string, { id: string }>();
    independentRows = [];
    independentTransport(async (init) => {
      writes.push(init);
      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      if (!rows.has(key)) rows.set(key, { id: crypto.randomUUID() });
      independentRows = [...rows.values()];
      throw TypeError("Synthetic committed response loss");
    });
    const view = render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open planner" }),
    );
    await screen.findByText(/may already have been created/);
    const firstKey = new Headers(writes[0].headers).get("Idempotency-Key");
    expect(firstKey).toMatch(/^[0-9a-f-]{36}$/);
    sessionStorage.removeItem(sessionStorage.key(0) ?? "");
    view.rerender(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Read current campaign recovery" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await act(async () => {});
    expect(
      new Set(
        writes.map((init) => new Headers(init.headers).get("Idempotency-Key")),
      ).size,
    ).toBe(1);
    expect(rows.size).toBe(1);
    expect(writes).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    );
    await screen.findByText(/may already have been created/);
    expect(writes).toHaveLength(2);
    expect(rows.size).toBe(1);
    expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
      firstKey,
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: /I reviewed saved campaigns/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare a separate campaign" }),
    );
    expect(writes).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await screen.findByText(/may already have been created/);
    expect(writes).toHaveLength(3);
    expect(rows.size).toBe(2);
    expect(new Headers(writes[2].headers).get("Idempotency-Key")).not.toBe(
      firstKey,
    );
  });

  it("keeps a current held command through healthy StrictMode rerenders", async () => {
    fixture.path = `/strategy/${audience}/plan`;
    const writes: RequestInit[] = [];
    let release: (r: Response) => void = () => {
      throw Error("Transport not started");
    };
    independentTransport((init) => {
      writes.push(init);
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const tree = () => (
      <StrictMode>
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>
      </StrictMode>
    );
    const view = render(tree());
    fireEvent.click(
      await screen.findByRole("button", { name: "Open planner" }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    view.rerender(tree());
    view.rerender(tree());
    await act(async () => release(response({ id: campaign })));
    expect(fixture.push).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
  });
});
