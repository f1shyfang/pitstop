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
import { WorkspaceProvider } from "@/components/providers/workspace-provider";
import Pitstop from "./app";

const fixture = vi.hoisted(() => ({
  path: "/settings/account",
  signOut: vi.fn<() => Promise<void>>(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-user-a",
    sessionId: "session-a",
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
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => "test-key",
  usePlanningWorkspace: () => ({ generation: 1 }),
  usePlanningFetch: () => vi.fn(async () => ({})),
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./chat", () => ({
  ChatThread: () => null,
  RecentChats: () => null,
  Composer: () => null,
}));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", async () => {
  const { IdentityAccount } = await import(
    "@/modules/identity/client/settings"
  );
  return { Settings: () => <IdentityAccount /> };
});
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

function bootstrapResponse(): Response {
  return new Response(
    JSON.stringify({
      data: {
        actor: {
          id: "actor-a",
          displayName: "Ari Account",
          imageUrl: null,
          email: "ari@example.test",
          timezone: "UTC",
          region: null,
        },
        workspaces: [
          {
            id: "workspace-a",
            name: "Old tenant",
            role: "owner",
            joinedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        selectedWorkspaceId: "workspace-a",
        preferenceVersion: 1,
        nextWorkspaceCursor: null,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Identity bootstrap count is separate from the read-only sidebar Pilot request.
let fetchCount: number;
let pilotReadCount: number;
let lateBootstrap: ReturnType<typeof deferred<Response>>;

beforeEach(() => {
  fixture.path = "/settings/account";
  fixture.signOut.mockReset();
  fetchCount = 0;
  pilotReadCount = 0;
  lateBootstrap = deferred<Response>();
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) => {
      if (
        path === "/api/billing/workspaces/workspace-a/pilot" &&
        !init?.method
      ) {
        pilotReadCount += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                state: "unconfigured",
                policyVersion: "mvp-free-pilot-v1",
                policyHash: null,
                meters: null,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (path !== "/api/identity/bootstrap" || init?.method !== "POST")
        throw Error("Unexpected route in mounted signout fixture.");
      fetchCount += 1;
      return fetchCount === 1
        ? Promise.resolve(bootstrapResponse())
        : lateBootstrap.promise;
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("mounted identity shell signout recovery", () => {
  it("clears immediately, preserves a safe failure, and retries only on user action", async () => {
    const firstSignOut = deferred<void>();
    fixture.signOut
      .mockImplementationOnce(() => firstSignOut.promise)
      .mockResolvedValueOnce(undefined);

    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Ari Account");
    await waitFor(() => expect(pilotReadCount).toBe(1));
    await waitFor(() =>
      expect(screen.getAllByText("Old tenant").length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      await screen.findByRole("heading", { name: "Sign in to continue" }),
    ).toBeTruthy();
    expect(screen.queryByText("Old tenant")).toBeNull();
    expect(fixture.signOut).toHaveBeenCalledOnce();

    await act(async () =>
      firstSignOut.reject(new Error("provider detail must stay private")),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Sign out could not be completed.",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).not.toContain(
      "provider detail",
    );
    expect(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
    ).toBe("/sign-in");
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(fetchCount).toBe(1);
    expect(pilotReadCount).toBe(1);
    expect(screen.queryByText("Ari Account")).toBeNull();
    expect(screen.queryByText("Old tenant")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry sign out" }));
    await waitFor(() => expect(fixture.signOut).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(
      screen.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeTruthy();
    expect(fetchCount).toBe(1);
    expect(pilotReadCount).toBe(1);
  });

  it("discards a tenant bootstrap response that completes after signout failure", async () => {
    fixture.signOut.mockRejectedValueOnce(
      new Error("provider detail must stay private"),
    );
    render(
      <WorkspaceProvider>
        <Pitstop />
      </WorkspaceProvider>,
    );
    await screen.findByText("Ari Account");
    await waitFor(() => expect(pilotReadCount).toBe(1));

    // Hold an identity response in flight so the signout path must fence stale tenant work.
    await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(fetchCount).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: /No workspace/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await act(async () => undefined);
    expect(fixture.signOut).toHaveBeenCalledOnce();

    expect(
      await screen.findByRole("heading", {
        name: "Sign out could not be completed.",
      }),
    ).toBeTruthy();
    expect(fetchCount).toBe(2);
    expect(pilotReadCount).toBe(1);
    await act(async () => lateBootstrap.resolve(bootstrapResponse()));
    expect(
      screen.getByRole("heading", { name: "Sign out could not be completed." }),
    ).toBeTruthy();
    expect(screen.queryByText("Ari Account")).toBeNull();
    expect(screen.queryByText("Old tenant")).toBeNull();
    expect(fetchCount).toBe(2);
    expect(pilotReadCount).toBe(1);
  });
});
