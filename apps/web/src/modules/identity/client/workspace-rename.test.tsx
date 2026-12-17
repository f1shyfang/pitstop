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
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { WorkspaceRename } from "./workspace-rename";

const fixture = vi.hoisted(() => ({ session: "session-a", signedIn: true }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: fixture.signedIn,
    userId: "subject-a",
    sessionId: fixture.session,
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));
const workspace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
function reply(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(
      status < 400
        ? { data }
        : {
            error: {
              code: status === 409 ? "CONFLICT" : "INTERNAL_ERROR",
              message: "Controlled workspace failure.",
            },
          },
    ),
    { status, headers: { "Content-Type": "application/json" } },
  );
}
function Switch() {
  const state = useWorkspace();
  return (
    <button type="button" onClick={() => void state.selectWorkspace(other)}>
      Switch workspace
    </button>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  fixture.session = "session-a";
  fixture.signedIn = true;
  sessionStorage.clear();
});
function transport(mode = "normal") {
  let selected = workspace,
    version = 7,
    name = "Current workspace",
    reads = 0;
  let release: (r: Response) => void = () => {
    throw Error("No held rename");
  };
  const patches: RequestInit[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, "http://controlled.test").pathname;
      if (path === "/api/identity/bootstrap")
        return reply({
          actor: {
            id: "actor-a",
            displayName: "Actor",
            email: null,
            imageUrl: null,
            timezone: "UTC",
            region: null,
          },
          workspaces: [workspace, other].map((id) => ({
            id,
            name: id === workspace ? name : "Other workspace",
            role: "owner",
            joinedAt: "2026-01-01T00:00:00.000Z",
          })),
          selectedWorkspaceId: selected,
          preferenceVersion: 1,
          nextWorkspaceCursor: null,
        });
      if (path === "/api/identity/me/preferences") {
        selected = other;
        return reply({ preferences: { version: 2 } });
      }
      if (path.endsWith(`/workspaces/${other}`))
        return reply({
          workspace: { id: other, name: "Other workspace", role: "owner" },
          version: 1,
        });
      if (path.endsWith(`/workspaces/${workspace}`)) {
        if (init?.method === "PATCH") {
          patches.push(init);
          const input = JSON.parse(String(init.body));
          if (mode === "held")
            return new Promise<Response>((resolve) => {
              release = resolve;
            });
          name = input.name;
          version = input.version + 1;
          if (mode === "lost") throw Error("Controlled committed loss");
          return reply({
            workspace: { id: workspace, name, role: "owner" },
            version,
          });
        }
        reads++;
        if (mode === "initial failure" && reads === 1) return reply(null, 500);
        return reply({
          workspace: { id: workspace, name, role: "owner" },
          version,
        });
      }
      throw Error(`Unexpected controlled route ${path}`);
    }),
  );
  return { patches, release: (r: Response) => release(r) };
}
describe("Workspace rename actual provider", () => {
  it("recovers initial read, cancels local changes and saves/reloads the normalized current name", async () => {
    const f = transport("initial failure"),
      notify = vi.fn();
    render(
      <WorkspaceProvider>
        <WorkspaceRename notify={notify} />
      </WorkspaceProvider>,
    );
    const retry = await screen.findByRole("button", {
      name: "Retry workspace details",
    });
    await waitFor(() => expect(retry).toHaveProperty("disabled", false));
    fireEvent.click(retry);
    const rename = await screen.findByRole("button", { name: "Rename" });
    await waitFor(() => expect(rename).toHaveProperty("disabled", false));
    fireEvent.click(rename);
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Cancelled" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(f.patches).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Current workspace");
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "  Cafe\u0301 studio  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Workspace name saved."),
    );
    expect(JSON.parse(String(f.patches[0].body))).toEqual({
      name: "Café studio",
      version: 7,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Café studio");
  });
  it("keeps a lost acknowledged save uncertain and reviews matching current read without a second PATCH", async () => {
    const f = transport("lost"),
      notify = vi.fn();
    render(
      <WorkspaceProvider>
        <WorkspaceRename notify={notify} />
      </WorkspaceProvider>,
    );
    const button = await screen.findByRole("button", { name: "Rename" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Reload current workspace name",
      }),
    );
    await screen.findByText("Current saved name: Updated. Version 8.");
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("value", "Updated");
    fireEvent.click(
      screen.getByRole("button", { name: "Keep current workspace name" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Rename" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(f.patches).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  });
  it("freezes transport controls and discards a late acknowledgement after real workspace selection", async () => {
    const f = transport("held"),
      notify = vi.fn();
    render(
      <WorkspaceProvider>
        <Switch />
        <WorkspaceRename notify={notify} />
      </WorkspaceProvider>,
    );
    const button = await screen.findByRole("button", { name: "Rename" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Old workspace edit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(f.patches).toHaveLength(1));
    expect(
      screen.getByRole("textbox", { name: "Workspace name" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
    await screen.findByText("Other workspace");
    await act(async () =>
      f.release(
        reply({
          workspace: { id: workspace, name: "Old workspace edit" },
          version: 8,
        }),
      ),
    );
    expect(notify).not.toHaveBeenCalled();
    expect(screen.queryByText("Old workspace edit")).toBeNull();
  });
});
