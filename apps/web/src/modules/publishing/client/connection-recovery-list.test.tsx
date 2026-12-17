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
import type { PilotOAuthRecoveryItem } from "../application/pilot-oauth-recovery-contract";
import { ConnectionRecoveryList } from "./connection-recovery-list";

const mock = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    current() {
      return this;
    },
    actor: { id: "owner-a" },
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
const pending: PilotOAuthRecoveryItem = {
  flowId: "10000000-0000-4000-8000-000000000001",
  revision: "4",
  provider: "youtube",
  mode: "connect",
  connectionId: "10000000-0000-4000-8000-000000000002",
  phase: "pending",
  expiresAt: "2026-11-15T22:00:00.000Z",
  actions: {
    resumeAuthorization: true,
    chooseAccount: false,
    cancelKnown: true,
  },
  blockedReason: null,
};
beforeEach(() => {
  // The pending fixture is an unexpired original authorization at this instant.
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-15T21:59:00.000Z"));
  mock.workspace.actor.id = "owner-a";
  mock.workspace.selectedWorkspace = { id: "workspace-a", role: "owner" };
  mock.workspace.generation = 1;
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
describe("standalone existing OAuth flow recovery UI", () => {
  it("loads original server flow identity after remount and resumes with its displayed revision without a fresh start or stored state", async () => {
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/resume")) throw new Error("controlled unavailable");
      return { items: [pending], nextCursor: null };
    });
    const first = render(<ConnectionRecoveryList notify={vi.fn()} />);
    await screen.findByRole("button", { name: "Resume authorization" });
    first.unmount();
    render(<ConnectionRecoveryList notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Resume authorization" }),
    );
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([path]) => path.endsWith("/resume")),
      ).toBe(true),
    );
    const [path, init] =
      mock.request.mock.calls.find(([path]) => path.endsWith("/resume")) ?? [];
    expect(path).toContain(pending.flowId);
    expect(JSON.parse(init.body)).toEqual({ expectedFlowRevision: "4" });
    expect(
      mock.request.mock.calls.some(([path]) => path.includes("/connections/")),
    ).toBe(false);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
  it("keeps missing-key, other-session and unknown holds visible without offering unsafe actions", async () => {
    const reasons = [
      "retained_key_unavailable",
      "original_session_required",
      "outcome_unknown",
    ] as const;
    mock.request.mockResolvedValue({
      items: reasons.map((blockedReason, index) => ({
        ...pending,
        flowId: `flow-${index}`,
        blockedReason,
        actions: {
          resumeAuthorization: false,
          chooseAccount: false,
          cancelKnown: false,
        },
      })),
      nextCursor: null,
    });
    render(<ConnectionRecoveryList notify={vi.fn()} />);
    await screen.findByText(/original authorization key is unavailable/u);
    expect(
      screen.getByText(/Continue in the original owner session/u),
    ).toBeTruthy();
    expect(screen.getByText(/provider outcome is uncertain/u)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Resume authorization" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel authorization" }),
    ).toBeNull();
  });
  it("cancels known work using the displayed CAS and refreshes server inventory", async () => {
    let cancelled = false;
    const changed = vi.fn(),
      notify = vi.fn();
    mock.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/cancel")) {
        cancelled = true;
        return { status: "denied" };
      }
      return { items: cancelled ? [] : [pending], nextCursor: null };
    });
    render(<ConnectionRecoveryList notify={notify} onChanged={changed} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel authorization" }),
    );
    await screen.findByText("No unfinished authorizations.");
    const [, init] =
      mock.request.mock.calls.find(([path]) => path.endsWith("/cancel")) ?? [];
    expect(JSON.parse(init.body)).toEqual({ expectedFlowRevision: "4" });
    expect(changed).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith("Connection authorization cancelled.");
  });
  it("does not load private recovery inventory for a workspace member", () => {
    mock.workspace.selectedWorkspace.role = "member";
    render(<ConnectionRecoveryList notify={vi.fn()} />);
    expect(mock.request).not.toHaveBeenCalled();
    expect(screen.queryByText("Unfinished authorizations")).toBeNull();
  });
  it("refreshes server inventory after an uncertain parent start without issuing another authorization", async () => {
    let saved = false;
    mock.request.mockImplementation(async () => ({
      items: saved ? [pending] : [],
      nextCursor: null,
    }));
    const notify = vi.fn();
    const view = render(
      <ConnectionRecoveryList notify={notify} refreshKey={0} />,
    );
    await screen.findByText("No unfinished authorizations.");
    saved = true;
    view.rerender(<ConnectionRecoveryList notify={notify} refreshKey={1} />);
    await screen.findByRole("button", { name: "Resume authorization" });
    expect(
      mock.request.mock.calls.every(([path]) =>
        path.includes("/connection-flows"),
      ),
    ).toBe(true);
  });
  it("discards a late original authorization response after a workspace generation change", async () => {
    let resolveResume: (value: unknown) => void = () => {};
    const notify = vi.fn();
    mock.request.mockImplementation((path: string) => {
      if (path.endsWith("/resume"))
        return new Promise((resolve) => {
          resolveResume = resolve;
        });
      return Promise.resolve({
        items: mock.workspace.generation === 1 ? [pending] : [],
        nextCursor: null,
      });
    });
    const view = render(<ConnectionRecoveryList notify={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Resume authorization" }),
    );
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([path]) => path.endsWith("/resume")),
      ).toBe(true),
    );
    mock.workspace.selectedWorkspace = { id: "workspace-b", role: "owner" };
    mock.workspace.generation = 2;
    view.rerender(<ConnectionRecoveryList notify={notify} />);
    await screen.findByText("No unfinished authorizations.");
    await act(async () =>
      resolveResume({
        authorizationUrl: "https://example.com/late-private-state",
      }),
    );
    expect(notify).not.toHaveBeenCalled();
    expect(screen.queryByText("youtube")).toBeNull();
    expect(window.sessionStorage.length).toBe(0);
  });
});

it("locks every action for a flow with unresolved account selection", async () => {
  mock.request.mockResolvedValue({
    items: [
      {
        ...pending,
        actions: {
          resumeAuthorization: true,
          chooseAccount: true,
          cancelKnown: true,
        },
      },
    ],
    nextCursor: null,
  });
  render(
    <ConnectionRecoveryList lockedFlowId={pending.flowId} notify={vi.fn()} />,
  );
  for (const name of [
    "Resume authorization",
    "Choose account",
    "Cancel authorization",
  ]) {
    const button = await screen.findByRole("button", { name });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
  }
  expect(
    mock.request.mock.calls.some(([, init]) => init?.method === "POST"),
  ).toBe(false);
});
it("ignores recovery acknowledgement after authoritative owner role changes before rerender", async () => {
  let finish!: (value: unknown) => void;
  mock.request.mockImplementation((path: string) =>
    path.endsWith("/cancel")
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ items: [pending], nextCursor: null }),
  );
  const notify = vi.fn(),
    changed = vi.fn();
  render(<ConnectionRecoveryList notify={notify} onChanged={changed} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel authorization" }),
  );
  mock.workspace.selectedWorkspace.role = "member";
  await act(async () => finish({ status: "denied" }));
  expect(notify).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it("invalidates an earlier explicit refresh when a later cancellation read is empty", async () => {
  let finish!: (value: unknown) => void,
    reads = 0;
  mock.request.mockImplementation((path: string) => {
    if (path.endsWith("/cancel")) return Promise.resolve({ status: "denied" });
    if (++reads === 2)
      return new Promise((resolve) => {
        finish = resolve;
      });
    return Promise.resolve({
      items: reads === 1 ? [pending] : [],
      nextCursor: null,
    });
  });
  render(<ConnectionRecoveryList notify={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Refresh authorizations" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel authorization" }));
  await screen.findByText("No unfinished authorizations.");
  await act(async () => finish({ items: [pending], nextCursor: null }));
  expect(
    screen.queryByRole("button", { name: "Cancel authorization" }),
  ).toBeNull();
});
