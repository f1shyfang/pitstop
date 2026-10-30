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
import { IdentityWorkspaces } from "./settings";

const workspaceContext = vi.hoisted(() => ({
  current: vi.fn(),
  signOut: vi.fn(),
  userProfile: vi.fn(),
}));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspaceContext.current(),
}));

vi.mock("@clerk/nextjs", () => ({
  SignInButton: () => null,
  UserProfile: (...args: unknown[]) => workspaceContext.userProfile(...args),
  useClerk: () => ({ signOut: workspaceContext.signOut }),
}));

vi.mock("@/components/fastlane/ui", async () => {
  const React = await import("react");
  return {
    Button: ({
      children,
      className,
      disabled,
      onClick,
      type,
    }: {
      children: React.ReactNode;
      className?: string;
      disabled?: boolean;
      onClick?: () => void;
      type?: "button" | "submit" | "reset";
    }) =>
      React.createElement(
        "button",
        { className, disabled, onClick, type: type ?? "button" },
        children,
      ),
    Empty: ({ title, description }: { title: string; description: string }) =>
      React.createElement("div", null, title, description),
    Modal: ({
      children,
      open,
    }: {
      children: React.ReactNode;
      open: boolean;
    }) => (open ? React.createElement("div", null, children) : null),
    Toggle: () => null,
  };
});

type WorkspaceContext = {
  actor: {
    id: string;
    displayName?: string | null;
    email?: string | null;
  } | null;
  generation: number;
  selectedWorkspace: {
    id: string;
    name: string;
    role: "owner" | "member";
    joinedAt: string;
  } | null;
  workspaces: Array<{
    id: string;
    name: string;
    role: "owner" | "member";
    joinedAt: string;
  }>;
  status: "loading" | "ready" | "signed_out" | "error";
  current: () => WorkspaceContext;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
  selectWorkspace: ReturnType<typeof vi.fn>;
};

type PendingFetch = {
  path: string;
  method: string;
  body: string | undefined;
  signal: AbortSignal | null;
  resolve(response: Response): void;
};

let activeWorkspace: WorkspaceContext;

function makeWorkspace(
  overrides: Partial<WorkspaceContext> = {},
): WorkspaceContext {
  return {
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: {
      id: "workspace-a",
      name: "Summary workspace name",
      role: "owner",
      joinedAt: "2026-01-01T00:00:00.000Z",
    },
    workspaces: [
      {
        id: "workspace-a",
        name: "Summary workspace name",
        role: "owner",
        joinedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    status: "ready",
    current: () => activeWorkspace,
    clear: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
    selectWorkspace: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200) {
  const body =
    status >= 400
      ? {
          error: {
            code: "INTERNAL_ERROR",
            message: "Workspace details failed.",
          },
        }
      : { data };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch() {
  const pending: PendingFetch[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          pending.push({
            path: String(input),
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? init.body : undefined,
            signal: init?.signal ?? null,
            resolve,
          });
        }),
    ),
  );
  return pending;
}

function getRenameButton() {
  return screen.getByRole("button", { name: "Rename" });
}

beforeEach(() => {
  workspaceContext.signOut.mockReset();
  workspaceContext.userProfile.mockReset();
  activeWorkspace = makeWorkspace();
  workspaceContext.current.mockImplementation(() => activeWorkspace);
});

describe("IdentityAccount essential controls", () => {
  it("shows the actor and calls Clerk sign-out after clearing local identity", async () => {
    const { IdentityAccount } = await import("./settings");
    const order: string[] = [];
    activeWorkspace.actor = {
      id: "actor-a",
      displayName: "Test Person",
      email: "person@example.test",
    };
    activeWorkspace.clear.mockImplementation(() => order.push("clear"));
    workspaceContext.signOut.mockImplementation(async () =>
      order.push("signOut"),
    );

    render(<IdentityAccount />);

    expect(
      screen.getByText("Test Person · person@example.test"),
    ).not.toBeNull();
    expect(screen.getByText("Signed-in account")).not.toBeNull();
    expect(workspaceContext.userProfile).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })),
    );

    expect(order).toEqual(["clear", "signOut"]);
  });

  it("refreshes identity and reports a rejected Clerk sign-out", async () => {
    const { IdentityAccount } = await import("./settings");
    activeWorkspace.clear.mockImplementation(() => undefined);
    activeWorkspace.refresh.mockResolvedValue(undefined);
    workspaceContext.signOut.mockRejectedValue(new Error("Sign-out failed."));

    render(<IdentityAccount />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })),
    );

    expect(activeWorkspace.refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert").textContent).toBe("Sign-out failed.");
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("IdentityWorkspaces rename detail readiness", () => {
  it("waits for current detail and PATCHes the typed draft with its fetched version", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    render(<IdentityWorkspaces notify={notify} />);

    expect(requests).toHaveLength(1);
    expect((getRenameButton() as HTMLButtonElement).disabled).toBe(true);
    expect(requests.some((request) => request.method === "PATCH")).toBe(false);

    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Canonical fetched name" },
          version: 7,
        }),
      ),
    );
    await waitFor(() =>
      expect((getRenameButton() as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(getRenameButton());

    const input = screen.getByRole("textbox", { name: "Workspace name" });
    expect((input as HTMLInputElement).value).toBe("Canonical fetched name");
    fireEvent.change(input, { target: { value: "Typed workspace name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].path).toBe("/api/identity/workspaces/workspace-a");
    expect(requests[1].method).toBe("PATCH");
    expect(JSON.parse(requests[1].body ?? "null")).toEqual({
      name: "Typed workspace name",
      version: 7,
    });

    await act(async () => requests[1].resolve(jsonResponse({ version: 8 })));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Workspace name saved."),
    );
  });

  it("does not let an old scope response enable or seed rename for the new workspace", async () => {
    const requests = mockFetch();
    const view = render(<IdentityWorkspaces notify={vi.fn()} />);
    expect(requests).toHaveLength(1);

    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: {
        id: "workspace-b",
        name: "New summary name",
        role: "owner",
        joinedAt: "2026-01-01T00:00:00.000Z",
      },
      workspaces: [
        {
          id: "workspace-b",
          name: "New summary name",
          role: "owner",
          joinedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    view.rerender(<IdentityWorkspaces notify={vi.fn()} />);
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0].signal?.aborted).toBe(true);
    expect((getRenameButton() as HTMLButtonElement).disabled).toBe(true);

    await act(async () =>
      requests[0].resolve(
        jsonResponse({ workspace: { name: "Old fetched name" }, version: 4 }),
      ),
    );
    expect((getRenameButton() as HTMLButtonElement).disabled).toBe(true);

    await act(async () =>
      requests[1].resolve(
        jsonResponse({ workspace: { name: "New canonical name" }, version: 9 }),
      ),
    );
    await waitFor(() =>
      expect((getRenameButton() as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(getRenameButton());
    expect(
      (
        screen.getByRole("textbox", {
          name: "Workspace name",
        }) as HTMLInputElement
      ).value,
    ).toBe("New canonical name");
  });

  it("keeps rename disabled after detail failure and hides it from members", async () => {
    const requests = mockFetch();
    const view = render(<IdentityWorkspaces notify={vi.fn()} />);
    await act(async () => requests[0].resolve(jsonResponse(null, 500)));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Workspace details failed.",
    );
    expect((getRenameButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(getRenameButton());
    expect(
      screen.queryByRole("textbox", { name: "Workspace name" }),
    ).toBeNull();
    expect(requests.some((request) => request.method === "PATCH")).toBe(false);

    activeWorkspace = makeWorkspace({
      selectedWorkspace: {
        id: "workspace-a",
        name: "Summary workspace name",
        role: "member",
        joinedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    view.rerender(<IdentityWorkspaces notify={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });
});
