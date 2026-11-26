// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { ConnectionsClient } from "./connections-client";

const mock = vi.hoisted(() => ({
  workspace: {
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
  mock.workspace.selectedWorkspace.role = "owner";
  mock.workspace.generation = 1;
});
describe("pilot existing-account connection client commands", () => {
  it("keeps the same request key on an uncertain refresh retry and binds disconnect to the displayed account revision", async () => {
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/accounts")) return [account];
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
        if (path.endsWith("/accounts")) return [account];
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
    mock.request.mockResolvedValue([account]);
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
      if (path.endsWith("/accounts")) return [account];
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
  it("binds selection and cancellation to the actual offered flow revision", async () => {
    window.history.replaceState(
      {},
      "",
      "/?publishingFlow=10000000-0000-4000-8000-000000000002",
    );
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/connection-flows"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/accounts")) return [];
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
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect selected account" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Cancel connection" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel connection" }));
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([path]) => path.endsWith("/cancel")),
      ).toBe(true),
    );
    const selected = mock.request.mock.calls.find(([path]) =>
        path.endsWith("/select"),
      )?.[1],
      cancelled = mock.request.mock.calls.find(([path]) =>
        path.endsWith("/cancel"),
      )?.[1];
    expect(JSON.parse(selected.body)).toEqual({
      providerSubject: "offered-channel",
      expectedFlowRevision: "3",
    });
    expect(JSON.parse(cancelled.body)).toEqual({ expectedFlowRevision: "3" });
  });
  it("finds the original held authorization through the mounted recovery child after an uncertain start response", async () => {
    let saved = false;
    const flowId = "10000000-0000-4000-8000-000000000008";
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/accounts")) return [];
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
