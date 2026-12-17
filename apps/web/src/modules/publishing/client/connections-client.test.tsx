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
import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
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
vi.mock("@/lib/client/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/api-fetch")>()),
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
          return disconnectReceipt();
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
    fireEvent.change(screen.getByRole("textbox", { name: "Platform name" }), {
      target: { value: "Separate platform" },
    });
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
        return disconnectReceipt();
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
                  expiresAt: "2099-01-01T00:00:00.000Z",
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
    expiresAt: "2099-01-01T00:00:00.000Z",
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

function recoveryItem(
  flowId = returnFlow,
  blockedReason: string | null = null,
) {
  return {
    flowId,
    revision: "3",
    provider: "youtube",
    mode: "connect",
    connectionId: null,
    phase: "selecting",
    expiresAt:
      blockedReason === "expired"
        ? "2026-12-01T00:00:00.000Z"
        : "2099-01-01T00:00:00.000Z",
    blockedReason,
    actions: {
      resumeAuthorization: false,
      chooseAccount: blockedReason !== "expired",
      cancelKnown: blockedReason !== "expired",
    },
  };
}
function concurrentReturn(
  handler: (path: string, init?: RequestInit) => unknown,
) {
  window.history.replaceState({}, "", `/?publishingFlow=${returnFlow}`);
  mock.request.mockImplementation(async (path: string, init?: RequestInit) => {
    const result = handler(path, init);
    if (result !== undefined) return result;
    if (path.endsWith("/connection-flows"))
      return { items: [], nextCursor: null };
    if (path.endsWith("/accounts")) return { items: [], nextCursor: null };
    if (path.endsWith("/connection-capacity")) return verified;
    if (!init?.method) return choices();
    if (path.endsWith("/select"))
      return { status: "complete", accountId: account.id };
    if (path.endsWith("/cancel")) return { status: "denied" };
    throw new Error("Unexpected command");
  });
}
describe("shared OAuth intent and inventory coordination", () => {
  it("blocks selection while list cancellation is held", async () => {
    let finish!: (value: unknown) => void;
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return { items: [recoveryItem()], nextCursor: null };
      if (path.endsWith("/cancel"))
        return new Promise((resolve) => {
          finish = resolve;
        });
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    const select = await screen.findByRole("button", {
      name: "Connect selected account",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    expect(select.hasAttribute("disabled")).toBe(true);
    fireEvent.click(select);
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
    ).toHaveLength(0);
    await act(async () => finish({ status: "denied" }));
  });
  it("retires a definitive selection conflict after explicit successful list cancellation", async () => {
    let cancelled = false;
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return { items: cancelled ? [] : [recoveryItem()], nextCursor: null };
      if (path.endsWith("/select"))
        throw Object.assign(new Error("conflict"), { status: 409 });
      if (path.endsWith("/cancel")) {
        cancelled = true;
        return { status: "denied" };
      }
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByText(/authorization changed/i);
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel authorization" }),
    );
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.queryByText(/Original request:/)).toBeNull();
    for (const button of screen.getAllByRole("button", { name: "Connect" }))
      expect(button.hasAttribute("disabled")).toBe(false);
  });
  it("keeps exact list-cancel retry when the committed flow disappears after a lost reply", async () => {
    let writes = 0;
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return { items: writes ? [] : [recoveryItem()], nextCursor: null };
      if (path.endsWith("/cancel")) {
        if (++writes === 1) throw new Error("lost reply");
        return { status: "denied" };
      }
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact cancellation" }),
    );
    await waitFor(() => expect(writes).toBe(2));
    const commands = mock.request.mock.calls.filter(([path]) =>
      path.endsWith("/cancel"),
    );
    expect(commands[1][1].body).toBe(commands[0][1].body);
    await waitFor(() => expect(screen.queryByRole("radio")).toBeNull());
  });
  it("offers explicit view exit when a rejected selection and unavailable choices have no remaining flow", async () => {
    let conflicted = false;
    concurrentReturn((path, init) => {
      if (path.endsWith("/select")) {
        conflicted = true;
        throw Object.assign(new Error("conflict"), { status: 409 });
      }
      if (path.includes("/oauth/") && !init?.method && conflicted)
        throw Object.assign(new Error("closed elsewhere"), { status: 409 });
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByText(/authorization changed/i);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload account choices" }),
    );
    await screen.findByText(/Account choices could not be loaded/);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Close unavailable account choices",
      }),
    );
    expect(window.location.search).toBe("");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });
  it("blocks a fresh selection for known expired inventory while retaining known cleanup", async () => {
    concurrentReturn((path) =>
      path.endsWith("/connection-flows")
        ? { items: [recoveryItem(returnFlow, "expired")], nextCursor: null }
        : undefined,
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/expired and is awaiting/);
    expect(
      (
        await screen.findByRole("button", { name: "Connect selected account" })
      ).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Cancel connection" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  it("blocks return selection behind an earlier held new-connection command", async () => {
    let reject!: (error: Error) => void;
    concurrentReturn((path) =>
      path.includes("/connections/")
        ? new Promise((_, fail) => {
            reject = fail;
          })
        : undefined,
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    const buttons = await screen.findAllByRole("button", { name: "Connect" });
    fireEvent.click(buttons[0]);
    fireEvent.click(
      screen.getByRole("button", { name: "Connect selected account" }),
    );
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
    ).toHaveLength(0);
    await act(async () => reject(new Error("not started")));
  });
  it("locks other flows' resume and choose during unresolved selection", async () => {
    const second = {
      ...recoveryItem(account.id),
      actions: {
        resumeAuthorization: true,
        chooseAccount: true,
        cancelKnown: true,
      },
    };
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return { items: [second], nextCursor: null };
      if (path.endsWith("/select")) throw new Error("lost response");
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByRole("button", {
      name: "Retry exact account selection",
    });
    for (const name of [
      "Choose account",
      "Resume authorization",
      "Cancel authorization",
    ])
      expect(
        screen.getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
  });
  it("never resurrects old inventory after a confirmed selection and fresh empty read", async () => {
    let finish!: (value: unknown) => void,
      reads = 0;
    concurrentReturn((path) =>
      path.endsWith("/connection-flows") && ++reads === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : undefined,
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await screen.findByText("No unfinished authorizations.");
    await act(async () =>
      finish({ items: [recoveryItem()], nextCursor: null }),
    );
    expect(screen.queryByRole("button", { name: "Choose account" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel authorization" }),
    ).toBeNull();
  });
  it("refreshes capacity after confirmation even if account readback fails", async () => {
    let accountReads = 0,
      capacityReads = 0;
    concurrentReturn((path) => {
      if (path.endsWith("/accounts")) {
        if (++accountReads > 1) throw new Error("read unavailable");
        return { items: [], nextCursor: null };
      }
      if (path.endsWith("/connection-capacity"))
        return {
          ...verified,
          used: ++capacityReads === 1 ? "0" : "1",
          held: capacityReads === 1 ? "1" : "0",
        };
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText(/0 connected, 1 awaiting completion/);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByText(/Connected accounts could not load/);
    await waitFor(() => expect(capacityReads).toBe(2));
    expect(screen.queryByText(/0 connected, 1 awaiting completion/)).toBeNull();
    await screen.findByText(/1 connected, 0 awaiting completion/);
  });
});

it("blocks selection behind a held recovery resume and preserves the explicit second subject", async () => {
  let fail!: (error: Error) => void;
  concurrentReturn((path) => {
    if (path.endsWith("/connection-flows"))
      return {
        items: [
          {
            ...recoveryItem(account.id),
            actions: {
              resumeAuthorization: true,
              chooseAccount: true,
              cancelKnown: true,
            },
          },
        ],
        nextCursor: null,
      };
    if (path.endsWith("/resume"))
      return new Promise((_, reject) => {
        fail = reject;
      });
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(await screen.findByRole("radio", { name: "Second" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Resume authorization" }),
  );
  const select = screen.getByRole("button", {
    name: "Connect selected account",
  });
  expect(select.hasAttribute("disabled")).toBe(true);
  fireEvent.click(select);
  expect(
    mock.request.mock.calls.some(([path]) => path.endsWith("/select")),
  ).toBe(false);
  await act(async () => fail(new Error("controlled unavailable resume")));
  await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
  fireEvent.click(select);
  await waitFor(() =>
    expect(
      mock.request.mock.calls.some(([path]) => path.endsWith("/select")),
    ).toBe(true),
  );
  expect(
    JSON.parse(
      mock.request.mock.calls.find(([path]) => path.endsWith("/select"))?.[1]
        ?.body ?? "null",
    ),
  ).toEqual({ providerSubject: "Second", expectedFlowRevision: "3" });
});
it("does not resurrect a held inventory page after a confirmed selection", async () => {
  let finish!: (value: unknown) => void,
    reads = 0;
  concurrentReturn((path) => {
    if (path.includes("/connection-flows?cursor="))
      return new Promise((resolve) => {
        finish = resolve;
      });
    if (path.endsWith("/connection-flows"))
      return ++reads === 1
        ? { items: [recoveryItem(account.id)], nextCursor: "page-two" }
        : { items: [], nextCursor: null };
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more authorizations" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Connect selected account" }),
  );
  await screen.findByText("No unfinished authorizations.");
  await act(async () => finish({ items: [recoveryItem()], nextCursor: null }));
  expect(screen.queryByRole("button", { name: "Choose account" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Cancel authorization" }),
  ).toBeNull();
});
it("never offers view exit or a replacement subject for an uncertain write after closed-flow readback", async () => {
  let unknown = false;
  concurrentReturn((path, init) => {
    if (path.endsWith("/select")) {
      unknown = true;
      throw new Error("lost reply");
    }
    if (path.includes("/oauth/") && !init?.method && unknown)
      throw Object.assign(new Error("closed"), { status: 409 });
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Connect selected account" }),
  );
  await screen.findByRole("button", { name: "Retry exact account selection" });
  fireEvent.click(
    screen.getByRole("button", { name: "Reload account choices" }),
  );
  await screen.findByText(/Account choices could not be loaded/);
  expect(
    screen.queryByRole("button", { name: "Close unavailable account choices" }),
  ).toBeNull();
  expect(
    screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Retry exact account selection" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("can resolve exact list cancellation while the earlier initial candidate read is still held", async () => {
  let finish!: (value: unknown) => void,
    writes = 0;
  concurrentReturn((path, init) => {
    if (path.endsWith("/connection-flows"))
      return { items: writes ? [] : [recoveryItem()], nextCursor: null };
    if (path.includes("/oauth/") && !init?.method)
      return new Promise((resolve) => {
        finish = resolve;
      });
    if (path.endsWith("/cancel")) {
      if (++writes === 1) throw new Error("lost reply");
      return { status: "denied" };
    }
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  await screen.findByText("Loading account choices…");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  const retry = await screen.findByRole("button", {
    name: "Retry exact cancellation",
  });
  expect(retry.hasAttribute("disabled")).toBe(false);
  fireEvent.click(retry);
  await waitFor(() => expect(window.location.search).toBe(""));
  expect(screen.queryByText("Loading account choices…")).toBeNull();
  await act(async () => finish(choices()));
  expect(screen.queryByRole("radio")).toBeNull();
  expect(writes).toBe(2);
});

it.each([
  "?keep=yes#settings",
  "?publishingConnection=denied&keep=yes#settings",
])(
  "allows an explicit definite list-only exit preserving URL %s",
  async (url) => {
    let closed = false;
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return { items: closed ? [] : [recoveryItem()], nextCursor: null };
      if (path.endsWith("/cancel")) {
        closed = true;
        throw Object.assign(new Error("closed elsewhere"), { status: 409 });
      }
    });
    window.history.replaceState({}, "", `/settings/integrations${url}`);
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    await screen.findByText(/authorization changed/i);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current accounts" }),
    );
    await screen.findByText("No unfinished authorizations.");
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Close unavailable account choices",
      }),
    );
    expect(window.location.search + window.location.hash).toBe(url);
    expect(screen.queryByText(/Original request:/)).toBeNull();
    await waitFor(() => {
      for (const button of screen.getAllByRole("button", { name: "Connect" }))
        expect(button.hasAttribute("disabled")).toBe(false);
    });
  },
);
it("cannot rehabilitate failed F1 choices by cancelling F2", async () => {
  let reads = 0,
    closed = false;
  concurrentReturn((path, init) => {
    if (path.endsWith("/connection-flows"))
      return {
        items: closed ? [] : [recoveryItem(account.id)],
        nextCursor: null,
      };
    if (path.endsWith(`/${account.id}/cancel`)) {
      closed = true;
      return { status: "denied" };
    }
    if (path.includes("/oauth/") && !init?.method) {
      if (++reads === 1) return choices();
      throw Object.assign(new Error("closed F1"), { status: 409 });
    }
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  await screen.findByRole("radio", { name: "First" });
  fireEvent.click(
    screen.getByRole("button", { name: "Reload account choices" }),
  );
  await screen.findByText(/Account choices could not be loaded/);
  fireEvent.click(screen.getByRole("button", { name: "Cancel authorization" }));
  await screen.findByText("No unfinished authorizations.");
  expect(screen.getByText(/Account choices could not be loaded/)).toBeTruthy();
  expect(
    screen.getByRole("radio", { name: "Second" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Second" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Connect selected account" }),
  );
  expect(
    mock.request.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([path]) => path.split("/").at(-1)),
  ).toEqual(["cancel"]);
});
it("retains a still-current held F1 read through unrelated F2 cancellation", async () => {
  let finish!: (value: unknown) => void,
    closed = false;
  concurrentReturn((path, init) => {
    if (path.endsWith("/connection-flows"))
      return {
        items: closed ? [] : [recoveryItem(account.id)],
        nextCursor: null,
      };
    if (path.endsWith(`/${account.id}/cancel`)) {
      closed = true;
      return { status: "denied" };
    }
    if (path.includes("/oauth/") && !init?.method)
      return new Promise((resolve) => {
        finish = resolve;
      });
  });
  window.history.replaceState(
    {},
    "",
    `/?keep=yes&publishingFlow=${returnFlow}#panel`,
  );
  render(<ConnectionsClient notify={vi.fn()} />);
  await screen.findByText("Loading account choices…");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  await screen.findByText("No unfinished authorizations.");
  await act(async () => finish(choices()));
  expect(await screen.findByRole("radio", { name: "First" })).toBeTruthy();
  expect(
    (screen.getByRole("radio", { name: "First" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(window.location.search + window.location.hash).toBe(
    `?keep=yes&publishingFlow=${returnFlow}#panel`,
  );
});
it.each([false, true])(
  "retires only a returned known-closed start before explicit new Connect (lost cancel %s)",
  async (lost) => {
    let held = false,
      closed = false,
      cancels = 0,
      starts = 0;
    concurrentReturn((path) => {
      if (path.endsWith("/connection-flows"))
        return {
          items: held && !closed ? [recoveryItem()] : [],
          nextCursor: null,
        };
      if (path.endsWith("/connections/youtube")) {
        held = true;
        if (++starts === 2)
          return {
            authorizationUrl:
              "https://accounts.google.com/o/oauth2/auth?state=controlled",
            flowId: returnFlow,
            revision: "1",
            expiresAt: "2099-01-01T00:00:00.000Z",
          };
        throw new Error("controlled lost start reply");
      }
      if (path.endsWith("/cancel")) {
        closed = true;
        if (lost && ++cancels === 1) throw new Error("lost cancel");
        return { status: "denied" };
      }
    });
    window.history.replaceState(
      {},
      "",
      "/settings/integrations?keep=yes#panel",
    );
    const notify = vi.fn();
    render(<ConnectionsClient notify={notify} />);
    const start = async () => {
      const row = (await screen.findByText("YouTube")).closest(".info-row");
      if (!row) throw new Error("Missing provider row");
      const button = within(row as HTMLElement).getByRole("button", {
        name: "Connect",
      });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      fireEvent.click(button);
    };
    await start();
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    if (lost)
      fireEvent.click(
        await screen.findByRole("button", { name: "Retry exact cancellation" }),
      );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "Connection authorization cancelled.",
      ),
    );
    await start();
    await screen.findByText(/authorization was already closed/i);
    const commands = () =>
      mock.request.mock.calls.filter(([path]) =>
        path.endsWith("/connections/youtube"),
      );
    expect(commands()).toHaveLength(2);
    expect(commands()[1][1].body).toBe(commands()[0][1].body);
    expect(
      window.location.pathname + window.location.search + window.location.hash,
    ).toBe("/settings/integrations?keep=yes#panel");
    await start();
    await waitFor(() => expect(commands()).toHaveLength(3));
    expect(JSON.parse(commands()[2][1].body).requestKey).not.toBe(
      JSON.parse(commands()[0][1].body).requestKey,
    );
  },
);

it("keeps another same-provider refresh key when a returned closed-flow replay retires one command", async () => {
  const other = {
    ...account,
    id: "10000000-0000-4000-8000-000000000009",
    revision: "8",
    displayName: "Other workspace channel",
  };
  const counts = new Map<string, number>();
  let closed = false;
  concurrentReturn((path, init) => {
    if (path.endsWith("/accounts"))
      return { items: [account, other], nextCursor: null };
    if (path.endsWith("/connection-flows"))
      return { items: closed ? [] : [recoveryItem()], nextCursor: null };
    if (path.endsWith("/cancel")) {
      closed = true;
      return { status: "denied" };
    }
    if (path.endsWith("/connections/youtube")) {
      const body = JSON.parse(String(init?.body));
      const attempt = (counts.get(body.connectionId) ?? 0) + 1;
      counts.set(body.connectionId, attempt);
      if (body.connectionId === account.id && attempt === 2)
        return {
          flowId: returnFlow,
          authorizationUrl:
            "https://accounts.google.com/o/oauth2/auth?state=controlled",
          expiresAt: "2099-01-01T00:00:00.000Z",
        };
      throw new Error("controlled lost refresh reply");
    }
  });
  window.history.replaceState({}, "", "/settings/integrations");
  render(<ConnectionsClient notify={vi.fn()} />);
  const refresh = async (name: string) => {
    const item = (await screen.findByText(new RegExp(name))).closest("p");
    if (!item) throw new Error("Missing account row");
    const button = within(item).getByRole("button", {
      name: "Refresh connection",
    });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  };
  await refresh("^Workspace channel");
  await refresh("^Other workspace channel");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  await screen.findByText("No unfinished authorizations.");
  await refresh("^Workspace channel");
  await screen.findByText(/authorization was already closed/i);
  await refresh("^Other workspace channel");
  await refresh("^Workspace channel");
  const keys = (id: string) =>
    mock.request.mock.calls
      .filter(
        ([path, init]) =>
          path.endsWith("/connections/youtube") &&
          JSON.parse(init.body).connectionId === id,
      )
      .map(([, init]) => JSON.parse(init.body).requestKey);
  expect(keys(account.id)).toHaveLength(3);
  expect(keys(account.id)[0]).toBe(keys(account.id)[1]);
  expect(keys(account.id)[2]).not.toBe(keys(account.id)[0]);
  expect(keys(other.id)).toHaveLength(2);
  expect(keys(other.id)[0]).toBe(keys(other.id)[1]);
});
it("closes only rejected F2 intent while preserving selected F1 and unrelated URL state", async () => {
  let rejected = false;
  concurrentReturn((path) => {
    if (path.endsWith("/connection-flows"))
      return {
        items: rejected ? [] : [recoveryItem(account.id)],
        nextCursor: null,
      };
    if (path.endsWith(`/${account.id}/cancel`)) {
      rejected = true;
      throw Object.assign(new Error("closed elsewhere"), { status: 409 });
    }
  });
  const url = `?keep=yes&publishingFlow=${returnFlow}#panel`;
  window.history.replaceState({}, "", `/settings/integrations${url}`);
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(await screen.findByRole("radio", { name: "Second" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  await screen.findByText(/authorization changed/i);
  fireEvent.click(
    screen.getByRole("button", { name: "Close unavailable account choices" }),
  );
  expect(window.location.search + window.location.hash).toBe(url);
  expect(
    (screen.getByRole("radio", { name: "Second" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Connect selected account" })
      .hasAttribute("disabled"),
  ).toBe(false);
  fireEvent.click(
    screen.getByRole("button", { name: "Connect selected account" }),
  );
  await waitFor(() =>
    expect(
      mock.request.mock.calls.some(([path]) =>
        path.endsWith(`/${returnFlow}/select`),
      ),
    ).toBe(true),
  );
  expect(
    JSON.parse(
      mock.request.mock.calls.find(([path]) =>
        path.endsWith(`/${returnFlow}/select`),
      )?.[1]?.body ?? "null",
    ),
  ).toEqual({ providerSubject: "Second", expectedFlowRevision: "3" });
});
it("does not let a pending F1 read clear an unrelated rejected F2 command", async () => {
  let finish!: (value: unknown) => void;
  concurrentReturn((path, init) => {
    if (path.endsWith("/connection-flows"))
      return { items: [recoveryItem(account.id)], nextCursor: null };
    if (path.endsWith(`/${account.id}/cancel`))
      throw Object.assign(new Error("closed elsewhere"), { status: 409 });
    if (path.includes("/oauth/") && !init?.method)
      return new Promise((resolve) => {
        finish = resolve;
      });
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  await screen.findByText("Loading account choices…");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  await screen.findByText(/authorization changed/i);
  await act(async () => finish(choices()));
  expect(
    screen.getByText(/Original request: Cancel authorization/),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Connect selected account" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Close unavailable account choices" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it.each(["initial", "explicit reload"])(
  "replays only exact F2 cancellation while F1 %s read remains held",
  async (mode) => {
    let finishChoices!: (value: unknown) => void,
      finishCancel!: (value: unknown) => void,
      writes = 0,
      reads = 0;
    concurrentReturn((path, init) => {
      if (path.endsWith("/connection-flows"))
        return {
          items: writes ? [] : [recoveryItem(account.id)],
          nextCursor: null,
        };
      if (path.endsWith(`/${account.id}/cancel`)) {
        if (++writes === 1) throw new Error("lost F2 cancellation reply");
        return new Promise((resolve) => {
          finishCancel = resolve;
        });
      }
      if (path.includes("/oauth/") && !init?.method) {
        if (++reads === 1 && mode === "explicit reload") return choices();
        return new Promise((resolve) => {
          finishChoices = resolve;
        });
      }
    });
    const url = `?keep=yes&publishingFlow=${returnFlow}#panel`;
    window.history.replaceState({}, "", `/settings/integrations${url}`);
    render(<ConnectionsClient notify={vi.fn()} />);
    if (mode === "explicit reload") {
      await screen.findByRole("radio", { name: "First" });
      fireEvent.click(
        screen.getByRole("button", { name: "Reload account choices" }),
      );
    }
    await screen.findByText("Loading account choices…");
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    const retry = await screen.findByRole("button", {
      name: "Retry exact cancellation",
    });
    await screen.findByText("No unfinished authorizations.");
    expect(retry.hasAttribute("disabled")).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(writes).toBe(2));
    expect(screen.getByText("Loading account choices…")).toBeTruthy();
    for (const button of screen.getAllByRole("button", { name: "Connect" })) {
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
    }
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(2);
    await act(async () => finishCancel({ status: "denied" }));
    await waitFor(() =>
      expect(screen.queryByText(/Original request:/)).toBeNull(),
    );
    expect(screen.getByText("Loading account choices…")).toBeTruthy();
    expect(window.location.search + window.location.hash).toBe(url);
    await act(async () => finishChoices(choices()));
    expect(await screen.findByRole("radio", { name: "First" })).toBeTruthy();
    expect(reads).toBe(mode === "initial" ? 1 : 2);
    const commands = mock.request.mock.calls.filter(([path]) =>
      path.endsWith(`/${account.id}/cancel`),
    );
    expect(commands[1][1].body).toBe(commands[0][1].body);
    expect(JSON.parse(commands[0][1].body)).toEqual({
      expectedFlowRevision: "3",
    });
  },
);

function disconnectReceipt(replayed = false, accountId = account.id) {
  return {
    accountId,
    localAccessRevoked: true,
    providerRevocation: "not_available",
    replayed,
  };
}

it("reads the restored same-ID account after historical exact disconnect replay and requires a new deliberate disconnect", async () => {
  const notify = vi.fn();
  let currentAccount = { ...account };
  let storedKey = "";
  let originalBody = "";
  let revocations = 0;
  mock.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      const body = JSON.parse(String(init.body));
      if (!storedKey) {
        storedKey = body.requestKey;
        originalBody = String(init.body);
        revocations++;
        currentAccount = { ...account, revision: "8", status: "disabled" };
        throw Error("Original disconnect reply lost");
      }
      if (body.requestKey === storedKey) {
        expect(init.body).toBe(originalBody);
        return disconnectReceipt(true);
      }
      expect(body.expectedAccountRevision).toBe("9");
      revocations++;
      currentAccount = { ...account, revision: "10", status: "disabled" };
      return disconnectReceipt();
    }
    if (path.endsWith("/accounts"))
      return { items: [currentAccount], nextCursor: null };
    if (path.endsWith("/connection-capacity")) return verified;
    return { items: [], nextCursor: null };
  });
  render(<ConnectionsClient notify={notify} />);
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  // Another authorized restore keeps the UUID and advances its credential generation.
  currentAccount = { ...account, revision: "9", status: "connected" };
  fireEvent.click(
    screen.queryByRole("button", { name: "Retry original disconnect" }) ??
      screen.getByRole("button", { name: "Disconnect" }),
  );
  await waitFor(() =>
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    ).toHaveLength(2),
  );
  await screen.findByText(/Current account is connected at revision 9/);
  expect(notify).not.toHaveBeenCalledWith("Social account disconnected.");
  expect(revocations).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await screen.findByText(/Current account is disconnected at revision 10/);
  expect(revocations).toBe(2);
});

it.each(["outage", "later page", "missing"] as const)(
  "keeps current disconnect status unverified through %s until authoritative readback",
  async (mode) => {
    let deleted = false;
    let reads = 0;
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted = true;
          return disconnectReceipt(true);
        }
        if (path.includes("/accounts")) {
          if (!deleted) return { items: [account], nextCursor: null };
          reads++;
          if (mode === "outage" && reads === 1)
            throw Error("Readback unavailable");
          if (mode === "later page" && !path.includes("cursor="))
            return { items: [], nextCursor: "next-current-page" };
          return {
            items:
              mode === "missing"
                ? []
                : [{ ...account, revision: "8", status: "disabled" }],
            nextCursor: null,
          };
        }
        if (path.endsWith("/connection-capacity")) return verified;
        return { items: [], nextCursor: null };
      },
    );
    const notify = vi.fn();
    render(<ConnectionsClient notify={notify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(reads).toBe(1));
    expect(notify).not.toHaveBeenCalledWith("Social account disconnected.");
    expect(screen.queryByText(/Current account is disconnected/)).toBeNull();
    if (mode === "missing")
      await screen.findByText(/absent from the complete current list/);
    else {
      fireEvent.click(
        await screen.findByRole("button", {
          name:
            mode === "outage"
              ? "Refresh current accounts"
              : "Load more accounts",
        }),
      );
      await screen.findByText(/Current account is disconnected at revision 8/);
    }
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    ).toHaveLength(1);
  },
);

it.each([
  { ...disconnectReceipt(), accountId: "10000000-0000-4000-8000-000000000099" },
  { ...disconnectReceipt(), localAccessRevoked: false },
  { ...disconnectReceipt(), replayed: "yes" },
  { localAccessRevoked: true },
])(
  "retains exact recovery for an unverified disconnect receipt %j",
  async (receipt) => {
    let attempts = 0;
    let accountReads = 0;
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "DELETE")
          return ++attempts === 1 ? receipt : disconnectReceipt(true);
        if (path.endsWith("/accounts")) {
          accountReads++;
          return {
            items: [
              {
                ...account,
                ...(attempts > 1 ? { revision: "8", status: "disabled" } : {}),
              },
            ],
            nextCursor: null,
          };
        }
        if (path.endsWith("/connection-capacity")) return verified;
        return { items: [], nextCursor: null };
      },
    );
    const notify = vi.fn();
    render(<ConnectionsClient notify={notify} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry original disconnect" }),
    );
    await screen.findByText(/Current account is disconnected at revision 8/);
    const calls = mock.request.mock.calls.filter(
      ([, init]) => init?.method === "DELETE",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0][1].body).toBe(calls[1][1].body);
    expect(accountReads).toBe(2);
    expect(notify).not.toHaveBeenCalledWith("Social account disconnected.");
  },
);

it.each(["old revision", "current abort", "partial empty"] as const)(
  "does not certify current status from %s readback",
  async (mode) => {
    let deleted = false;
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted = true;
          return disconnectReceipt();
        }
        if (path.endsWith("/accounts")) {
          if (!deleted) return { items: [account], nextCursor: null };
          if (mode === "current abort")
            throw new DOMException("Transport interrupted", "AbortError");
          return {
            items: mode === "partial empty" ? [] : [account],
            nextCursor: mode === "partial empty" ? "remaining" : null,
          };
        }
        if (path.endsWith("/connection-capacity")) return verified;
        return { items: [], nextCursor: null };
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/accounts")),
      ).toHaveLength(2),
    );
    if (mode === "current abort") await screen.findByRole("alert");
    if (mode === "partial empty") {
      await screen.findByText(/not in the loaded results/);
      expect(
        screen.queryByText(
          "No social accounts connected to this workspace yet.",
        ),
      ).toBeNull();
    } else {
      await screen.findByText("Current account status is unverified.");
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Refresh current accounts" }),
        ).toHaveProperty("disabled", false),
      );
      expect(
        screen.queryByText(/Current account is connected at revision 7/),
      ).toBeNull();
    }
  },
);

function disconnectDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe.each(["write", "read"] as const)(
  "disconnect %s scope fencing",
  (phase) => {
    it.each([
      "actor",
      "workspace",
      "generation",
      "role",
      "signout",
      "unmount",
    ] as const)("discards a late result after %s changes", async (change) => {
      const held = disconnectDeferred<unknown>();
      let deleted = false;
      let readStarted = false;
      mock.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (init?.method === "DELETE") {
            deleted = true;
            return phase === "write" ? held.promise : disconnectReceipt(true);
          }
          if (path.endsWith("/accounts")) {
            if (deleted) {
              readStarted = true;
              return held.promise;
            }
            return { items: [account], nextCursor: null };
          }
          if (path.endsWith("/connection-capacity")) return verified;
          return { items: [], nextCursor: null };
        },
      );
      const notify = vi.fn();
      const view = render(<ConnectionsClient notify={notify} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Disconnect" }),
      );
      if (phase === "read") await waitFor(() => expect(readStarted).toBe(true));
      const notices = notify.mock.calls.length;
      mock.request.mockImplementation(async (path: string) =>
        path.endsWith("/connection-capacity")
          ? verified
          : { items: [], nextCursor: null },
      );
      if (change === "unmount") view.unmount();
      else {
        if (change === "actor") mock.workspace.actor.id = "actor-b";
        if (change === "workspace")
          mock.workspace.selectedWorkspace.id = "workspace-b";
        if (change === "generation") mock.workspace.generation++;
        if (change === "role") mock.workspace.selectedWorkspace.role = "member";
        if (change === "signout") mock.workspace.status = "signed_out";
        view.rerender(<ConnectionsClient notify={notify} />);
      }
      await act(async () =>
        held.resolve(
          phase === "write"
            ? disconnectReceipt(true)
            : {
                items: [
                  {
                    ...account,
                    displayName: "Obsolete private channel",
                    revision: "9",
                  },
                ],
                nextCursor: null,
              },
        ),
      );
      expect(
        screen.queryByRole("region", { name: "Disconnect recovery" }),
      ).toBeNull();
      expect(screen.queryByText(/Obsolete private channel/)).toBeNull();
      expect(notify).toHaveBeenCalledTimes(notices);
      expect(
        mock.request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
      ).toHaveLength(1);
    });
  },
);

it("rejects a held pre-outcome account read as disconnect proof and retries only the original command", async () => {
  const command = disconnectDeferred<unknown>();
  const oldRead = disconnectDeferred<unknown>();
  let accountReads = 0;
  let deletes = 0;
  mock.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "DELETE")
      return ++deletes === 1 ? command.promise : disconnectReceipt(true);
    if (path.endsWith("/accounts")) {
      if (++accountReads === 2) return oldRead.promise;
      return {
        items: [{ ...account, revision: accountReads > 2 ? "9" : "7" }],
        nextCursor: null,
      };
    }
    if (path.endsWith("/connection-capacity")) return verified;
    return { items: [], nextCursor: null };
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh current accounts" }),
  );
  await waitFor(() => expect(accountReads).toBe(2));
  await act(async () =>
    command.reject(Error("Response lost after the read started")),
  );
  await act(async () =>
    oldRead.resolve({
      items: [{ ...account, revision: "9" }],
      nextCursor: null,
    }),
  );
  expect(
    screen.getByText("Current account status is unverified."),
  ).toBeTruthy();
  expect(
    screen.queryByText(/Current account is connected at revision 9/),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Disconnect" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Retry original disconnect" }),
  );
  await screen.findByText(/Current account is connected at revision 9/);
  const calls = mock.request.mock.calls.filter(
    ([, init]) => init?.method === "DELETE",
  );
  expect(calls).toHaveLength(2);
  expect(calls[1][1].body).toBe(calls[0][1].body);
});

it("supersedes held continuation on acknowledged disconnect and cannot restore an older account revision", async () => {
  const oldPage = disconnectDeferred<unknown>();
  let signal: AbortSignal | undefined;
  let deleted = false;
  mock.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      deleted = true;
      return disconnectReceipt(true);
    }
    if (path.includes("cursor=")) {
      signal = init?.signal as AbortSignal;
      return oldPage.promise;
    }
    if (path.endsWith("/accounts"))
      return {
        items: [{ ...account, revision: deleted ? "9" : "7" }],
        nextCursor: deleted ? null : "old-page",
      };
    if (path.endsWith("/connection-capacity")) return verified;
    return { items: [], nextCursor: null };
  });
  render(<ConnectionsClient notify={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more accounts" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await screen.findByText(/Current account is connected at revision 9/);
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    oldPage.resolve({
      items: [{ ...account, displayName: "Obsolete channel", revision: "7" }],
      nextCursor: "obsolete-next",
    }),
  );
  expect(
    screen.getByText(/Current account is connected at revision 9/),
  ).toBeTruthy();
  expect(screen.queryByText(/Obsolete channel/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Load more accounts" }),
  ).toBeNull();
  expect(
    mock.request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
  ).toHaveLength(1);
});

describe("disconnect observed revision floor", () => {
  const row = (revision: string, status: string = "connected", extra = {}) => ({
    ...account,
    revision,
    status,
    ...extra,
  });
  const page = (items: unknown[], nextCursor: string | null = null) => ({
    items,
    nextCursor,
  });
  const drop = () =>
    mock.request.mock.calls.filter(([, init]) => init?.method === "DELETE");
  const click = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };
  const summary = () =>
    screen.getByRole("region", { name: "Disconnect recovery" }).textContent;
  const enabled = (name: string) => {
    const button = screen.queryByRole("button", { name }) as HTMLButtonElement;
    return !!button && !button.disabled;
  };
  function setup(
    sequence: unknown[],
    replies: unknown[] = [disconnectReceipt(true)],
  ) {
    let step = 0,
      index = 0;
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        const data =
          init?.method === "DELETE"
            ? replies[index++]
            : path.includes("/accounts")
              ? sequence[step++]
              : path.endsWith("connection-capacity")
                ? verified
                : page([]);
        if (data instanceof Error) throw data;
        return data;
      },
    );
    const notify = vi.fn();
    const view = render(<ConnectionsClient notify={notify} />);
    return { notify, view, step: () => step };
  }
  async function initial(sequence: unknown[], replies?: unknown[]) {
    const h = setup([page([account]), ...sequence], replies);
    await screen.findByRole("button", { name: "Disconnect" });
    await click("Disconnect");
    return h;
  }
  const recovered = (s: string) =>
    screen.queryByText(new RegExp(`Current account .*revision ${s}\\.`));
  it.each([
    ["reset lower disabled", "connected", "10", "disabled", "8"],
    ["reset lower connected", "disabled", "10", "connected", "9"],
    [
      "reset contradictory reconnect",
      "connected",
      "9",
      "reconnect_required",
      "9",
    ],
    ["reset contradictory disabled", "connected", "9", "disabled", "9"],
    ["reset contradictory enabled", "disabled", "10", "connected", "10"],
    ["same status exact", "connected", "9", "connected", "9"],
    ["genuine newer restore", "disabled", "10", "connected", "11"],
    ["genuine newer disabled", "connected", "9", "disabled", "10"],
  ])("%s", async (label, firstStatus, firstRev, laterStatus, laterRev) => {
    const h = await initial([
      page([row(firstRev, firstStatus)]),
      page([row(laterRev, laterStatus)]),
    ]);
    expect(recovered(firstRev)).toBeTruthy();
    await click("Refresh current accounts");

    expect(h.step()).toBe(3);
    expect(drop()).toHaveLength(1);
    if (label.startsWith("reset")) {
      expect(enabled("Disconnect")).toBe(false);
      expect(
        screen.getByText(/Workspace channel · Current status unverified/),
      ).toBeTruthy();
      expect(
        enabled(
          laterStatus === "disabled" ? "Reconnect" : "Refresh connection",
        ),
      ).toBe(false);
      expect(summary()).not.toContain(
        laterStatus === "connected"
          ? `Current account is connected at revision ${laterRev}`
          : laterStatus === "disabled"
            ? `Current account is disconnected at revision ${laterRev}`
            : `Current account requires reconnection at revision ${laterRev}`,
      );
    } else {
      expect(recovered(laterRev)).toBeTruthy();
      expect(enabled("Disconnect")).toBe(laterStatus === "connected");
    }
  });
  it.each(["connected", "reconnect_required", "disabled"])(
    "receipt for revision 7 proves immediate revision 8 must be disabled, got %s",
    async (status) => {
      await initial([page([row("8", status)])]);

      expect(enabled("Disconnect")).toBe(false);
      expect(!!recovered("8")).toBe(status === "disabled");
    },
  );
  it.each(["partial", "outage", "missing", "invalid", "wrong provider"])(
    "remembers rev10 after %s then older read",
    async (mode) => {
      const middle =
        mode === "partial"
          ? page([], "page2")
          : mode === "outage"
            ? Error("read failed")
            : mode === "missing"
              ? page([])
              : mode === "invalid"
                ? page([row("0")])
                : page([row("12", "connected", { provider: "tiktok" })]);
      await initial([page([row("10", "disabled")]), middle, page([row("9")])]);
      expect(recovered("10")).toBeTruthy();
      await click("Refresh current accounts");
      expect(recovered("10")).toBeNull();
      await click(
        mode === "partial" ? "Load more accounts" : "Refresh current accounts",
      );

      expect(enabled("Disconnect")).toBe(false);
      expect(recovered("9")).toBeNull();
    },
  );
  it.each([
    "lower",
    "twice lower",
    "same opposite",
    "higher",
    "same identical",
  ])("malformed overlapping continuation %s", async (mode) => {
    const second =
      mode === "higher"
        ? row("11")
        : mode === "same identical"
          ? row("10", "disabled")
          : mode === "same opposite"
            ? row("10")
            : row("9");
    await initial([
      page([row("10", "disabled")], "second"),
      page([second], mode === "twice lower" ? "third" : null),
      page([row("9")]),
    ]);
    await click("Load more accounts");
    if (mode === "twice lower") await click("Load more accounts");

    if (mode === "higher") expect(recovered("11")).toBeTruthy();
    else if (mode === "same identical") expect(recovered("10")).toBeTruthy();
    else {
      expect(enabled("Disconnect")).toBe(false);
      expect(summary()).not.toContain(
        "Current account is connected at revision",
      );
    }
  });
  it.each(["same revision", "lower", "higher"])(
    "reads newer account before historical retry then %s",
    async (mode) => {
      const later =
        mode === "same revision"
          ? row("10")
          : mode === "lower"
            ? row("9")
            : row("11");
      await initial(
        [page([row("10", "disabled")]), page([later])],
        [Error("lost"), disconnectReceipt(true)],
      );
      await click("Refresh current accounts");
      expect(recovered("10")).toBeTruthy();
      expect(enabled("Retry original disconnect")).toBe(true);
      await click("Retry original disconnect");

      expect(drop()).toHaveLength(2);
      expect(drop()[1]).toEqual(drop()[0]);
      expect(enabled("Disconnect")).toBe(mode === "higher");
    },
  );
  it.each([408, 409, 422, 503])("typed %i recovery", async (status) => {
    const error = Object.assign(Error("write failed"), { status });
    await initial([page([row("9")])], [error, disconnectReceipt(true)]);
    const retry = status === 408 || status >= 500;
    expect(enabled("Retry original disconnect")).toBe(retry);
    expect(enabled("Disconnect")).toBe(false);
    await click("Refresh current accounts");
    expect(enabled("Disconnect")).toBe(!retry);
    expect(drop()).toHaveLength(1);
  });
  it("connected lower revision cannot be used as a new disconnect after observed disconnected rev10", async () => {
    await initial(
      [
        page([row("10", "disabled")]),
        page([row("9")]),
        page([row("10", "disabled")]),
      ],
      [disconnectReceipt(true), Object.assign(Error("old"), { status: 409 })],
    );
    await click("Refresh current accounts");
    if (enabled("Disconnect")) await click("Disconnect");
    expect(drop()).toHaveLength(1);
  });
  it("same revision conflicting statuses within a page do not certify", async () => {
    await initial([page([row("10", "connected"), row("10", "disabled")])]);

    expect(enabled("Disconnect")).toBe(false);
    expect(recovered("10")).toBeNull();
  });

  const connectedActions = () =>
    mock.request.mock.calls
      .filter(
        ([path, init]) =>
          init?.method === "POST" && path.includes("/connections/"),
      )
      .map(([, init]) => {
        const r = JSON.parse(init.body);
        return [r.mode, r.expectedAccountRevision];
      });
  it.each([
    ["initial stale row", null, "7", "connected", "Refresh connection"],
    [
      "contradictory immediate row",
      null,
      "8",
      "connected",
      "Refresh connection",
    ],
    ["lower disabled", "connected", "8", "disabled", "Reconnect"],
    ["lower connected", "disabled", "9", "connected", "Refresh connection"],
    ["conflicting same revision", "connected", "10", "disabled", "Reconnect"],
    ["legitimate restored row", null, "9", "connected", "Refresh connection"],
    ["legitimate disabled row", null, "8", "disabled", "Reconnect"],
  ])(
    "row operation remains consistent after %s",
    async (label, earlierStatus, revision, status, button) => {
      const sequence = [
        ...(earlierStatus ? [page([row("10", earlierStatus)])] : []),
        page([row(revision, status)]),
      ];
      await initial(sequence);
      if (earlierStatus) await click("Refresh current accounts");
      if (enabled(button)) await click(button);
      expect(connectedActions().length).toBe(
        label.startsWith("legitimate") ? 1 : 0,
      );
    },
  );
  it.each([
    { id: "account-1" },
    { revision: "0" },
    { revision: "9000000000000001" },
  ])(
    "does not enable actions on an invalid first account row %j",
    async (fields) => {
      setup([page([{ ...account, ...fields }])]);
      await screen.findByRole("button", { name: "Disconnect" });
      expect(enabled("Disconnect")).toBe(false);
      expect(enabled("Refresh connection")).toBe(false);
      expect(
        screen.getByText(/Workspace channel · Current status unverified/),
      ).toBeTruthy();
      expect(drop()).toHaveLength(0);
    },
  );
  it.each([409, 503])(
    "checks a contradictory initial revision after a %i disconnect response",
    async (status) => {
      await initial(
        [
          page([row("7", "disabled")]),
          page([row("7", "connected")]),
          page([row("8", "disabled")]),
        ],
        [Object.assign(Error("Disconnect response"), { status })],
      );
      await click("Refresh current accounts");
      expect(recovered("7")).toBeNull();
      expect(enabled("Reconnect")).toBe(false);
      expect(
        screen.getByText(/Workspace channel · Current status unverified/),
      ).toBeTruthy();
      await click("Refresh current accounts");
      expect(recovered("7")).toBeTruthy();
      await click("Refresh current accounts");
      expect(recovered("8")).toBeTruthy();
      expect(enabled("Reconnect")).toBe(true);
      expect(drop()).toHaveLength(1);
    },
  );
  it.each(["pending", "uncertain", "refused"])(
    "blocks current-row refresh during %s until authoritative readback",
    async (phase) => {
      const held = disconnectDeferred<unknown>();
      const reply =
        phase === "pending"
          ? held.promise
          : phase === "uncertain"
            ? Error("Reply lost")
            : Object.assign(Error("Refused"), { status: 409 });
      await initial([page([row("8", "disabled")])], [reply]);
      expect(enabled("Refresh connection")).toBe(false);
      expect(enabled("Disconnect")).toBe(false);
      expect(
        screen.getByText(/Workspace channel · Current status unverified/),
      ).toBeTruthy();
      if (phase === "pending")
        await act(async () => held.resolve(disconnectReceipt()));
      else await click("Refresh current accounts");
      expect(enabled("Reconnect")).toBe(true);
      expect(recovered("8")).toBeTruthy();
      expect(drop()).toHaveLength(1);
    },
  );
});

describe("saved-only platform request recovery", () => {
  const path = "/api/publishing/workspaces/:workspaceId/requests";
  const setupRequest = (
    post: (body: Record<string, unknown>) => Promise<unknown>,
  ) => {
    const notify = vi.fn();
    mock.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === path && init?.method === "POST")
        return post(JSON.parse(String(init.body)));
      return { items: [], nextCursor: null };
    });
    const view = render(<ConnectionsClient notify={notify} />);
    return { ...view, notify };
  };
  const fillRequest = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Platform" }), {
      target: { value: "youtube" },
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: "What do you need?" }),
      { target: { value: "  Save my request  " } },
    );
  };
  it("retains the exact command after lost response and hide/reopen until deliberate retry", async () => {
    const bodies: Record<string, unknown>[] = [];
    let attempt = 0;
    const h = setupRequest(async (body) => {
      bodies.push(body);
      if (!attempt++) throw new TypeError("Lost response");
      return {
        id: "10000000-0000-4000-8000-000000000099",
        commandKey: body.commandKey,
        saved: true,
        sent: false,
      };
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText(/outcome is unknown/);
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    expect(bodies).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact platform request" }),
    );
    await screen.findByText("Platform request saved. Nothing was sent.");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    const writes = mock.request.mock.calls.filter(
      ([url, init]) => url === path && init?.method === "POST",
    );
    expect(writes[1][1].body).toBe(writes[0][1].body);
    expect(bodies[0]).toEqual({
      commandKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      platform: "youtube",
      details: "Save my request",
    });
    expect(h.notify).toHaveBeenCalledWith(
      "Platform request saved. Nothing was sent.",
    );
  });
  it("rejects an unverified successful transport response", async () => {
    const h = setupRequest(async () => ({}));
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText(/outcome is unknown/);
    expect(h.notify).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Retry exact platform request" }),
    ).toBeTruthy();
  });
  const receipt = (commandKey: unknown) => ({
    id: "10000000-0000-4000-8000-000000000099",
    commandKey,
    saved: true,
    sent: false,
  });
  it("locks duplicate clicks and survives a concurrent recent-history refresh", async () => {
    let finish: ((value: unknown) => void) | undefined;
    const bodies: Record<string, unknown>[] = [];
    setupRequest((body) => {
      bodies.push(body);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await fillRequest();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save request" }));
      fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    });
    expect(bodies).toHaveLength(1);
    await screen.findByText("No recent platform requests.");
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh recent platform requests" }),
    );
    await screen.findByText("No recent platform requests.");
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("disabled", true);
    await act(async () => finish?.(receipt(bodies[0].commandKey)));
    await screen.findByText("Platform request saved. Nothing was sent.");
  });
  it("allows corrections only after a definite validation refusal", async () => {
    const bodies: Record<string, unknown>[] = [];
    setupRequest(async (body) => {
      bodies.push(body);
      throw new ApiError("VALIDATION_ERROR", "Invalid details", 400);
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText(/request was refused/);
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("disabled", false);
    fireEvent.change(
      screen.getByRole("textbox", { name: "What do you need?" }),
      { target: { value: "Corrected details" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].commandKey).not.toBe(bodies[0].commandKey);
    expect(bodies[1].details).toBe("Corrected details");
  });
  it.each(["AbortError", "503"])(
    "keeps exact retry on current %s failure",
    async (mode) => {
      const bodies: Record<string, unknown>[] = [];
      setupRequest(async (body) => {
        bodies.push(body);
        if (mode === "AbortError")
          throw new DOMException("Transport stopped", "AbortError");
        throw new ApiError("INTERNAL_ERROR", "Unknown", 503);
      });
      await fillRequest();
      fireEvent.click(screen.getByRole("button", { name: "Save request" }));
      await screen.findByText(/outcome is unknown/);
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact platform request" }),
      );
      await waitFor(() => expect(bodies).toHaveLength(2));
      expect(bodies[1]).toEqual(bodies[0]);
    },
  );
  it.each(["key", "id", "sent", "saved"])(
    "refuses an unusable %s receipt",
    async (field) => {
      const h = setupRequest(async (body) => ({
        ...receipt(body.commandKey),
        [field === "key" ? "commandKey" : field]:
          field === "key"
            ? "10000000-0000-4000-8000-000000000088"
            : field === "id"
              ? "bad"
              : field === "sent",
      }));
      await fillRequest();
      fireEvent.click(screen.getByRole("button", { name: "Save request" }));
      await screen.findByText(/outcome is unknown/);
      expect(h.notify).not.toHaveBeenCalled();
    },
  );
  it("stops retrying with a duplicate warning and creates no hidden command", async () => {
    const bodies: Record<string, unknown>[] = [];
    setupRequest(async (body) => {
      bodies.push(body);
      throw new TypeError("lost");
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText(/outcome is unknown/);
    fireEvent.click(
      screen.getByRole("button", { name: "Stop retrying this request" }),
    );
    expect(bodies).toHaveLength(1);
    expect(screen.getByText(/previous save remains unconfirmed/)).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].commandKey).not.toBe(bodies[0].commandKey);
  });
  it("reads recent own requests lazily without revealing other fields or dispatching", async () => {
    const h = setupRequest(async (body) => receipt(body.commandKey));
    const original = mock.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    mock.request.mockImplementation(async (url: string, init?: RequestInit) =>
      url === path && !init?.method
        ? {
            items: [
              {
                id: "10000000-0000-4000-8000-000000000099",
                platform: "other",
                createdAt: "2026-12-16T10:00:00.123Z",
                sent: false,
                details: "private omitted content",
                otherName: "private platform name",
              },
            ],
          }
        : original(url, init),
    );
    expect(
      mock.request.mock.calls.filter(([url]) => url === path),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    await screen.findByText("Other platform", { exact: false });
    expect(
      screen.queryByText(/private omitted content|private platform name/),
    ).toBeNull();
    expect(h.notify).not.toHaveBeenCalled();
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });
  it("reports read failures and allows a read-only retry", async () => {
    setupRequest(async (body) => receipt(body.commandKey));
    const original = mock.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let fail = true;
    mock.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === path && !init?.method) {
        if (fail) throw new Error("offline");
        return { items: [] };
      }
      return original(url, init);
    });
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    await screen.findByText(/Recent requests could not be loaded/);
    expect(screen.queryByText("No recent platform requests.")).toBeNull();
    fail = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh recent platform requests" }),
    );
    await screen.findByText("No recent platform requests.");
    expect(
      mock.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });
  it("does not let a late older history failure replace the reopened read", async () => {
    setupRequest(async (body) => receipt(body.commandKey));
    const original = mock.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let reject: ((reason: unknown) => void) | undefined;
    let reads = 0;
    mock.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === path && !init?.method) {
        if (!reads++)
          return new Promise((_resolve, no) => {
            reject = no;
          });
        return { items: [] };
      }
      return original(url, init);
    });
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    await screen.findByText("No recent platform requests.");
    await act(async () => reject?.(new Error("older failed")));
    expect(
      screen.queryByText(/Recent requests could not be loaded/),
    ).toBeNull();
  });
  it.each(["workspace", "actor", "generation", "role", "signed out"])(
    "discards late receipts across %s changes",
    async (change) => {
      let finish: ((value: unknown) => void) | undefined;
      let key: unknown;
      const h = setupRequest((body) => {
        key = body.commandKey;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      await fillRequest();
      fireEvent.click(screen.getByRole("button", { name: "Save request" }));
      if (change === "workspace")
        mock.workspace.selectedWorkspace.id = "workspace-b";
      if (change === "actor") mock.workspace.actor.id = "actor-b";
      if (change === "generation") mock.workspace.generation++;
      if (change === "role") mock.workspace.selectedWorkspace.role = "member";
      if (change === "signed out") mock.workspace.status = "signed_out";
      h.rerender(<ConnectionsClient notify={h.notify} />);
      await act(async () => finish?.(receipt(key)));
      expect(h.notify).not.toHaveBeenCalled();
      expect(
        screen.queryByText("Platform request saved. Nothing was sent."),
      ).toBeNull();
    },
  );
  it("requires a separate trimmed single-line other platform name", async () => {
    const bodies: Record<string, unknown>[] = [];
    setupRequest(async (body) => {
      bodies.push(body);
      return receipt(body.commandKey);
    });
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "What do you need?" }),
      { target: { value: "  Need support\nMore details\tplease  " } },
    );
    expect(screen.getByRole("button", { name: "Save request" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Platform name" }), {
      target: { value: "  Separate service  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText("Platform request saved. Nothing was sent.");
    expect(bodies[0]).toMatchObject({
      platform: "other",
      otherName: "Separate service",
      details: "Need support\nMore details\tplease",
    });
  });
  it.each(["\u0000", "\u0001", "\u007f", "\u0085", "\ud800"])(
    "blocks invalid details text %j",
    async (character) => {
      const bodies: Record<string, unknown>[] = [];
      setupRequest(async (body) => {
        bodies.push(body);
        return receipt(body.commandKey);
      });
      await fillRequest();
      fireEvent.change(
        screen.getByRole("textbox", { name: "What do you need?" }),
        { target: { value: `text${character}end` } },
      );
      expect(
        screen.getByRole("button", { name: "Save request" }),
      ).toHaveProperty("disabled", true);
      expect(bodies).toHaveLength(0);
    },
  );
  it("reads authoritative recent history after remount without recovering or repeating an in-memory command", async () => {
    const bodies: Record<string, unknown>[] = [];
    const h = setupRequest(async (body) => {
      bodies.push(body);
      throw new Error("lost");
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText(/outcome is unknown/);
    h.unmount();
    mock.request.mockImplementation(async (url: string) =>
      url === path
        ? {
            items: [
              {
                id: "10000000-0000-4000-8000-000000000099",
                platform: "youtube",
                createdAt: "2026-12-16T10:00:00.000Z",
                sent: false,
              },
            ],
          }
        : { items: [], nextCursor: null },
    );
    render(<ConnectionsClient notify={h.notify} />);
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    await screen.findByText(/saved, nothing sent/);
    expect(
      screen.queryByRole("button", { name: "Retry exact platform request" }),
    ).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("value", "");
    expect(bodies).toHaveLength(1);
    expect(h.notify).not.toHaveBeenCalled();
  });
  it("restarts reads in StrictMode without duplicating a deliberate save", async () => {
    const bodies: Record<string, unknown>[] = [];
    mock.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === path && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        bodies.push(body);
        return receipt(body.commandKey);
      }
      return { items: [], nextCursor: null };
    });
    render(
      <StrictMode>
        <ConnectionsClient notify={vi.fn()} />
      </StrictMode>,
    );
    await fillRequest();
    await screen.findByText("No recent platform requests.");
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    await screen.findByText("Platform request saved. Nothing was sent.");
    expect(bodies).toHaveLength(1);
  });
  it("ignores a late receipt when current authority changes before a render", async () => {
    let finish: ((value: unknown) => void) | undefined;
    let key: unknown;
    const h = setupRequest((body) => {
      key = body.commandKey;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    mock.workspace.generation++;
    await act(async () => finish?.(receipt(key)));
    expect(h.notify).not.toHaveBeenCalled();
    expect(
      screen.queryByText("Platform request saved. Nothing was sent."),
    ).toBeNull();
  });
  it.each(["date", "count", "sent", "duplicate"])(
    "rejects malformed recent history %s",
    async (mode) => {
      setupRequest(async (body) => receipt(body.commandKey));
      const item = {
        id: "10000000-0000-4000-8000-000000000099",
        platform: "youtube",
        createdAt: "2026-12-16T10:00:00.000Z",
        sent: false,
      };
      const original = mock.request.getMockImplementation();
      if (!original) throw Error("Missing transport");
      mock.request.mockImplementation(
        async (url: string, init?: RequestInit) =>
          url === path && !init?.method
            ? {
                items:
                  mode === "count"
                    ? Array.from({ length: 6 }, (_, i) => ({
                        ...item,
                        id: `10000000-0000-4000-8000-00000000000${i}`,
                      }))
                    : mode === "duplicate"
                      ? [item, item]
                      : [
                          {
                            ...item,
                            ...(mode === "date"
                              ? { createdAt: "yesterday" }
                              : { sent: true }),
                          },
                        ],
              }
            : original(url, init),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Request a platform" }),
      );
      await screen.findByText(/Recent requests could not be loaded/);
      expect(screen.queryByText("No recent platform requests.")).toBeNull();
      expect(screen.queryByText(/saved, nothing sent/)).toBeNull();
    },
  );
  it.each(["\t", "\u2028", "\udfff"])(
    "rejects invalid other platform name %j",
    async (character) => {
      setupRequest(async (body) => receipt(body.commandKey));
      fireEvent.click(
        screen.getByRole("button", { name: "Request a platform" }),
      );
      fireEvent.change(screen.getByRole("textbox", { name: "Platform name" }), {
        target: { value: `A${character}B` },
      });
      fireEvent.change(
        screen.getByRole("textbox", { name: "What do you need?" }),
        { target: { value: "Useful details" } },
      );
      expect(
        screen.getByRole("button", { name: "Save request" }),
      ).toHaveProperty("disabled", true);
    },
  );
  it("preserves an in-flight command through hide and reopen without redispatch", async () => {
    let finish: ((value: unknown) => void) | undefined;
    const bodies: Record<string, unknown>[] = [];
    const h = setupRequest((body) => {
      bodies.push(body);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await fillRequest();
    fireEvent.click(screen.getByRole("button", { name: "Save request" }));
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    expect(screen.getByText("Saving the platform request.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Request a platform" }));
    expect(
      screen.getByRole("textbox", { name: "What do you need?" }),
    ).toHaveProperty("disabled", true);
    expect(bodies).toHaveLength(1);
    await act(async () => finish?.(receipt(bodies[0].commandKey)));
    await screen.findByText("Platform request saved. Nothing was sent.");
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(1);
  });
});

function captureAuthorizationNavigation() {
  const browser = window,
    assign = vi.fn();
  vi.stubGlobal(
    "window",
    new Proxy(browser, {
      get(target, key) {
        if (key === "location")
          return {
            href: browser.location.href,
            search: browser.location.search,
            assign,
          };
        return Reflect.get(target, key, target);
      },
    }),
  );
  return assign;
}
describe("Current OAuth deadlines", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it.each(["missing", "invalid", "expired", "boundary"])(
    "withholds fresh selection with %s deadline despite missing inventory",
    async (mode) => {
      const now = Date.parse("2026-12-17T01:00:00.000Z");
      vi.spyOn(Date, "now").mockReturnValue(now);
      concurrentReturn((path, init) => {
        if (path.includes("/oauth/") && !init?.method)
          return {
            ...choices(),
            expiresAt:
              mode === "missing"
                ? undefined
                : mode === "invalid"
                  ? "not a date"
                  : new Date(now - (mode === "expired" ? 1 : 0)).toISOString(),
          };
        if (path.endsWith("/select"))
          return { status: "complete", accountId: account.id };
      });
      render(<ConnectionsClient notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Connect selected account" }),
      );
      await act(async () => {});
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
      ).toHaveLength(0);
    },
  );
  it("rechecks candidate expiry on click between renders", async () => {
    const initial = Date.parse("2026-12-17T01:00:00.000Z"),
      clock = vi.spyOn(Date, "now").mockReturnValue(initial);
    returnRequest((path, init) =>
      path.includes("/oauth/") && !init?.method
        ? { ...choices(), expiresAt: new Date(initial + 500).toISOString() }
        : { status: "complete", accountId: account.id },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    const button = await screen.findByRole("button", {
      name: "Connect selected account",
    });
    clock.mockReturnValue(initial + 501);
    fireEvent.click(button);
    await act(async () => {});
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
    ).toHaveLength(0);
  });
  it.each([599999, 600000, 600001])(
    "retains start replay key and withholds redirect at +%sms",
    async (elapsed) => {
      const initial = Date.parse("2026-12-17T01:00:00.000Z"),
        clock = vi.spyOn(Date, "now").mockReturnValue(initial),
        assign = captureAuthorizationNavigation();
      const starts: RequestInit[] = [];
      let release: (value: unknown) => void = () => {
        throw Error("No start");
      };
      mock.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/connection-capacity")) return verified;
          if (path.endsWith("/accounts"))
            return { items: [account], nextCursor: null };
          if (path.endsWith("/connection-flows"))
            return { items: [], nextCursor: null };
          if (path.endsWith("/connections/youtube")) {
            starts.push(init ?? {});
            if (starts.length === 1) throw Error("Lost start reply");
            return new Promise((resolve) => {
              release = resolve;
            });
          }
        },
      );
      render(<ConnectionsClient notify={vi.fn()} />);
      const button = await screen.findByRole("button", {
        name: "Refresh connection",
      });
      fireEvent.click(button);
      await waitFor(() => expect(starts).toHaveLength(1));
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      fireEvent.click(button);
      await waitFor(() => expect(starts).toHaveLength(2));
      clock.mockReturnValue(initial + elapsed);
      await act(async () =>
        release({
          flowId: returnFlow,
          authorizationUrl:
            "https://accounts.google.com/o/oauth2/auth?state=controlled",
          expiresAt: new Date(initial + 600000).toISOString(),
        }),
      );
      expect(JSON.parse(String(starts[1].body)).requestKey).toBe(
        JSON.parse(String(starts[0].body)).requestKey,
      );
      expect(assign).toHaveBeenCalledTimes(elapsed < 600000 ? 1 : 0);
    },
  );
  it("allows known direct cancellation with an expired empty candidate page", async () => {
    returnRequest((_path, init) =>
      init?.method === "POST"
        ? { status: "denied" }
        : {
            ...choices(),
            expiresAt: "2020-01-01T00:00:00.000Z",
            candidates: [],
          },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel connection" }),
    );
    await waitFor(() =>
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
      ).toHaveLength(1),
    );
    expect(
      JSON.parse(
        String(
          mock.request.mock.calls.find(([path]) =>
            path.endsWith("/cancel"),
          )?.[1]?.body,
        ),
      ),
    ).toEqual({ expectedFlowRevision: "3" });
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/select")),
    ).toHaveLength(0);
  });
  it("replays exact completed selection after expiry without using new empty choices", async () => {
    const initial = Date.parse("2026-12-17T01:00:00.000Z"),
      clock = vi.spyOn(Date, "now").mockReturnValue(initial),
      writes: RequestInit[] = [];
    returnRequest((path, init) => {
      if (path.endsWith("/select")) {
        writes.push(init ?? {});
        if (writes.length === 1) throw Error("Committed reply lost");
        return { status: "complete", accountId: account.id };
      }
      return {
        ...choices(),
        expiresAt: new Date(initial + 1000).toISOString(),
        candidates: Date.now() < initial + 1000 ? choices().candidates : [],
      };
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await screen.findByRole("button", {
      name: "Retry exact account selection",
    });
    clock.mockReturnValue(initial + 1001);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload account choices" }),
    );
    await screen.findByText(/Fresh account selection is unavailable/);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact account selection" }),
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].body).toBe(writes[0].body);
  });
  it.each([false, true])(
    "rechecks held resume expiry expired=%s",
    async (expired) => {
      const initial = Date.parse("2026-12-17T01:00:00.000Z"),
        clock = vi.spyOn(Date, "now").mockReturnValue(initial),
        assign = captureAuthorizationNavigation(),
        notify = vi.fn();
      let release: (value: unknown) => void = () => {
        throw Error("No resume");
      };
      concurrentReturn((path) => {
        if (path.endsWith("/connection-flows"))
          return {
            items: [
              {
                ...recoveryItem(),
                phase: "pending",
                expiresAt: new Date(initial + 600000).toISOString(),
                actions: {
                  resumeAuthorization: true,
                  chooseAccount: false,
                  cancelKnown: true,
                },
              },
            ],
            nextCursor: null,
          };
        if (path.endsWith("/resume"))
          return new Promise((resolve) => {
            release = resolve;
          });
      });
      render(<ConnectionsClient notify={notify} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Resume authorization" }),
      );
      await waitFor(() =>
        expect(
          mock.request.mock.calls.filter(([path]) => path.endsWith("/resume")),
        ).toHaveLength(1),
      );
      clock.mockReturnValue(initial + (expired ? 600001 : 599999));
      await act(async () =>
        release({
          authorizationUrl:
            "https://accounts.google.com/o/oauth2/auth?state=controlled",
          flowId: returnFlow,
          expiresAt: new Date(initial + 600000).toISOString(),
        }),
      );
      expect(assign).toHaveBeenCalledTimes(expired ? 0 : 1);
      if (expired)
        expect(notify).toHaveBeenCalledWith(
          expect.stringMatching(/expired before/),
        );
    },
  );
  it("requires explicit owner preparation after expired start replay before allocating a new key", async () => {
    const initial = Date.parse("2026-12-17T01:00:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(initial);
    const assign = captureAuthorizationNavigation(),
      writes: RequestInit[] = [];
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/accounts"))
          return { items: [account], nextCursor: null };
        if (path.endsWith("/connection-capacity")) return verified;
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/connections/youtube")) {
          writes.push(init ?? {});
          return {
            flowId: returnFlow,
            authorizationUrl:
              "https://accounts.google.com/o/oauth2/auth?state=controlled",
            expiresAt: new Date(initial - 1).toISOString(),
          };
        }
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Refresh connection" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Prepare a new authorization after review",
      }),
    );
    expect(writes).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh connection" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(JSON.parse(String(writes[1].body)).requestKey).not.toBe(
      JSON.parse(String(writes[0].body)).requestKey,
    );
  });
  it("retains the same start command when the response deadline is unavailable", async () => {
    const assign = captureAuthorizationNavigation(),
      writes: RequestInit[] = [];
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/accounts"))
          return { items: [account], nextCursor: null };
        if (path.endsWith("/connection-capacity")) return verified;
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/connections/youtube")) {
          writes.push(init ?? {});
          return {
            flowId: returnFlow,
            authorizationUrl:
              "https://accounts.google.com/o/oauth2/auth?state=controlled",
            expiresAt: writes.length === 1 ? undefined : "not a date",
          };
        }
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Refresh connection" }),
    );
    await screen.findByText(/deadline could not be verified/);
    expect(
      screen.queryByRole("button", {
        name: "Prepare a new authorization after review",
      }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh connection" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].body).toBe(writes[0].body);
    expect(assign).not.toHaveBeenCalled();
  });
  it.each(["flow", "deadline"])(
    "rejects a held resume with mismatched %s",
    async (mismatch) => {
      const initial = Date.parse("2026-12-17T01:00:00.000Z");
      vi.spyOn(Date, "now").mockReturnValue(initial);
      const assign = captureAuthorizationNavigation(),
        notify = vi.fn();
      concurrentReturn((path) => {
        if (path.endsWith("/connection-flows"))
          return {
            items: [
              {
                ...recoveryItem(),
                phase: "pending",
                expiresAt: new Date(initial + 600000).toISOString(),
                actions: {
                  resumeAuthorization: true,
                  chooseAccount: false,
                  cancelKnown: true,
                },
              },
            ],
            nextCursor: null,
          };
        if (path.endsWith("/resume"))
          return {
            flowId: mismatch === "flow" ? account.id : returnFlow,
            expiresAt: new Date(
              initial + (mismatch === "deadline" ? 700000 : 600000),
            ).toISOString(),
            authorizationUrl:
              "https://accounts.google.com/o/oauth2/auth?state=controlled",
          };
      });
      render(<ConnectionsClient notify={notify} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Resume authorization" }),
      );
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.stringMatching(/response could not be verified/),
        ),
      );
      expect(assign).not.toHaveBeenCalled();
    },
  );
});

describe("Per-mode publishing account readiness", () => {
  function accountsRead(items: unknown[], nextCursor: string | null = null) {
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/connection-capacity")) return verified;
      if (path.endsWith("/connection-flows"))
        return { items: [], nextCursor: null };
      return { items, nextCursor };
    });
  }
  it("shows Direct availability separately from unsupported Inbox without changing account actions", async () => {
    accountsRead([
      {
        ...account,
        provider: "tiktok",
        capabilities: [
          { mode: "tiktok_direct", available: true, reason: "ready" },
          { mode: "tiktok_inbox", available: false, reason: "unsupported" },
        ],
      },
    ]);
    render(<ConnectionsClient notify={vi.fn()} />);
    const modes = await screen.findByRole("list", {
      name: "Publishing modes for Workspace channel",
    });
    expect(within(modes).getByText("TikTok · Direct · Available")).toBeTruthy();
    expect(
      within(modes).getByText(
        "TikTok · Inbox · Unavailable · Mode unsupported",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Refresh connection" }),
    ).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Disconnect" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(mock.request.mock.calls.some(([, init]) => init?.method)).toBe(
      false,
    );
  });
  it.each([
    ["insufficient_grant", "Required permissions missing"],
    ["provider_unconfigured", "Provider setup unavailable"],
    ["reconnect_required", "Reconnect required"],
    ["connection_required", "Connection required"],
  ])(
    "shows the projected %s reason for its exact mode",
    async (reason, label) => {
      accountsRead([
        {
          ...account,
          capabilities: [{ mode: "youtube_shorts", available: false, reason }],
        },
      ]);
      render(<ConnectionsClient notify={vi.fn()} />);
      const modes = await screen.findByRole("list", {
        name: "Publishing modes for Workspace channel",
      });
      expect(
        within(modes).getByText(`YouTube Shorts · Unavailable · ${label}`),
      ).toBeTruthy();
      expect(within(modes).queryByText(/ · Available$/)).toBeNull();
    },
  );
  it("distinguishes disconnected-only history from connected accounts", async () => {
    accountsRead([
      {
        ...account,
        status: "disabled",
        capabilities: [
          { mode: "youtube_shorts", available: false, reason: "disabled" },
        ],
      },
    ]);
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText("Disconnected account history");
    expect(screen.queryByText("Connected accounts")).toBeNull();
    const modes = screen.getByRole("list", {
      name: "Publishing modes for Workspace channel",
    });
    expect(
      within(modes).getByText(
        "YouTube Shorts · Unavailable · Account disconnected",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reconnect" })).toHaveProperty(
      "disabled",
      false,
    );
  });
  it("limits readiness to loaded accounts and updates each mode when the next page arrives", async () => {
    let finish!: (page: unknown) => void;
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/connection-capacity")) return verified;
      if (path.endsWith("/connection-flows"))
        return { items: [], nextCursor: null };
      if (path.includes("cursor="))
        return new Promise((resolve) => {
          finish = resolve;
        });
      return {
        items: [
          {
            ...account,
            status: "disabled",
            capabilities: [
              { mode: "youtube_shorts", available: false, reason: "disabled" },
            ],
          },
        ],
        nextCursor: "later",
      };
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText("Disconnected account history in loaded results");
    expect(
      screen.getByText(
        "Readiness covers loaded accounts. More account results are available.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    expect(screen.queryByText("Later active account")).toBeNull();
    await act(async () =>
      finish({
        items: [
          {
            ...account,
            id: "10000000-0000-4000-8000-000000000002",
            displayName: "Later active account",
            capabilities: [
              { mode: "youtube_shorts", available: true, reason: "ready" },
            ],
          },
        ],
        nextCursor: null,
      }),
    );
    expect(screen.getByText("Connected accounts")).toBeTruthy();
    expect(
      within(
        screen.getByRole("list", {
          name: "Publishing modes for Later active account",
        }),
      ).getByText("YouTube Shorts · Available"),
    ).toBeTruthy();
    expect(
      within(
        screen.getByRole("list", {
          name: "Publishing modes for Workspace channel",
        }),
      ).getByText(/Account disconnected/),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Readiness covers loaded accounts. More account results are available.",
      ),
    ).toBeNull();
  });
});

describe("Per-mode readiness read recovery", () => {
  const direct = {
    ...account,
    provider: "tiktok",
    capabilities: [
      { mode: "tiktok_direct", available: true, reason: "ready" },
      { mode: "tiktok_inbox", available: false, reason: "unsupported" },
    ],
  };
  it("withdraws current readiness while disconnect outcome is uncertain", async () => {
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "DELETE") throw Error("Lost disconnect reply");
        if (path.endsWith("/connection-capacity")) return verified;
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        return { items: [direct], nextCursor: null };
      },
    );
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByRole("list", {
      name: "Publishing modes for Workspace channel",
    });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByRole("button", { name: "Retry original disconnect" });
    expect(
      screen.queryByRole("list", {
        name: "Publishing modes for Workspace channel",
      }),
    ).toBeNull();
    expect(
      screen.getByText(
        "Publishing mode readiness awaits current account status.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Connected accounts")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh connection" }),
    ).toHaveProperty("disabled", true);
  });
  it("does not infer readiness from a connected record without projected modes", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    mock.request.mockResolvedValue({ items: [account], nextCursor: null });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByText("Publishing mode readiness unavailable.");
    expect(
      screen.queryByRole("list", {
        name: "Publishing modes for Workspace channel",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh connection" }),
    ).toBeNull();
    expect(mock.request.mock.calls.some(([, init]) => init?.method)).toBe(
      false,
    );
  });
  it("keeps loaded mode projections and partial scope clear after a continuation failure", async () => {
    mock.workspace.selectedWorkspace.role = "member";
    mock.request.mockImplementation(async (path: string) => {
      if (path.includes("cursor=")) throw Error("More unavailable");
      return { items: [direct], nextCursor: "later" };
    });
    render(<ConnectionsClient notify={vi.fn()} />);
    await screen.findByRole("list", {
      name: "Publishing modes for Workspace channel",
    });
    fireEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    await screen.findByText("More accounts could not load. Try again.");
    expect(
      screen.getByText(
        "Readiness covers loaded accounts. More account results are available.",
      ),
    ).toBeTruthy();
    expect(
      within(
        screen.getByRole("list", {
          name: "Publishing modes for Workspace channel",
        }),
      ).getByText("TikTok · Direct · Available"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Refresh connection" }),
    ).toBeNull();
  });
});
