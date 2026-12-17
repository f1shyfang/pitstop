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
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
}));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspaceContext.current(),
}));

vi.mock("@clerk/nextjs", () => ({
  SignInButton: () => null,
  UserProfile: (...args: unknown[]) => workspaceContext.userProfile(...args),
  useClerk: () => ({ signOut: workspaceContext.signOut }),
  useAuth: () => workspaceContext.auth,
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
  signOut: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
  selectWorkspace: ReturnType<typeof vi.fn>;
};

type PendingFetch = {
  path: string;
  method: string;
  body: string | undefined;
  signal: AbortSignal | null;
  resolve(response: Response): void;
  reject(error: unknown): void;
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
    signOut: vi.fn().mockResolvedValue(undefined),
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
        new Promise<Response>((resolve, reject) => {
          pending.push({
            path: String(input),
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? init.body : undefined,
            signal: init?.signal ?? null,
            resolve,
            reject,
          });
        }),
    ),
  );
  return pending;
}

function publishWorkspace(
  view: ReturnType<typeof render>,
  notify: (message: string) => void,
  changes: Partial<WorkspaceContext>,
) {
  activeWorkspace = { ...activeWorkspace, ...changes };
  view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
}

function workspaceRow(id: string, name: string) {
  return {
    id,
    name,
    role: "owner" as const,
    joinedAt: "2026-01-01T00:00:00.000Z",
  };
}

function getRenameButton() {
  return screen.getByRole("button", { name: "Rename" });
}

beforeEach(() => {
  sessionStorage.clear();
  workspaceContext.auth = {
    isLoaded: true,
    isSignedIn: true,
    sessionId: "session-a",
  };
  workspaceContext.signOut.mockReset();
  workspaceContext.userProfile.mockReset();
  activeWorkspace = makeWorkspace();
  workspaceContext.current.mockImplementation(() => activeWorkspace);
});

describe("IdentityAccount essential controls", () => {
  it("shows the actor and awaits provider sign-out", async () => {
    const { IdentityAccount } = await import("./settings");
    activeWorkspace.actor = {
      id: "actor-a",
      displayName: "Test Person",
      email: "person@example.test",
    };
    activeWorkspace.signOut.mockResolvedValue(undefined);

    render(<IdentityAccount />);

    expect(
      screen.getByText("Test Person · person@example.test"),
    ).not.toBeNull();
    expect(screen.getByText("Signed-in account")).not.toBeNull();
    expect(workspaceContext.userProfile).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })),
    );

    expect(activeWorkspace.signOut).toHaveBeenCalledOnce();
    expect(activeWorkspace.clear).not.toHaveBeenCalled();
  });

  it("does not refresh the cleared identity after provider sign-out failure", async () => {
    const { IdentityAccount } = await import("./settings");
    activeWorkspace.clear.mockImplementation(() => undefined);
    activeWorkspace.refresh.mockResolvedValue(undefined);
    activeWorkspace.signOut.mockResolvedValue(undefined);

    render(<IdentityAccount />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })),
    );

    expect(activeWorkspace.signOut).toHaveBeenCalledOnce();
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

    await act(async () =>
      requests[1].resolve(
        jsonResponse({
          workspace: { id: "workspace-a", name: "Typed workspace name" },
          version: 8,
        }),
      ),
    );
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

describe("IdentityWorkspaces create retry", () => {
  it("replays a lost create response and recovers through refresh failure", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "  Retry workspace  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    const posts = () => requests.filter((request) => request.method === "POST");
    expect(posts()).toHaveLength(1);

    const durableCreates = new Map<string, { id: string; name: string }>();
    const commit = (request: PendingFetch) => {
      const body = JSON.parse(request.body ?? "null") as {
        name: string;
        operationId: string;
      };
      const durableKey = `${activeWorkspace.actor?.id}:${body.operationId}`;
      let workspace = durableCreates.get(durableKey);
      if (!workspace) {
        workspace = {
          id: crypto.randomUUID(),
          name: body.name,
        };
        durableCreates.set(durableKey, workspace);
      }
      return workspace;
    };

    const firstBody = JSON.parse(posts()[0].body ?? "null");
    expect(posts()[0].path).toBe("/api/identity/workspaces");
    expect(posts()[0].method).toBe("POST");
    expect(firstBody).toMatchObject({ name: "Retry workspace" });
    const firstWorkspace = commit(posts()[0]);
    posts()[0].reject(new TypeError("Failed to fetch"));
    expect(await screen.findByRole("alert")).not.toBeNull();

    let refreshCount = 0;
    activeWorkspace.refresh.mockImplementation(async () => {
      refreshCount += 1;
      const before = activeWorkspace;
      activeWorkspace = {
        ...before,
        status: "loading",
        actor: null,
        workspaces: [],
        selectedWorkspace: null,
        generation: before.generation + 1,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
      await Promise.resolve();
      if (refreshCount === 1) {
        activeWorkspace = {
          ...activeWorkspace,
          status: "error",
          generation: before.generation + 2,
        };
      } else {
        activeWorkspace = {
          ...activeWorkspace,
          status: "ready",
          actor: { id: "actor-a" },
          workspaces: [
            workspaceRow("workspace-a", "Summary workspace name"),
            workspaceRow(firstWorkspace.id, firstWorkspace.name),
          ],
          selectedWorkspace: workspaceRow(
            "workspace-a",
            "Summary workspace name",
          ),
          generation: before.generation + 2,
        };
      }
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
    });
    activeWorkspace.selectWorkspace.mockImplementation(async (id: string) => {
      const before = activeWorkspace;
      const target = before.workspaces.find((workspace) => workspace.id === id);
      if (!target) throw new Error("Workspace is unavailable.");
      activeWorkspace = {
        ...before,
        status: "loading",
        selectedWorkspace: target,
        generation: before.generation + 1,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
      await Promise.resolve();
      activeWorkspace = {
        ...activeWorkspace,
        status: "ready",
        actor: { id: "actor-a" },
        selectedWorkspace: target,
        generation: before.generation + 2,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
    });

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    const secondBody = JSON.parse(posts()[1].body ?? "null");
    const secondWorkspace = commit(posts()[1]);
    expect({
      operationIds: [firstBody.operationId, secondBody.operationId],
      durableCreates: [...durableCreates.values()],
      firstWorkspace,
      secondWorkspace,
    }).toEqual({
      operationIds: [firstBody.operationId, firstBody.operationId],
      durableCreates: [firstWorkspace],
      firstWorkspace,
      secondWorkspace: firstWorkspace,
    });

    await act(async () =>
      posts()[1].resolve(jsonResponse({ workspace: secondWorkspace })),
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "The workspace was created, but your account could not be refreshed. Try again to finish selecting it.",
    );
    expect(refreshCount).toBe(1);

    publishWorkspace(view, notify, {
      status: "ready",
      actor: { id: "actor-a" },
      workspaces: [workspaceRow("workspace-a", "Summary workspace name")],
      selectedWorkspace: workspaceRow("workspace-a", "Summary workspace name"),
      generation: activeWorkspace.generation + 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(3));
    const thirdBody = JSON.parse(posts()[2].body ?? "null");
    expect(thirdBody.operationId).toBe(firstBody.operationId);
    expect(commit(posts()[2])).toEqual(firstWorkspace);
    await act(async () =>
      posts()[2].resolve(jsonResponse({ workspace: firstWorkspace })),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Workspace created."),
    );
    expect(
      screen.queryByRole("button", { name: "Create workspace" }),
    ).toBeNull();
    expect(durableCreates.size).toBe(1);
    expect(activeWorkspace.selectedWorkspace?.id).toBe(firstWorkspace.id);
  });

  it("keeps canonical names on one intent and rotates after edit or cancel", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    const nameInput = () => screen.getByRole("textbox", { name: "Name" });
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    fireEvent.change(nameInput(), { target: { value: "Cafe\u0301" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const decomposedBody = JSON.parse(posts()[0].body ?? "null");
    expect(decomposedBody.name).toBe("Café");
    posts()[0].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");

    fireEvent.change(nameInput(), { target: { value: "Café" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(2));
    const equivalentBody = JSON.parse(posts()[1].body ?? "null");
    expect(equivalentBody).toMatchObject({
      name: "Café",
      operationId: decomposedBody.operationId,
    });
    posts()[1].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");

    fireEvent.change(nameInput(), { target: { value: "Other workspace" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(3));
    const editedBody = JSON.parse(posts()[2].body ?? "null");
    expect(editedBody.operationId).not.toBe(decomposedBody.operationId);
    posts()[2].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
    fireEvent.change(nameInput(), { target: { value: "Other workspace" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(4));
    const afterCancelBody = JSON.parse(posts()[3].body ?? "null");
    expect(afterCancelBody.operationId).not.toBe(editedBody.operationId);
    posts()[3].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");
  });

  it("fences actor and generation changes and does not reuse another actor's key", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Actor scoped workspace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const actorABody = JSON.parse(posts()[0].body ?? "null");
    expect(
      (
        screen.getByRole("button", {
          name: "Create workspace",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(posts()).toHaveLength(1);

    publishWorkspace(view, notify, {
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: workspaceRow("workspace-b", "Actor B workspace"),
      workspaces: [workspaceRow("workspace-b", "Actor B workspace")],
    });
    await act(async () =>
      posts()[0].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000001",
            name: "Actor scoped workspace",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Create workspace" }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    const actorBBody = JSON.parse(posts()[1].body ?? "null");
    expect(actorBBody.operationId).not.toBe(actorABody.operationId);
    publishWorkspace(view, notify, { generation: 3 });
    await act(async () =>
      posts()[1].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000002",
            name: "Actor scoped workspace",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not let a cancelled or edited in-flight form completion select a workspace", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    const input = () => screen.getByRole("textbox", { name: "Name" });
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    fireEvent.change(input(), { target: { value: "Original intent" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const originalBody = JSON.parse(posts()[0].body ?? "null");
    fireEvent.change(input(), { target: { value: "Edited intent" } });
    await act(async () =>
      posts()[0].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000004",
            name: "Original intent",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    submit();
    await waitFor(() => expect(posts()).toHaveLength(2));
    const editedBody = JSON.parse(posts()[1].body ?? "null");
    expect(editedBody.operationId).not.toBe(originalBody.operationId);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () =>
      posts()[1].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000003",
            name: "Edited intent",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "New workspace" }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
    fireEvent.change(input(), { target: { value: "Edited intent" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(JSON.parse(posts()[2].body ?? "null").operationId).not.toBe(
      editedBody.operationId,
    );
    posts()[2].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");
  });

  it("retains the key through selection failure and its background refresh", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    const created = workspaceRow(
      "114aa128-0c49-42b4-a20d-000000000005",
      "Selection retry",
    );
    let refreshCount = 0;
    activeWorkspace.refresh.mockImplementation(async () => {
      refreshCount += 1;
      const before = activeWorkspace;
      activeWorkspace = {
        ...before,
        status: "loading",
        actor: null,
        workspaces: [],
        selectedWorkspace: null,
        generation: before.generation + 1,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
      await Promise.resolve();
      activeWorkspace = {
        ...activeWorkspace,
        status: "ready",
        actor: { id: "actor-a" },
        workspaces: [
          workspaceRow("workspace-a", "Summary workspace name"),
          created,
        ],
        selectedWorkspace: workspaceRow(
          "workspace-a",
          "Summary workspace name",
        ),
        generation: before.generation + 2,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
    });
    let failSelection = true;
    activeWorkspace.selectWorkspace.mockImplementation(async (id: string) => {
      const before = activeWorkspace;
      const target = before.workspaces.find((workspace) => workspace.id === id);
      if (!target) throw new Error("Workspace is unavailable.");
      activeWorkspace = {
        ...before,
        status: "loading",
        selectedWorkspace: target,
        generation: before.generation + 1,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
      if (failSelection) {
        failSelection = false;
        activeWorkspace = {
          ...activeWorkspace,
          status: "loading",
          actor: null,
          workspaces: [],
          selectedWorkspace: null,
          generation: before.generation + 2,
        };
        view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
        throw new Error("Workspace selection failed.");
      }
      activeWorkspace = {
        ...activeWorkspace,
        status: "ready",
        actor: { id: "actor-a" },
        selectedWorkspace: target,
        generation: before.generation + 2,
      };
      view.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
    });

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: created.name },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const originalBody = JSON.parse(posts()[0].body ?? "null");
    await act(async () =>
      posts()[0].resolve(
        jsonResponse({ workspace: { id: created.id, name: created.name } }),
      ),
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Workspace selection failed.",
    );
    expect(refreshCount).toBe(1);
    publishWorkspace(view, notify, {
      status: "error",
      actor: null,
      workspaces: [],
      selectedWorkspace: null,
      generation: activeWorkspace.generation + 1,
    });
    publishWorkspace(view, notify, {
      status: "ready",
      actor: { id: "actor-a" },
      workspaces: [
        workspaceRow("workspace-a", "Summary workspace name"),
        created,
      ],
      selectedWorkspace: workspaceRow("workspace-a", "Summary workspace name"),
      generation: activeWorkspace.generation + 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(JSON.parse(posts()[1].body ?? "null").operationId).toBe(
      originalBody.operationId,
    );
    await act(async () =>
      posts()[1].resolve(
        jsonResponse({ workspace: { id: created.id, name: created.name } }),
      ),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Workspace created."),
    );
    expect(refreshCount).toBe(2);
    expect(activeWorkspace.selectedWorkspace?.id).toBe(created.id);
  });

  it("allows a new form intent while a cancelled request remains unresolved", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    const input = () => screen.getByRole("textbox", { name: "Name" });
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    fireEvent.change(input(), { target: { value: "Cancelled intent" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const oldBody = JSON.parse(posts()[0].body ?? "null");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
    fireEvent.change(input(), { target: { value: "Replacement intent" } });
    submit();
    await waitFor(() => expect(posts()).toHaveLength(2));
    const replacementBody = JSON.parse(posts()[1].body ?? "null");
    expect(replacementBody.operationId).not.toBe(oldBody.operationId);

    await act(async () =>
      posts()[0].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000004",
            name: "Cancelled intent",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Create workspace",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    posts()[1].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");
  });

  it("lets a ready replacement actor submit before the old actor request settles", async () => {
    const requests = mockFetch();
    const notify = vi.fn();
    const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Summary workspace name" },
          version: 1,
        }),
      ),
    );
    const posts = () => requests.filter((request) => request.method === "POST");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Actor scoped workspace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const oldBody = JSON.parse(posts()[0].body ?? "null");

    publishWorkspace(view, notify, {
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: workspaceRow("workspace-b", "Actor B workspace"),
      workspaces: [workspaceRow("workspace-b", "Actor B workspace")],
    });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    const actorBBody = JSON.parse(posts()[1].body ?? "null");
    expect(actorBBody.operationId).not.toBe(oldBody.operationId);

    await act(async () =>
      posts()[0].resolve(
        jsonResponse({
          workspace: {
            id: "114aa128-0c49-42b4-a20d-000000000001",
            name: "Actor scoped workspace",
          },
        }),
      ),
    );
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
    expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Create workspace",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    posts()[1].reject(new TypeError("Failed to fetch"));
    await screen.findByRole("alert");
  });
});

it("recovers the exact lost workspace creation after a full remount without another grant intent", async () => {
  const requests = mockFetch(),
    notify = vi.fn();
  const posts = () => requests.filter((r) => r.method === "POST");
  const first = render(<IdentityWorkspaces notify={notify} initialCreating />);
  await act(async () =>
    requests[0].resolve(
      jsonResponse({
        workspace: { name: "Summary workspace name" },
        version: 1,
      }),
    ),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "  Café workspace  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  const original = JSON.parse(posts()[0].body ?? "null");
  const durable = new Map([
    [
      original.operationId,
      { id: "114aa128-0c49-42b4-a20d-000000000006", name: original.name },
    ],
  ]);
  await act(async () => posts()[0].reject(Error("Response lost")));
  await screen.findByRole("alert");
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Café workspace");
  first.unmount();
  render(<IdentityWorkspaces notify={notify} initialCreating />);
  await screen.findByText(/Earlier workspace creation is unresolved/);
  expect(posts()).toHaveLength(1);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Cafe\u0301 workspace" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Retry earlier workspace creation" }),
  );
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1].body).toBe(posts()[0].body);
  expect(durable.has(JSON.parse(posts()[1].body ?? "null").operationId)).toBe(
    true,
  );
  expect(durable.size).toBe(1);
});

const creationStoreKey = (session = "session-a", actor = "actor-a") =>
  `identity.workspace-create.v1:${JSON.stringify([actor, session])}`;
async function creationFixture() {
  const requests = mockFetch(),
    notify = vi.fn();
  const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
  await act(async () =>
    requests[0].resolve(
      jsonResponse({
        workspace: { name: "Summary workspace name" },
        version: 1,
      }),
    ),
  );
  const posts = () => requests.filter((r) => r.method === "POST");
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Private creation" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  return { requests, notify, view, posts };
}
it("retains the original operation when creation replies with an invalid workspace ID", async () => {
  const f = await creationFixture();
  const initial = f.posts()[0].body;
  await act(async () =>
    f.posts()[0].resolve(
      jsonResponse({
        workspace: { id: "invalid", name: "Private creation" },
      }),
    ),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The workspace creation response could not be verified. Retry the exact request.",
  );
  expect(activeWorkspace.refresh).not.toHaveBeenCalled();
  expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
  expect(
    JSON.parse(sessionStorage.getItem(creationStoreKey()) ?? "null"),
  ).not.toHaveProperty("acknowledgedWorkspaceId");
  f.view.unmount();
  render(<IdentityWorkspaces notify={f.notify} initialCreating />);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Private creation" },
  });
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry earlier workspace creation",
    }),
  );
  await waitFor(() => expect(f.posts()).toHaveLength(2));
  expect(f.posts()[1].body).toBe(initial);
  await act(async () => f.posts()[1].reject(Error("Keep pending")));
  expect(f.notify).not.toHaveBeenCalled();
});
it("rejects a different reconstructed name without sending a new operation", async () => {
  const f = await creationFixture();
  await act(async () => f.posts()[0].reject(Error("Reply lost")));
  f.view.unmount();
  render(<IdentityWorkspaces notify={f.notify} initialCreating />);
  await screen.findByText(/Earlier workspace creation is unresolved/);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Different name" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Retry earlier workspace creation" }),
  );
  await screen.findByText(/This name differs/);
  expect(f.posts()).toHaveLength(1);
});
it("requires deliberate separate-intent consent to retire malformed recovery and never creates on review", async () => {
  const requests = mockFetch();
  sessionStorage.setItem(creationStoreKey(), '{"operationId":"invalid"}');
  render(<IdentityWorkspaces notify={vi.fn()} initialCreating />);
  await screen.findByText(/recovery data is invalid/);
  expect(
    screen.getByRole("button", { name: "Create workspace" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("button", {
      name: "Start a separate workspace after review",
    }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I understand a separate creation/ }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Start a separate workspace after review",
    }),
  );
  expect(sessionStorage.getItem(creationStoreKey())).toBeNull();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
});
it("keeps a newer marker when an earlier separate-intent approval is superseded", async () => {
  mockFetch();
  sessionStorage.setItem(creationStoreKey(), '{"operationId":"old-invalid"}');
  render(<IdentityWorkspaces notify={vi.fn()} initialCreating />);
  await screen.findByText(/recovery data is invalid/);
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I understand a separate creation/ }),
  );
  const replacement = '{"operationId":"new-invalid"}';
  sessionStorage.setItem(creationStoreKey(), replacement);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Start a separate workspace after review",
    }),
  );
  await screen.findByText(/Recovery data changed/);
  expect(sessionStorage.getItem(creationStoreKey())).toBe(replacement);
  expect(
    screen.getByRole("button", { name: "Create workspace" }),
  ).toHaveProperty("disabled", true);
});
it("retains exact command and key after a transport timeout", async () => {
  const f = await creationFixture();
  await act(async () =>
    f.posts()[0].reject(new DOMException("Timed out", "TimeoutError")),
  );
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(f.posts()).toHaveLength(2));
  expect(f.posts()[1].body).toBe(f.posts()[0].body);
});
it("does not clear or select from an old completion after remount and a reviewed separate create", async () => {
  const f = await creationFixture();
  f.view.unmount();
  const old = f.posts()[0];
  render(<IdentityWorkspaces notify={f.notify} initialCreating />);
  await screen.findByText(/Earlier workspace creation is unresolved/);
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I understand a separate creation/ }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Start a separate workspace after review",
    }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Reviewed separate intent" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(f.posts()).toHaveLength(2));
  const current = sessionStorage.getItem(creationStoreKey());
  await act(async () =>
    old.resolve(
      jsonResponse({
        workspace: {
          id: "114aa128-0c49-42b4-a20d-000000000007",
          name: "Private creation",
        },
      }),
    ),
  );
  expect(sessionStorage.getItem(creationStoreKey())).toBe(current);
  expect(f.notify).not.toHaveBeenCalled();
  expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
});
it("keeps a previous session marker private and ignores its held command when the session changes", async () => {
  const f = await creationFixture(),
    original = sessionStorage.getItem(creationStoreKey());
  workspaceContext.auth = { ...workspaceContext.auth, sessionId: "session-b" };
  f.view.rerender(<IdentityWorkspaces notify={f.notify} initialCreating />);
  await act(async () =>
    f.posts()[0].resolve(
      jsonResponse({
        workspace: {
          id: "114aa128-0c49-42b4-a20d-000000000007",
          name: "Private creation",
        },
      }),
    ),
  );
  expect(
    screen.queryByText(/Earlier workspace creation is unresolved/),
  ).toBeNull();
  expect(sessionStorage.getItem(creationStoreKey())).toBe(original);
  expect(sessionStorage.getItem(creationStoreKey("session-b"))).toBeNull();
  expect(f.notify).not.toHaveBeenCalled();
  expect(f.posts()).toHaveLength(1);
});
it("discloses unavailable recovery storage and admits only an explicitly reviewed memory-only intent", async () => {
  const requests = mockFetch();
  const denied = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(() => {
      throw Error("Storage denied");
    });
  render(<IdentityWorkspaces notify={vi.fn()} initialCreating />);
  await screen.findByText(/recovery storage is unavailable/);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Memory-only intent" },
  });
  expect(
    screen.getByRole("button", { name: "Create workspace" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I understand a separate creation/ }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Start a separate workspace after review",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() =>
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1),
  );
  expect(
    screen.getByText(/Keep this page open for an exact retry/),
  ).toBeTruthy();
  denied.mockRestore();
});

it("recovers an acknowledged creation after refresh unmounts Settings and explicitly selects only a current membership", async () => {
  const requests = mockFetch(),
    notify = vi.fn();
  const created = {
    id: "114aa128-0c49-42b4-a20d-abec717a26ea",
    name: "Acknowledged",
  };
  const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
  activeWorkspace.refresh.mockImplementation(async () => {
    view.unmount();
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: created.name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() =>
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1),
  );
  await act(async () =>
    requests
      .find((r) => r.method === "POST")
      ?.resolve(jsonResponse({ workspace: created })),
  );
  expect(
    JSON.parse(sessionStorage.getItem(creationStoreKey()) ?? "null"),
  ).toHaveProperty("acknowledgedWorkspaceId", created.id);
  activeWorkspace = makeWorkspace();
  const next = render(<IdentityWorkspaces notify={notify} initialCreating />);
  await screen.findByText(/Earlier workspace creation is confirmed/);
  expect(
    screen.queryByRole("button", { name: "Select confirmed workspace" }),
  ).toBeNull();
  expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  activeWorkspace.refresh.mockImplementation(async () => {
    // Provider refresh collects all pages, including a creation beyond page one.
    activeWorkspace = {
      ...activeWorkspace,
      generation: 3,
      workspaces: [
        ...activeWorkspace.workspaces,
        workspaceRow(created.id, created.name),
      ],
    };
    next.rerender(<IdentityWorkspaces notify={notify} initialCreating />);
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh workspace membership" }),
  );
  const select = await screen.findByRole("button", {
    name: "Select confirmed workspace",
  });
  expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
  fireEvent.click(select);
  await waitFor(() =>
    expect(activeWorkspace.selectWorkspace).toHaveBeenCalledWith(created.id),
  );
  expect(sessionStorage.getItem(creationStoreKey())).toBeNull();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
});

it("keeps a newer operation when confirmed selection encounters changed recovery data", async () => {
  mockFetch();
  const id = "114aa128-0c49-42b4-a20d-abec717a26ea";
  const marker = {
    protocol: "identity.workspace-create.v1",
    operationId: crypto.randomUUID(),
    nameHash: "a".repeat(64),
    acknowledgedWorkspaceId: id,
  };
  sessionStorage.setItem(creationStoreKey(), JSON.stringify(marker));
  activeWorkspace = makeWorkspace({
    workspaces: [workspaceRow(id, "Confirmed")],
  });
  render(<IdentityWorkspaces notify={vi.fn()} />);
  const select = await screen.findByRole("button", {
    name: "Select confirmed workspace",
  });
  const newer = JSON.stringify({
    ...marker,
    operationId: crypto.randomUUID(),
    acknowledgedWorkspaceId: undefined,
  });
  sessionStorage.setItem(creationStoreKey(), newer);
  fireEvent.click(select);
  await screen.findByText(/Recovery data changed/);
  expect(sessionStorage.getItem(creationStoreKey())).toBe(newer);
  expect(activeWorkspace.selectWorkspace).not.toHaveBeenCalled();
});

it("discards a late fingerprint failure after actor replacement", async () => {
  const requests = mockFetch(),
    notify = vi.fn();
  let fail!: (cause: Error) => void;
  const digest = vi.spyOn(crypto.subtle, "digest").mockImplementation(
    () =>
      new Promise<ArrayBuffer>((_, reject) => {
        fail = reject;
      }),
  );
  const view = render(<IdentityWorkspaces notify={notify} initialCreating />);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Preparing" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(digest).toHaveBeenCalledOnce());
  publishWorkspace(view, notify, { actor: { id: "actor-b" }, generation: 3 });
  await act(async () => fail(Error("Old fingerprint failed")));
  expect(screen.queryByText("Old fingerprint failed")).toBeNull();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
});

describe("Workspace rename recovery", () => {
  it("retries an initial detail failure before enabling rename", async () => {
    const requests = mockFetch();
    render(<IdentityWorkspaces notify={vi.fn()} />);
    await act(async () => requests[0].resolve(jsonResponse(null, 500)));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry workspace details" }),
    );
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () =>
      requests[1].resolve(
        jsonResponse({ workspace: { name: "Current name" }, version: 4 }),
      ),
    );
    fireEvent.click(getRenameButton());
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Current name");
  });
  it.each([409, 500])(
    "retains failed-save edits and explicitly reloads/reviews after %s",
    async (status) => {
      const requests = mockFetch();
      render(<IdentityWorkspaces notify={vi.fn()} />);
      await act(async () =>
        requests[0].resolve(
          jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
        ),
      );
      fireEvent.click(getRenameButton());
      fireEvent.change(
        screen.getByRole("textbox", { name: "Workspace name" }),
        { target: { value: "My unsaved name" } },
      );
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(requests).toHaveLength(2));
      await act(async () => requests[1].resolve(jsonResponse(null, status)));
      expect(
        screen.getByRole("textbox", { name: "Workspace name" }),
      ).toHaveProperty("value", "My unsaved name");
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Reload current workspace name",
        }),
      );
      await waitFor(() => expect(requests).toHaveLength(3));
      await act(async () =>
        requests[2].resolve(
          jsonResponse({
            workspace: { name: "Another owner edit" },
            version: 8,
          }),
        ),
      );
      expect(
        screen.getByRole("textbox", { name: "Workspace name" }),
      ).toHaveProperty("value", "My unsaved name");
      expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
        "disabled",
        true,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: "Use current version for this draft",
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(requests).toHaveLength(4));
      expect(JSON.parse(requests[3].body ?? "null")).toEqual({
        name: "My unsaved name",
        version: 8,
      });
      await act(async () =>
        requests[3].resolve(
          jsonResponse({ workspace: { name: "My unsaved name" }, version: 9 }),
        ),
      );
    },
  );
  it("keeps the dirty editor through a failed reload and requires a new successful read before review", async () => {
    const requests = mockFetch();
    render(<IdentityWorkspaces notify={vi.fn()} />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
      ),
    );
    fireEvent.click(getRenameButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Staged" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => requests[1].resolve(jsonResponse(null, 409)));
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current workspace name" }),
    );
    await waitFor(() => expect(requests).toHaveLength(3));
    await act(async () => requests[2].resolve(jsonResponse(null, 500)));
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Staged");
    expect(
      screen.queryByRole("button", {
        name: "Use current version for this draft",
      }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current workspace name" }),
    );
    await waitFor(() => expect(requests).toHaveLength(4));
    await act(async () =>
      requests[3].resolve(
        jsonResponse({ workspace: { name: "Other" }, version: 8 }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(getRenameButton());
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Other");
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1);
  });
  it.each(["session", "role", "signout", "workspace"])(
    "does not apply a late save after %s departure and return",
    async (change) => {
      const requests = mockFetch(),
        notify = vi.fn(),
        view = render(<IdentityWorkspaces notify={notify} />);
      await act(async () =>
        requests[0].resolve(
          jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
        ),
      );
      fireEvent.click(getRenameButton());
      fireEvent.change(
        screen.getByRole("textbox", { name: "Workspace name" }),
        { target: { value: "Old intent" } },
      );
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(requests).toHaveLength(2));
      if (change === "session")
        workspaceContext.auth = {
          ...workspaceContext.auth,
          sessionId: "session-b",
        };
      else if (change === "role")
        activeWorkspace = makeWorkspace({
          generation: 2,
          selectedWorkspace: {
            ...workspaceRow("workspace-a", "Summary workspace name"),
            role: "member",
          },
        });
      else if (change === "signout")
        activeWorkspace = makeWorkspace({
          status: "signed_out",
          actor: null,
          selectedWorkspace: null,
          workspaces: [],
          generation: 2,
        });
      else
        activeWorkspace = makeWorkspace({
          generation: 2,
          selectedWorkspace: workspaceRow("workspace-b", "Other workspace"),
        });
      view.rerender(<IdentityWorkspaces notify={notify} />);
      workspaceContext.auth = {
        ...workspaceContext.auth,
        sessionId: "session-a",
      };
      activeWorkspace = makeWorkspace({ generation: 3 });
      view.rerender(<IdentityWorkspaces notify={notify} />);
      await act(async () =>
        requests[1].resolve(
          jsonResponse({
            workspace: { id: "workspace-a", name: "Old intent" },
            version: 8,
          }),
        ),
      );
      expect(notify).not.toHaveBeenCalled();
      expect(activeWorkspace.refresh).not.toHaveBeenCalled();
      expect(screen.queryByDisplayValue("Old intent")).toBeNull();
    },
  );
  it.each([" ", "a".repeat(81), "bad\u0000name"])(
    "blocks invalid rename %s without a PATCH",
    async (value) => {
      const requests = mockFetch();
      render(<IdentityWorkspaces notify={vi.fn()} />);
      await act(async () =>
        requests[0].resolve(
          jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
        ),
      );
      fireEvent.click(getRenameButton());
      fireEvent.change(
        screen.getByRole("textbox", { name: "Workspace name" }),
        { target: { value } },
      );
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
      expect(
        screen.getByRole("textbox", { name: "Workspace name" }),
      ).toHaveProperty("value", value);
    },
  );
  it("honors current read role loss without offering a rename", async () => {
    const requests = mockFetch();
    render(<IdentityWorkspaces notify={vi.fn()} />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({
          workspace: { name: "Initial", role: "member" },
          version: 7,
        }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });
  it("requires read and review after cancelling an unconfirmed save", async () => {
    const requests = mockFetch();
    render(<IdentityWorkspaces notify={vi.fn()} />);
    await act(async () =>
      requests[0].resolve(
        jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
      ),
    );
    fireEvent.click(getRenameButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Unconfirmed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => requests[1].reject(new Error("Lost response")));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(getRenameButton()).toHaveProperty("disabled", true);
    expect(
      screen.queryByRole("textbox", { name: "Workspace name" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Reload workspace details" }),
    );
    await waitFor(() => expect(requests).toHaveLength(3));
    await act(async () =>
      requests[2].resolve(
        jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
      ),
    );
    fireEvent.click(getRenameButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Reviewed different name" },
    });
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByText(/earlier save is unconfirmed and may still finish/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Use current version for this draft",
      }),
    );
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1);
  });
  it.each(["id", "missing id", "name", "version"])(
    "keeps an unverified %s acknowledgement unresolved",
    async (mismatch) => {
      const requests = mockFetch(),
        notify = vi.fn();
      render(<IdentityWorkspaces notify={notify} />);
      await act(async () =>
        requests[0].resolve(
          jsonResponse({ workspace: { name: "Initial" }, version: 7 }),
        ),
      );
      fireEvent.click(getRenameButton());
      fireEvent.change(
        screen.getByRole("textbox", { name: "Workspace name" }),
        { target: { value: "Target" } },
      );
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(requests).toHaveLength(2));
      await act(async () =>
        requests[1].resolve(
          jsonResponse({
            workspace: {
              id:
                mismatch === "missing id"
                  ? undefined
                  : mismatch === "id"
                    ? "workspace-b"
                    : "workspace-a",
              name: mismatch === "name" ? "Different" : "Target",
            },
            version: mismatch === "version" ? 9 : 8,
          }),
        ),
      );
      expect(
        screen.getByRole("textbox", { name: "Workspace name" }),
      ).toHaveProperty("value", "Target");
      expect(activeWorkspace.refresh).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
        "disabled",
        true,
      );
    },
  );
});
