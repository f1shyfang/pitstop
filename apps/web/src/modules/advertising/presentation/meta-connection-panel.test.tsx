// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetaConnectionPanel } from "./meta-connection-panel";

type TestWorkspace = {
  actor: { id: string };
  generation: number;
  selectedWorkspace: { id: string; role: string };
  status: "ready";
  current: () => TestWorkspace;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};
const testState = vi.hoisted(() => ({
  workspace: null as unknown as TestWorkspace,
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
  fetch: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => testState.workspace,
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => testState.auth }));

type Connection = {
  id: string;
  state: string;
  revision: number;
  verifiedAt: string | null;
  readiness: "credential_ready" | "reconnect_required" | "not_connected";
  reason: string | null;
  accountCount: number;
};
const connection: Connection = {
  id: "conn-a",
  state: "connected",
  revision: 4,
  verifiedAt: "2026-10-01T00:00:00.000Z",
  readiness: "credential_ready",
  reason: null,
  accountCount: 1,
};
const account = {
  id: "account-a",
  connectionId: "conn-a",
  name: "Northwind",
  currency: "USD",
  timezone: "America/Los_Angeles",
  state: "connected",
  revision: 1,
  verifiedAt: "2026-10-01T00:00:00.000Z",
};
const candidate = {
  id: "choice-a",
  selectionId: "opaque-selection-token-abcdefghijklmnopqrstuvwxyz0123456789",
  connectionId: "conn-a",
  name: "Pending account",
  currency: "CAD",
  timezone: "UTC",
  accountStatus: 1,
  expiresAt: "2026-10-31T00:00:00.000Z",
};
function workspace(role = "owner", generation = 1) {
  const value: TestWorkspace = {
    actor: { id: "actor-a" },
    generation,
    selectedWorkspace: { id: "workspace-a", role },
    status: "ready",
    clear: vi.fn(),
    refresh: vi.fn(),
    current: () => testState.workspace,
  };
  return value;
}
function response(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(
      status >= 400 ? { error: data } : { data, meta: { requestId: "test" } },
    ),
    { status, headers: { "content-type": "application/json" } },
  );
}
function page<T>(
  items: T[],
  configuration: "configured" | "unavailable" = "configured",
) {
  return { items, nextCursor: null, configuration };
}
function installFetch(
  overrides: (url: URL, init: RequestInit) => unknown = (url) => {
    if (url.pathname.endsWith("/pending")) return page([candidate]);
    if (url.searchParams.get("kind") === "connections")
      return page([connection]);
    if (url.searchParams.get("kind") === "accounts") return page([account]);
    return {};
  },
) {
  testState.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) =>
      response(overrides(new URL(String(input), window.location.origin), init)),
  );
  vi.stubGlobal("fetch", testState.fetch);
}
const notify = vi.fn();

beforeEach(() => {
  testState.workspace = workspace();
  testState.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  testState.fetch.mockReset();
  notify.mockReset();
  window.history.replaceState({}, "", "/settings/integrations/ad-account");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MetaConnectionPanel", () => {
  it("loads sanitized persisted rows and keeps recovered choices separate until selection succeeds", async () => {
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(
      (await screen.findAllByText(/Connected; credential is available/)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(/Northwind · USD · America\/Los_Angeles/),
    ).toBeTruthy();
    expect(screen.getByText(/Pending account · CAD · UTC/)).toBeTruthy();
    expect(
      testState.fetch.mock.calls.some(([url]) =>
        String(url).endsWith("/pending?limit=25"),
      ),
    ).toBe(true);
    const radio = screen.getByLabelText(/Pending account/);
    fireEvent.click(radio);
    fireEvent.click(
      screen.getByRole("button", { name: "Save selected account" }),
    );
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/select") &&
            init?.method === "POST" &&
            init.body ===
              JSON.stringify({ selectionId: candidate.selectionId }),
        ),
      ).toBe(true),
    );
    expect(
      notify.mock.lastCall?.[0].some(
        (row: { id: string }) => row.id === candidate.id,
      ),
    ).toBe(false);
  });

  it("does not request owner-only pending tokens or render mutation controls for members", async () => {
    testState.workspace = workspace("member");
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(
      await screen.findByText(/members can view connection status/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Connect Meta account" }),
    ).toBeNull();
    expect(
      testState.fetch.mock.calls.some(([url]) =>
        String(url).includes("/pending"),
      ),
    ).toBe(false);
  });

  it("shows server configuration unavailability as an error state rather than an empty list", async () => {
    installFetch((url) =>
      url.searchParams.get("kind") === "connections"
        ? page([], "unavailable")
        : page([]),
    );
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(
      await screen.findByText(
        /server configuration or secure credential storage/,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("No Meta connections are saved for this workspace."),
    ).toBeNull();
    expect(
      screen.getByText(/Offline campaign drafts remain available/),
    ).toBeTruthy();
  });

  it("sends only the reviewed connect and reconnect bodies and the displayed revision", async () => {
    installFetch((url) => {
      if (url.pathname.endsWith("/start"))
        return {
          redirectUrl: "https://outside.example/v23.0/dialog/oauth",
          expiresAt: "2026-10-31T00:00:00.000Z",
        };
      if (url.pathname.endsWith("/pending")) return page([]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Meta account" }),
    );
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/start") &&
            init?.body === JSON.stringify({ mode: "connect" }),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Connect Meta account" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/start") &&
            init?.body ===
              JSON.stringify({
                mode: "reconnect",
                connectionId: connection.id,
                expectedRevision: connection.revision,
              }),
        ),
      ).toBe(true),
    );
  });

  it("disconnects only the displayed connection revision after clear confirmation", async () => {
    installFetch();
    const confirmation = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(confirmation).toHaveBeenCalledWith(
      expect.stringContaining("does not revoke Meta permissions"),
    );
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith(`/meta/${connection.id}`) &&
            init?.method === "DELETE" &&
            init.body ===
              JSON.stringify({ expectedRevision: connection.revision }),
        ),
      ).toBe(true),
    );
  });

  it("treats callback query hints as prompts to reload, then removes them without accepting foreign workspace context", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/integrations/ad-account?meta_status=connected&workspaceId=workspace-b",
    );
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(await screen.findByText(/different workspace/)).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(
      testState.fetch.mock.calls.every(
        ([url]) => !String(url).includes("workspace-b"),
      ),
    ).toBe(true);
  });
});
