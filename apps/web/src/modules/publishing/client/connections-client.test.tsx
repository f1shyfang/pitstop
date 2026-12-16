// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { ConnectionsClient } from "./connections-client";

const mock = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    current() {
      return this;
    },
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => mock.workspace,
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: mock.request }),
}));
const account = {
  id: "10000000-0000-4000-8000-000000000001",
  revision: "7",
  provider: "youtube",
  displayName: "Workspace channel",
  handle: null,
  status: "connected",
  grantedScopes: [],
  capabilities: [],
};
const verified: PilotConnectionOpeningSummary = {
  state: "verified",
  used: "1",
  held: "0",
  knownUsedLowerBound: "1",
  knownHeldLowerBound: "0",
  snapshotSequence: "4",
  reason: null,
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
});
beforeEach(() => {
  mock.workspace.status = "ready";
  mock.workspace.selectedWorkspace.id = "workspace-a";
  mock.workspace.actor.id = "actor-a";
  mock.workspace.selectedWorkspace.role = "owner";
  mock.workspace.generation = 1;
});
describe("pilot existing-account connection client commands", () => {
  it("shows bounded continuation and retains disconnected history on the next page", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    const historical = {
      ...account,
      id: "10000000-0000-4000-8000-000000000002",
      displayName: "Historical channel",
      status: "disabled",
    };
    mock.request.mockImplementation(async (path: string) => {
      if (path.includes("/accounts"))
        return path.includes("cursor=")
          ? { items: [historical], nextCursor: null }
          : { items: [account], nextCursor: "next-page" };
      return { items: [], nextCursor: null };
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/Workspace channel/);
    expect(screen.queryByText(/Historical channel/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    await screen.findByText(/Historical channel/);
    expect(
      screen.queryByRole("button", { name: "Load more accounts" }),
    ).toBeNull();
    expect(
      mock.request.mock.calls.filter(([path]) => path.includes("/accounts")),
    ).toHaveLength(2);
  });

  it("retains a failed cursor for retry and serializes continuation clicks", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    let attempts = 0;
    let finish: ((value: unknown) => void) | undefined;
    mock.request.mockImplementation(async (path: string) => {
      if (!path.includes("cursor="))
        return { items: [account], nextCursor: "retry-cursor" };
      if (++attempts === 1) throw new Error("controlled page outage");
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/Workspace channel/);
    fireEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    await screen.findByRole("alert");
    const button = screen.getByRole("button", { name: "Load more accounts" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(attempts).toBe(2);
    await act(async () =>
      finish?.({
        items: [
          account,
          { ...account, id: "other", displayName: "Recovered history" },
        ],
        nextCursor: null,
      }),
    );
    await screen.findByText(/Recovered history/);
    expect(screen.getAllByText(/Workspace channel/)).toHaveLength(1);
    expect(
      mock.request.mock.calls.filter(([path]) =>
        path.includes("cursor=retry-cursor"),
      ),
    ).toHaveLength(2);
  });

  it.each(["workspace", "generation", "signout"])(
    "hides and rejects a late continuation after %s changes",
    async (kind) => {
      mock.workspace.selectedWorkspace.role = "member";
      let finish: ((value: unknown) => void) | undefined;
      let signal: AbortSignal | undefined;
      mock.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.includes("cursor=")) {
            signal = init?.signal as AbortSignal;
            return new Promise((resolve) => {
              finish = resolve;
            });
          }
          return { items: [account], nextCursor: "old-cursor" };
        },
      );
      const view = render(<ConnectionsClient notify={vi.fn()} />);
      await screen.findByText(/Workspace channel/);
      fireEvent.click(
        screen.getByRole("button", { name: "Load more accounts" }),
      );
      if (kind === "workspace")
        mock.workspace.selectedWorkspace.id = "workspace-b";
      else if (kind === "generation") mock.workspace.generation++;
      else mock.workspace.status = "signed_out";
      mock.request.mockResolvedValue({ items: [], nextCursor: null });
      view.rerender(<ConnectionsClient notify={vi.fn()} />);
      expect(screen.queryByText(/Workspace channel/)).toBeNull();
      expect(signal?.aborted).toBe(true);
      await act(async () =>
        finish?.({
          items: [{ ...account, displayName: "Stale private history" }],
          nextCursor: null,
        }),
      );
      expect(screen.queryByText(/Stale private history/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("resets loaded history and continuation after a successful disconnect", async () => {
    let disconnected = false;
    const history = {
      ...account,
      id: "history",
      displayName: "Older disconnected history",
      status: "disabled",
    };
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          disconnected = true;
          return { localAccessRevoked: true };
        }
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/connection-capacity")) return verified;
        if (path.includes("cursor="))
          return { items: [history], nextCursor: null };
        return {
          items: [
            { ...account, status: disconnected ? "disabled" : "connected" },
          ],
          nextCursor: "more-history",
        };
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/Workspace channel/);
    fireEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    await screen.findByText(/Older disconnected history/);
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(screen.queryByText(/Older disconnected history/)).toBeNull(),
    );
    await screen.findByRole("button", { name: "Load more accounts" });
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/accounts")),
    ).toHaveLength(2);
  });

  it("does not notify from a platform request aborted by a workspace change", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    let fail: ((reason: unknown) => void) | undefined;
    mock.request.mockImplementation(
      async (_path: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return new Promise((_resolve, reject) => {
            fail = reject;
          });
        return { items: [], nextCursor: null };
      },
    );
    const notify = vi.fn();
    const view = render(<ConnectionsClient notify={notify} />);
    await screen.findByText(
      "No social accounts connected to this workspace yet.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "What do you need?" }),
      { target: { value: "Owned platform request" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    expect(fail).toBeTypeOf("function");
    mock.workspace.generation++;
    view.rerender(<ConnectionsClient notify={notify} />);
    await act(async () =>
      fail?.(new DOMException("Workspace context changed.", "AbortError")),
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps the same request key on an uncertain refresh retry and binds disconnect to the displayed account revision", async () => {
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/accounts"))
          return { items: [account], nextCursor: null };
        if (path.endsWith("/connection-capacity")) return verified;
        if (init?.method === "POST")
          throw new Error("controlled uncertain response");
        return { localAccessRevoked: true };
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(
      "Pilot connections: 1 connected, 0 awaiting completion, out of five slots.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh connection" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Refresh connection" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh connection" }));
    await waitFor(() =>
      expect(
        mock.request.mock.calls.filter(([path]) =>
          path.endsWith("/connections/youtube"),
        ),
      ).toHaveLength(2),
    );
    const starts = mock.request.mock.calls
      .filter(([path]) => path.endsWith("/connections/youtube"))
      .map(([, init]) => JSON.parse(init.body));
    expect(starts[0]).toMatchObject({
      mode: "refresh",
      connectionId: account.id,
      expectedAccountRevision: "7",
    });
    expect(starts[1].requestKey).toBe(starts[0].requestKey);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([, init]) => init?.method === "DELETE"),
      ).toBe(true),
    );
    const [, init] =
      mock.request.mock.calls.find(([, init]) => init?.method === "DELETE") ??
      [];
    expect(JSON.parse(init.body)).toMatchObject({
      expectedAccountRevision: "7",
    });
    expect(JSON.parse(init.body).requestKey).not.toBe(starts[0].requestKey);
  });
  it("requires an explicit inventory review and sends its displayed opening sequence", async () => {
    let opening: PilotConnectionOpeningSummary = {
      ...verified,
      state: "unavailable",
      used: null,
      held: null,
      reason: "missing_source_binding",
    };
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/accounts"))
          return { items: [account], nextCursor: null };
        if (init?.method === "POST") {
          opening = verified;
          return verified;
        }
        return opening;
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    const button = await screen.findByRole("button", {
      name: "Review connection capacity",
    });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(
      mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(true),
    );
    const [, init] =
      mock.request.mock.calls.find(([, init]) => init?.method === "POST") ?? [];
    expect(JSON.parse(init.body)).toMatchObject({
      expectedSnapshotSequence: "4",
      disclosureVersion: "current-publishing-connections-v1",
    });
  });
  it("keeps connection mutations unavailable to a workspace member", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    mock.request.mockResolvedValue({ items: [account], nextCursor: null });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/Workspace channel/);
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh connection" }),
    ).toBeNull();
    for (const button of screen.getAllByRole("button", {
      name: /^(Connect|Add account)$/u,
    }))
      expect(button.hasAttribute("disabled")).toBe(true);
    expect(
      mock.request.mock.calls.some(([path]) =>
        path.endsWith("/connection-capacity"),
      ),
    ).toBe(false);
  });
  it("keeps existing account reads visible when pilot enrollment or capacity is unavailable", async () => {
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/connection-flows"))
        return { items: [], nextCursor: null };
      if (path.endsWith("/accounts"))
        return { items: [account], nextCursor: null };
      throw new Error("controlled pilot unavailable");
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/Connection capacity is unavailable/u);
    expect(screen.getByText(/Workspace channel/u)).toBeTruthy();
    expect(screen.queryByText(/Connected accounts could not load/u)).toBeNull();
    for (const button of screen.getAllByRole("button", {
      name: /^(Connect|Add account)$/u,
    }))
      expect(button.hasAttribute("disabled")).toBe(true);
  });
  it("binds cancellation to the actual offered flow revision", async () => {
    window.history.replaceState(
      {},
      "",
      "/?publishingFlow=10000000-0000-4000-8000-000000000002",
    );
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/accounts")) return { items: [], nextCursor: null };
        if (path.endsWith("/connection-capacity")) return verified;
        if (path.endsWith("/select"))
          throw new Error("controlled uncertain response");
        if (path.endsWith("/cancel")) return { status: "denied" };
        if (init?.method === undefined)
          return {
            flowId: "10000000-0000-4000-8000-000000000002",
            revision: "3",
            candidates: [
              {
                providerSubject: "offered-channel",
                displayName: "Offered channel",
                handle: null,
                capabilities: {},
              },
            ],
          };
        throw new Error("unexpected command");
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByRole("button", { name: "Connect selected account" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel connection" }));
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([path]) => path.endsWith("/cancel")),
      ).toBe(true),
    );
    const cancelled = mock.request.mock.calls.find(([path]) =>
      path.endsWith("/cancel"),
    )?.[1];
    expect(JSON.parse(cancelled.body)).toEqual({ expectedFlowRevision: "3" });
  });
  it("finds the original held authorization through the mounted recovery child after an uncertain start response", async () => {
    let saved = false;
    const flowId = "10000000-0000-4000-8000-000000000008";
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/accounts")) return { items: [], nextCursor: null };
      if (path.endsWith("/connection-capacity")) return verified;
      if (path.endsWith("/connection-flows"))
        return {
          items: saved
            ? [
                {
                  flowId,
                  revision: "1",
                  provider: "youtube",
                  mode: "connect",
                  connectionId: account.id,
                  phase: "pending",
                  expiresAt: "2026-11-15T22:00:00.000Z",
                  actions: {
                    resumeAuthorization: true,
                    chooseAccount: false,
                    cancelKnown: true,
                  },
                  blockedReason: null,
                },
              ]
            : [],
          nextCursor: null,
        };
      if (path.endsWith("/connections/youtube")) {
        saved = true;
        throw new Error("controlled lost response after save");
      }
      throw new Error("unexpected command");
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(
      "Pilot connections: 1 connected, 0 awaiting completion, out of five slots.",
    );
    const row = screen.getByText("YouTube").closest(".info-row");
    if (!row) throw new Error("provider_row_missing");
    fireEvent.click(
      within(row as HTMLElement).getByRole("button", { name: "Connect" }),
    );
    await screen.findByRole("button", { name: "Resume authorization" });
    expect(
      mock.request.mock.calls.filter(([path]) =>
        path.endsWith("/connections/youtube"),
      ),
    ).toHaveLength(1);
  });
});

const returnFlow = "10000000-0000-4000-8000-000000000002";
function choices(revision = "3") {
  return {
    status: "selecting",
    flowId: returnFlow,
    revision,
    candidates: ["First", "Second"].map((displayName) => ({
      providerSubject: displayName,
      displayName,
      handle: null,
      capabilities: {},
    })),
  };
}
function returnRequest(handler: (path: string, init?: RequestInit) => unknown) {
  window.history.replaceState(
    {},
    "",
    `/?keep=yes&publishingFlow=${returnFlow}#details`,
  );
  mock.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/connection-flows"))
      return { items: [], nextCursor: null };
    if (path.endsWith("/accounts")) return { items: [], nextCursor: null };
    if (path.endsWith("/connection-capacity")) return verified;
    return handler(path, init);
  });
}
describe("OAuth return selection recovery", () => {
  it("locks an uncertain exact selection across readback and retries the identical command", async () => {
    let attempts = 0;
    returnRequest((path) => {
      if (path.endsWith("/select")) {
        if (++attempts === 1) throw new Error("lost reply");
        return { status: "complete", accountId: account.id };
      }
      return choices();
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByText(/selection outcome is uncertain/i);
    expect(
      screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Cancel connection" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload account choices" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Retry exact account selection" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact account selection" }),
    );
    await waitFor(() => expect(attempts).toBe(2));
    const writes = mock.request.mock.calls.filter(([path]) =>
      path.endsWith("/select"),
    );
    expect(writes[1][1].body).toBe(writes[0][1].body);
    await waitFor(() => expect(screen.queryByRole("radio")).toBeNull());
    expect(window.location.search).toBe("?keep=yes");
    expect(window.location.hash).toBe("#details");
  });
  it("retries a failed initial choice read without starting another authorization", async () => {
    let reads = 0;
    returnRequest(() => {
      if (++reads === 1) throw new Error("unavailable");
      return choices();
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload account choices" }),
    );
    await screen.findByRole("radio", { name: "First" });
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });
  it("requires explicit new choice after a definitive revision conflict", async () => {
    let revision = "3";
    returnRequest((path) => {
      if (path.endsWith("/select")) {
        revision = "4";
        throw Object.assign(new Error("conflict"), {
          status: 409,
          code: "CONFLICT",
        });
      }
      return choices(revision);
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByText(/authorization changed/i);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload account choices" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(
      screen
        .getByRole("button", { name: "Connect selected account" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Second" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect selected account" }),
    );
    await waitFor(() =>
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
      ).toHaveLength(2),
    );
    expect(
      JSON.parse(
        mock.request.mock.calls.filter(([path]) =>
          path.endsWith("/select"),
        )[1][1].body,
      ),
    ).toEqual({ providerSubject: "Second", expectedFlowRevision: "4" });
  });
  it.each(["denied", "no_accounts"])(
    "shows an untrusted %s return hint without writing",
    async (hint) => {
      returnRequest(() => choices());
      window.history.replaceState({}, "", `/?publishingConnection=${hint}`);
      render(<ConnectionsClient notify={vi.fn()} />);
      await screen.findByText(/return link reports/i);
      expect(
        mock.request.mock.calls.some(([path]) => path.includes("/oauth/")),
      ).toBe(false);
      expect(
        mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
    },
  );
  it.each(["not-an-id", `${returnFlow}&publishingFlow=${returnFlow}`])(
    "rejects malformed or duplicate flow hints: %s",
    async (value) => {
      returnRequest(() => choices());
      window.history.replaceState({}, "", `/?publishingFlow=${value}`);
      render(<ConnectionsClient notify={vi.fn()} />);
      await screen.findByText(/return link is invalid/i);
      expect(
        mock.request.mock.calls.some(([path]) => path.includes("/oauth/")),
      ).toBe(false);
    },
  );
});

describe("OAuth selection scope and transport fences", () => {
  it("serializes a held command and blocks alternate choices and new authorization", async () => {
    let finish!: (value: unknown) => void;
    returnRequest((path) =>
      path.endsWith("/select")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : choices(),
    );
    const notify = vi.fn();
    render(<ConnectionsClient notify={notify} />);
    const connect = await screen.findByRole("button", {
      name: "Connect selected account",
    });
    fireEvent.click(connect);
    fireEvent.click(connect);
    expect(
      screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
    ).toBe(true);
    for (const button of screen.getAllByRole("button", {
      name: /^(Connect|Add account)$/,
    }))
      expect(button.hasAttribute("disabled")).toBe(true);
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
    ).toHaveLength(1);
    await act(async () =>
      finish({ status: "complete", accountId: account.id }),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Social account connected."),
    );
  });
  it.each(["role", "actor", "workspace", "generation", "status"])(
    "ignores a late selection acknowledgement after authoritative %s changes before render",
    async (field) => {
      let finish!: (value: unknown) => void;
      returnRequest((path) =>
        path.endsWith("/select")
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : choices(),
      );
      const notify = vi.fn();
      render(<ConnectionsClient notify={notify} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Connect selected account" }),
      );
      if (field === "role") mock.workspace.selectedWorkspace.role = "member";
      if (field === "actor") mock.workspace.actor.id = "other-actor";
      if (field === "workspace")
        mock.workspace.selectedWorkspace.id = "other-workspace";
      if (field === "generation") mock.workspace.generation++;
      if (field === "status") mock.workspace.status = "signed_out";
      await act(async () =>
        finish({ status: "complete", accountId: account.id }),
      );
      expect(notify).not.toHaveBeenCalled();
      expect(window.location.search).toContain("publishingFlow");
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/accounts")),
      ).toHaveLength(1);
    },
  );
  it("refuses a stale visible owner command before rerender", async () => {
    returnRequest(() => choices());
    render(<ConnectionsClient notify={vi.fn()} />);
    const connect = await screen.findByRole("button", {
      name: "Connect selected account",
    });
    mock.workspace.selectedWorkspace.role = "member";
    fireEvent.click(connect);
    expect(
      mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
  });
  it("retains exact uncertain intent through failed readback and a later conflicting replay", async () => {
    let reads = 0,
      writes = 0;
    returnRequest((path) => {
      if (path.endsWith("/select")) {
        if (++writes === 1) throw new Error("lost reply");
        throw Object.assign(new Error("conflict"), {
          status: 409,
          code: "CONFLICT",
        });
      }
      if (++reads > 1) throw new Error("read unavailable");
      return choices();
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByRole("button", {
      name: "Retry exact account selection",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Reload account choices" }),
    );
    await screen.findByText(/Account choices could not be loaded/);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact account selection" }),
    );
    await waitFor(() => expect(writes).toBe(2));
    expect(
      screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText(/selection outcome is uncertain/i)).toBeTruthy();
    const bodies = mock.request.mock.calls
      .filter(([path]) => path.endsWith("/select"))
      .map(([, init]) => init.body);
    expect(bodies[0]).toBe(bodies[1]);
  });
  it("replays uncertain cancellation with the original revision and no select or new start", async () => {
    let writes = 0;
    returnRequest((path) => {
      if (path.endsWith("/cancel")) {
        if (++writes === 1) throw new Error("lost cancellation");
        return { status: "denied" };
      }
      return choices();
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel connection" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact cancellation" }),
    );
    await waitFor(() => expect(writes).toBe(2));
    const bodies = mock.request.mock.calls
      .filter(([path]) => path.endsWith("/cancel"))
      .map(([, init]) => init.body);
    expect(bodies).toEqual([
      JSON.stringify({ expectedFlowRevision: "3" }),
      JSON.stringify({ expectedFlowRevision: "3" }),
    ]);
    expect(
      mock.request.mock.calls.some(
        ([path]) => path.endsWith("/select") || path.includes("/connections/"),
      ),
    ).toBe(false);
  });
  it.each(["mismatch", "duplicates", "revision", "oversized"])(
    "does not expose malformed %s choices",
    async (kind) => {
      returnRequest(() => {
        const page = choices();
        if (kind === "mismatch") page.flowId = account.id;
        if (kind === "duplicates")
          page.candidates[1].providerSubject =
            page.candidates[0].providerSubject;
        if (kind === "revision") page.revision = "9000000000000001";
        if (kind === "oversized")
          page.candidates = Array.from({ length: 101 }, (_, i) => ({
            ...page.candidates[0],
            providerSubject: String(i),
          }));
        return page;
      });
      render(<ConnectionsClient notify={vi.fn()} />);
      await screen.findByText(/Account choices could not be loaded/);
      expect(screen.queryByRole("radio")).toBeNull();
      expect(
        mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
    },
  );
});

it("prerenders without reading a browser return URL on the server", () => {
  const browserWindow = globalThis.window;
  vi.stubGlobal("window", undefined);
  try {
    expect(() =>
      renderToString(<ConnectionsClient notify={vi.fn()} />),
    ).not.toThrow();
  } finally {
    vi.stubGlobal("window", browserWindow);
  }
});
