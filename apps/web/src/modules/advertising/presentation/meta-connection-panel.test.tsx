// @vitest-environment jsdom

import {
  act,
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
  id: "11111111-1111-4111-8111-111111111111",
  state: "connected",
  revision: 4,
  verifiedAt: "2026-10-01T00:00:00.000Z",
  readiness: "credential_ready",
  reason: null,
  accountCount: 1,
};
const secondConnection: Connection = {
  ...connection,
  id: "99999999-9999-4999-8999-999999999999",
  state: "not_connected",
  revision: 2,
  verifiedAt: null,
  readiness: "not_connected",
  accountCount: 0,
};
const account = {
  id: "22222222-2222-4222-8222-222222222222",
  connectionId: "11111111-1111-4111-8111-111111111111",
  name: "Northwind",
  currency: "USD",
  timezone: "America/Los_Angeles",
  state: "connected",
  revision: 1,
  verifiedAt: "2026-10-01T00:00:00.000Z",
};
const candidate = {
  id: "33333333-3333-4333-8333-333333333333",
  selectionId: "opaque-selection-token-abcdefghijklmnopqrstuvwxyz0123456789",
  connectionId: "11111111-1111-4111-8111-111111111111",
  name: "Pending account",
  currency: "CAD",
  timezone: "UTC",
  accountStatus: 1,
  expiresAt: "2026-10-31T00:00:00.000Z",
};
const candidateTestNow = Date.parse("2026-10-30T12:00:00.000Z");
function workspace(role = "owner", generation = 1) {
  const value: TestWorkspace = {
    actor: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    generation,
    selectedWorkspace: { id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", role },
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
function apiError(
  code: string,
  message: string,
  status: number,
  fields?: Record<string, string>,
) {
  return new Response(
    JSON.stringify({
      error: {
        code,
        message,
        requestId: "test-error",
        ...(fields ? { fields } : {}),
      },
    }),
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
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const result = await overrides(
        new URL(String(input), window.location.origin),
        init,
      );
      return result instanceof Response ? result : response(result);
    },
  );
  vi.stubGlobal("fetch", testState.fetch);
}
const notify = vi.fn();

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(candidateTestNow);
  testState.workspace = workspace();
  testState.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  testState.fetch.mockReset();
  notify.mockReset();
  window.history.replaceState({}, "", "/settings/integrations/ad-account");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Disconnect" }))[0]!,
    );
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

  it("rechecks saved state after an unknown disconnect outcome without replaying the mutation", async () => {
    let attempts = 0;
    installFetch((url, init) => {
      if (init.method === "DELETE") {
        attempts++;
        return apiError("INTERNAL_ERROR", "private detail", 504, {
          outcome: "unknown",
        });
      }
      if (url.searchParams.get("kind") === "connections")
        return page(attempts ? [] : [connection]);
      return page([]);
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(await screen.findByText(/outcome is unknown/)).toBeTruthy();
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(attempts).toBe(1);
  });

  it("renders disabled pending-account status but does not allow selection", async () => {
    const disabledCandidate = { ...candidate, accountStatus: 2 };
    installFetch((url) => {
      if (url.pathname.endsWith("/pending")) return page([disabledCandidate]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(await screen.findByText(/disabled · expires/)).toBeTruthy();
    expect(
      screen.getByLabelText(/Pending account/).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Save selected account" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each([
    candidate.expiresAt,
    new Date(Date.parse(candidate.expiresAt) + 1000).toISOString(),
  ])("rejects pending choices at or after their expiry (%s)", async (now) => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(now));
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    const radio = await screen.findByLabelText(/Pending account/);
    const save = screen.getByRole("button", { name: "Save selected account" });
    expect(radio.hasAttribute("disabled")).toBe(true);
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(radio);
    fireEvent.click(save);
    expect(
      testState.fetch.mock.calls.some(([url]) =>
        String(url).endsWith("/select"),
      ),
    ).toBe(false);
  });

  it("uses the shared API error envelope for HTTP 417 and reloads before a deliberate retry", async () => {
    installFetch((url, init) => {
      if (url.pathname.endsWith("/select"))
        return apiError(
          "VALIDATION_ERROR",
          "The pending choice expired.",
          417,
          { selectionId: "This choice has expired." },
        );
      if (url.pathname.endsWith("/pending")) return page([candidate]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(await screen.findByLabelText(/Pending account/));
    fireEvent.click(
      screen.getByRole("button", { name: "Save selected account" }),
    );
    expect(
      await screen.findByText(/selectionId: This choice has expired/),
    ).toBeTruthy();
    expect(
      testState.fetch.mock.calls.filter(([url]) =>
        String(url).endsWith("/pending?limit=25"),
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      testState.fetch.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/select") && init?.method === "POST",
      ),
    ).toBe(true);
  });

  it("aborts prior-session reads and ignores their late private rows", async () => {
    const requests: Array<{
      url: string;
      signal: AbortSignal | null;
      resolve: (value: Response) => void;
    }> = [];
    testState.fetch.mockImplementation(
      (input: RequestInfo | URL, init: RequestInit = {}) =>
        new Promise<Response>((resolve) => {
          requests.push({
            url: String(input),
            signal: init.signal ?? null,
            resolve,
          });
        }),
    );
    vi.stubGlobal("fetch", testState.fetch);
    const view = render(<MetaConnectionPanel onAccountsChange={notify} />);
    await waitFor(() => expect(requests.length).toBe(3));
    expect(
      requests.every((request) => request.signal && !request.signal.aborted),
    ).toBe(true);
    testState.auth = {
      isLoaded: true,
      isSignedIn: true,
      sessionId: "session-b",
    };
    view.rerender(<MetaConnectionPanel onAccountsChange={notify} />);
    await waitFor(() => expect(requests.length).toBe(6));
    expect(
      requests.slice(0, 3).every((request) => request.signal?.aborted),
    ).toBe(true);
    await act(async () => {
      for (const request of requests.slice(3)) {
        const url = new URL(request.url, window.location.origin);
        const data = url.pathname.endsWith("/pending")
          ? page([])
          : url.searchParams.get("kind") === "connections"
            ? page([connection])
            : page([{ ...account, name: "Current session account" }]);
        request.resolve(response(data));
      }
    });
    expect(await screen.findByText(/Current session account/)).toBeTruthy();
    await act(async () => {
      for (const request of requests.slice(0, 3)) {
        const url = new URL(request.url, window.location.origin);
        const data = url.pathname.endsWith("/pending")
          ? page([candidate])
          : url.searchParams.get("kind") === "connections"
            ? page([connection])
            : page([{ ...account, name: "Prior session private account" }]);
        request.resolve(response(data));
      }
    });
    expect(screen.queryByText(/Prior session private account/)).toBeNull();
    expect(screen.getByText(/Current session account/)).toBeTruthy();
  });

  it("retains loaded connection pages when the account filter reloads only accounts", async () => {
    installFetch((url) => {
      if (url.pathname.endsWith("/pending")) return page([candidate]);
      if (url.searchParams.get("kind") === "connections")
        return url.searchParams.has("cursor")
          ? { ...page([connection, secondConnection]), nextCursor: null }
          : { ...page([connection]), nextCursor: "connections-page-2" };
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load more connections" }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Reconnect" }).length).toBe(
        2,
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Load more connections" }),
    ).toBeNull();
    fireEvent.change(
      screen.getByLabelText("Filter saved accounts by connection"),
      { target: { value: secondConnection.id } },
    );
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.some(
          ([input]) =>
            String(input).includes("kind=accounts") &&
            String(input).includes(`connectionId=${secondConnection.id}`),
        ),
      ).toBe(true),
    );
    expect(screen.getAllByRole("button", { name: "Reconnect" }).length).toBe(2);
    expect(
      screen.getByLabelText("Filter saved accounts by connection"),
    ).toHaveProperty("value", secondConnection.id);
    expect(screen.getByText(/Pending account · CAD · UTC/)).toBeTruthy();
  });

  it("keeps the chosen account query authoritative through successful mutation refresh", async () => {
    let resolveDelete: ((value: Response) => void) | undefined;
    let rejectDelete: ((error: Error) => void) | undefined;
    installFetch((url) => {
      if (url.pathname.endsWith(`/meta/${connection.id}`))
        return new Promise<Response>((resolve, reject) => {
          resolveDelete = resolve;
          rejectDelete = reject;
        });
      if (url.pathname.endsWith("/pending")) return page([candidate]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection, secondConnection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    const filter = (await screen.findByLabelText(
      "Filter saved accounts by connection",
    )) as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: secondConnection.id } });
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.filter(
          ([input]) =>
            String(input).includes("kind=accounts") &&
            String(input).includes(`connectionId=${secondConnection.id}`),
        ).length,
      ).toBeGreaterThan(0),
    );
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Disconnect" }))[0]!,
    );
    await waitFor(() => expect(resolveDelete).toBeTypeOf("function"));
    expect(filter.disabled).toBe(true);
    await act(async () => resolveDelete?.(response({})));
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.filter(
          ([input]) =>
            String(input).includes("kind=accounts") &&
            String(input).includes(`connectionId=${secondConnection.id}`),
        ).length,
      ).toBeGreaterThan(1),
    );
    expect(filter.value).toBe(secondConnection.id);
    expect(screen.getByText(/Pending account · CAD · UTC/)).toBeTruthy();
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Disconnect" }))[0]!,
    );
    await waitFor(() => expect(rejectDelete).toBeTypeOf("function"));
    expect(filter.disabled).toBe(true);
    const filteredLoadsBeforeRejection = testState.fetch.mock.calls.filter(
      ([input]) =>
        String(input).includes("kind=accounts") &&
        String(input).includes(`connectionId=${secondConnection.id}`),
    ).length;
    await act(async () =>
      rejectDelete?.(new Error("filtered mutation failed")),
    );
    expect(
      await screen.findByText(/Meta connection could not be updated/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        testState.fetch.mock.calls.filter(
          ([input]) =>
            String(input).includes("kind=accounts") &&
            String(input).includes(`connectionId=${secondConnection.id}`),
        ).length,
      ).toBeGreaterThan(filteredLoadsBeforeRejection),
    );
    expect(filter.value).toBe(secondConnection.id);
  });

  it("prevents filter changes during a mutation and ignores a late rejected mutation after session change", async () => {
    let rejectDelete: ((error: Error) => void) | undefined;
    installFetch((url, init) => {
      if (url.pathname.endsWith(`/meta/${connection.id}`))
        return new Promise<Response>((_resolve, reject) => {
          rejectDelete = reject;
          expect(init.signal?.aborted).toBe(false);
        });
      if (url.pathname.endsWith("/pending")) return page([candidate]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const view = render(<MetaConnectionPanel onAccountsChange={notify} />);
    const filter = await screen.findByLabelText(
      "Filter saved accounts by connection",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(rejectDelete).toBeTypeOf("function"));
    expect((filter as HTMLSelectElement).disabled).toBe(true);
    testState.auth = {
      isLoaded: true,
      isSignedIn: true,
      sessionId: "session-b",
    };
    view.rerender(<MetaConnectionPanel onAccountsChange={notify} />);
    await waitFor(() =>
      expect(testState.fetch.mock.calls.length).toBeGreaterThan(3),
    );
    rejectDelete?.(new Error("late stale delete failure"));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Reconnect" }).length).toBe(
        1,
      ),
    );
    expect(screen.queryByText(/late stale delete failure/)).toBeNull();
  });

  it("drops a delayed OAuth start response after its session is replaced", async () => {
    let resolveStart: ((value: Response) => void) | undefined;
    installFetch((url) => {
      if (url.pathname.endsWith("/start"))
        return new Promise<Response>((resolve) => {
          resolveStart = resolve;
        });
      if (url.pathname.endsWith("/pending")) return page([]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    const view = render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Meta account" }),
    );
    await waitFor(() => expect(resolveStart).toBeTypeOf("function"));
    testState.auth = {
      isLoaded: true,
      isSignedIn: true,
      sessionId: "session-b",
    };
    view.rerender(<MetaConnectionPanel onAccountsChange={notify} />);
    await act(async () => {
      resolveStart?.(
        response({
          redirectUrl:
            "https://www.facebook.com/v26.0/dialog/oauth?client_id=123&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback&response_type=code&scope=ads_read&state=opaque",
          expiresAt: "2026-10-31T00:00:00.000Z",
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Reconnect" }).length).toBe(
        1,
      ),
    );
    expect(window.location.pathname).toBe("/settings/integrations/ad-account");
    expect(screen.queryByText(/cannot be opened safely/)).toBeNull();
  });

  it("aborts and ignores a late rejected mutation after unmount", async () => {
    let rejectDelete: ((error: Error) => void) | undefined;
    const mutationSignals: AbortSignal[] = [];
    installFetch((url, init) => {
      if (url.pathname.endsWith(`/meta/${connection.id}`))
        return new Promise<Response>((_resolve, reject) => {
          if (init.signal) mutationSignals.push(init.signal);
          rejectDelete = reject;
        });
      if (url.pathname.endsWith("/pending")) return page([candidate]);
      if (url.searchParams.get("kind") === "connections")
        return page([connection]);
      if (url.searchParams.get("kind") === "accounts") return page([account]);
      return {};
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const view = render(<MetaConnectionPanel onAccountsChange={notify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(rejectDelete).toBeTypeOf("function"));
    const notificationsBeforeUnmount = notify.mock.calls.length;
    view.unmount();
    expect(mutationSignals[0]?.aborted).toBe(true);
    rejectDelete?.(new Error("late unmounted mutation rejection"));
    await act(async () => Promise.resolve());
    expect(notify).toHaveBeenCalledTimes(notificationsBeforeUnmount);
  });

  it("checks saved state after an uncertain callback without restarting OAuth", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/integrations/ad-account?meta_status=unknown&workspaceId=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    );
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(
      await screen.findByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(screen.getByText(/outcome is unknown/)).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(
      testState.fetch.mock.calls.every(
        ([, init]) => (init?.method ?? "GET") === "GET",
      ),
    ).toBe(true);
  });

  it("treats callback query hints as prompts to reload, then removes them without accepting foreign workspace context", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/integrations/ad-account?meta_status=connected&workspaceId=bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb",
    );
    installFetch();
    render(<MetaConnectionPanel onAccountsChange={notify} />);
    expect(await screen.findByText(/different workspace/)).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(
      testState.fetch.mock.calls.every(
        ([url]) =>
          !String(url).includes("bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb"),
      ),
    ).toBe(true);
  });
});
