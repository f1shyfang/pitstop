// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceState } from "@/components/providers/workspace-provider";
import { IdentityMembers } from "./settings";

const h = vi.hoisted(() => ({
  workspace: {} as WorkspaceState,
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
  fetch: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.workspace,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => h.auth,
  SignInButton: () => null,
}));
function response(data: unknown) {
  return new Response(
    JSON.stringify({ data, meta: { requestId: "leave-test" } }),
    { headers: { "content-type": "application/json" } },
  );
}
let held: ((value: Response) => void) | undefined;
beforeEach(() => {
  held = undefined;
  h.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  h.workspace = {
    status: "ready",
    actor: { id: "actor-a" } as WorkspaceState["actor"],
    selectedWorkspace: {
      id: "workspace-a",
      name: "Northwind workspace",
      role: "member",
    } as WorkspaceState["selectedWorkspace"],
    generation: 1,
    current: () => h.workspace,
    refresh: vi.fn(async () => {}),
    clear: vi.fn(),
    workspaces: [],
    preferenceVersion: 1,
  } as unknown as WorkspaceState;
  h.fetch
    .mockReset()
    .mockImplementation(async (_path: string, init?: RequestInit) =>
      response(
        init?.method === "POST"
          ? { left: true }
          : { items: [], nextCursor: null },
      ),
    );
  vi.stubGlobal("fetch", h.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const posts = () =>
  h.fetch.mock.calls.filter(([, init]) => init?.method === "POST");
const open = async () => {
  fireEvent.click(
    await screen.findByRole("button", { name: "Leave workspace" }),
  );
};
it("requires a named departure confirmation and Cancel sends no POST", async () => {
  render(<IdentityMembers notify={vi.fn()} />);
  await open();
  expect(posts()).toHaveLength(0);
  expect(screen.getByRole("dialog", { name: "Leave workspace" })).toBeTruthy();
  expect(screen.getByText(/Northwind workspace/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posts()).toHaveLength(0);
});
it("sends exactly one canonical departure after explicit confirmation", async () => {
  const notify = vi.fn();
  render(<IdentityMembers notify={notify} />);
  await open();
  const confirm = screen.getByRole("button", { name: "Confirm leave" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(h.workspace.refresh).toHaveBeenCalledTimes(1));
  expect(posts()).toHaveLength(1);
  expect(posts()[0][0]).toBe("/api/identity/workspaces/workspace-a/leave");
  expect(posts()[0][1].body).toBe("{}");
  expect(screen.queryByRole("dialog")).toBeNull();
});
it.each(["workspace", "actor", "generation", "session", "owner"] as const)(
  "invalidates departure confirmation after %s changes",
  async (change) => {
    const view = render(<IdentityMembers notify={vi.fn()} />);
    await open();
    const selected = h.workspace.selectedWorkspace;
    const actor = h.workspace.actor;
    if (!selected || !actor) throw Error("Expected member scope");
    if (change === "workspace")
      h.workspace = {
        ...h.workspace,
        selectedWorkspace: {
          ...selected,
          id: "workspace-b",
          name: "Other workspace",
        },
      };
    if (change === "actor")
      h.workspace = {
        ...h.workspace,
        actor: { ...actor, id: "actor-b" },
      };
    if (change === "generation")
      h.workspace = { ...h.workspace, generation: 2 };
    if (change === "session") h.auth = { ...h.auth, sessionId: "session-b" };
    if (change === "owner")
      h.workspace = {
        ...h.workspace,
        selectedWorkspace: { ...selected, role: "owner" },
      };
    view.rerender(<IdentityMembers notify={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toHaveLength(0);
  },
);
it.each(["success", "failure"] as const)(
  "ignores a stale departure %s after a session change",
  async (outcome) => {
    h.fetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === "POST"
        ? await new Promise<Response>((resolve) => {
            held = resolve;
          })
        : response({ items: [], nextCursor: null }),
    );
    const notify = vi.fn();
    const view = render(<IdentityMembers notify={notify} />);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
    await waitFor(() => expect(held).toBeDefined());
    h.auth = { ...h.auth, sessionId: "session-b" };
    view.rerender(<IdentityMembers notify={notify} />);
    await act(async () =>
      held?.(
        outcome === "success"
          ? response({ left: true })
          : new Response(
              JSON.stringify({
                error: {
                  code: "INTERNAL_ERROR",
                  message: "Old departure failed.",
                },
              }),
              { status: 500 },
            ),
      ),
    );
    expect(h.workspace.refresh).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(screen.queryByText("Old departure failed.")).toBeNull();
  },
);

it("does not resurrect a confirmation after an A to B to A scope round trip", async () => {
  const view = render(<IdentityMembers notify={vi.fn()} />);
  await open();
  const original = h.workspace;
  const selected = original.selectedWorkspace;
  if (!selected) throw Error("Expected workspace");
  h.workspace = {
    ...original,
    selectedWorkspace: {
      ...selected,
      id: "workspace-b",
      name: "Other workspace",
    },
    generation: 2,
  };
  view.rerender(<IdentityMembers notify={vi.fn()} />);
  h.workspace = original;
  view.rerender(<IdentityMembers notify={vi.fn()} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posts()).toHaveLength(0);
});
it("checks authoritative membership role again before departure", async () => {
  render(<IdentityMembers notify={vi.fn()} />);
  await open();
  const selected = h.workspace.selectedWorkspace;
  if (!selected) throw Error("Expected workspace");
  h.workspace.current = () => ({
    ...h.workspace,
    selectedWorkspace: { ...selected, role: "owner" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
  expect(posts()).toHaveLength(0);
});

it("reports confirmed departure before canonical refresh clears the old selection", async () => {
  const notify = vi.fn();
  const refresh = vi.fn(async () => {
    expect(notify).toHaveBeenCalledWith("You left the workspace.");
    h.workspace = { ...h.workspace, selectedWorkspace: null, generation: 2 };
  });
  h.workspace.refresh = refresh;
  const view = render(<IdentityMembers notify={notify} />);
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  view.rerender(<IdentityMembers notify={notify} />);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(posts()).toHaveLength(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});
