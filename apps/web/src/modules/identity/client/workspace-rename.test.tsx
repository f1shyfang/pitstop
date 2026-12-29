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
  const refresh = Promise.withResolvers<void>();
  let boot = 0;
  let joinedAt = "2026-01-01T00:00:00.000Z";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, "http://controlled.test").pathname;
      if (path === "/api/identity/bootstrap") {
        if (++boot > 1 && mode === "delayed confirmation")
          await refresh.promise;
        if (boot === 2 && mode === "unavailable")
          return new Response("<html>Unavailable</html>", { status: 503 });
        if (mode === "rejoined")
          joinedAt =
            boot === 2
              ? "2026-02-01T00:00:00.000Z"
              : "2026-01-01T00:00:00.000Z";
        if (boot === 2 && mode === "denied") return reply(null, 403);
        return reply({
          actor: {
            id: boot === 2 && mode === "actor" ? "actor-b" : "actor-a",
            displayName: "Actor",
            email: null,
            imageUrl: null,
            timezone: "UTC",
            region: null,
          },
          workspaces: [workspace, other].map((id) => ({
            id,
            name: id === workspace ? name : "Other workspace",
            role: boot === 2 && mode === "demoted" ? "member" : "owner",
            joinedAt,
          })),
          selectedWorkspaceId: selected,
          preferenceVersion: 1,
          nextWorkspaceCursor: null,
        });
      }
      if (path === "/api/identity/me/preferences") {
        selected = other;
        return reply({ preferences: { version: 2 } });
      }
      if (path.endsWith(`/workspaces/${other}`))
        return reply({
          workspace: {
            id: other,
            name: "Other workspace",
            role: "owner",
            joinedAt,
          },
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
          if (mode === "rejected") return reply(null, 409);
          if (
            mode === "unknown" ||
            mode === "inconsistent" ||
            mode === "rejoined during reload"
          )
            throw new Error("Lost request");
          name = input.name;
          version = input.version + 1;
          if (mode === "lost") throw Error("Controlled committed loss");
          return reply({
            workspace: {
              id: workspace,
              name,
              role: "owner",
              joinedAt: "2025-06-15T00:00:00.000Z",
            },
            version,
          });
        }
        reads++;
        if (mode === "initial failure" && reads === 3) await refresh.promise;
        if (mode === "rejoined during reload" && reads === 2)
          joinedAt = "2026-05-01T00:00:00.000Z";
        if (mode === "reload failure" && reads === 2) return reply(null, 503);
        if (mode === "inconsistent" && reads === 2) name = "Contradictory";
        if (mode === "stale" && reads === 2) version--;
        if (mode === "missing id" && reads === 2)
          return reply({ workspace: { name, role: "owner" }, version });
        if (mode === "initial failure" && reads === 1) return reply(null, 500);
        return reply({
          workspace: { id: workspace, name, role: "owner", joinedAt },
          version,
        });
      }
      throw Error(`Unexpected controlled route ${path}`);
    }),
  );
  return {
    patches,
    release: (r: Response) => release(r),
    reads: () => reads,
    bootstraps: () => boot,
    refresh: () => refresh.resolve(),
  };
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
    // Save acknowledgement precedes the refreshed editor's detail read.
    await waitFor(() => expect(f.reads()).toBe(3));
    expect(control("Rename")).toHaveProperty("disabled", true);
    await act(async () => f.refresh());
    await waitFor(() =>
      expect(control("Rename")).toHaveProperty("disabled", false),
    );
    fireEvent.click(control("Rename"));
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

function RoutedEditor({ notify }: { notify: (message: string) => void }) {
  const state = useWorkspace();
  if (state.status !== "ready" || !state.actor || !state.selectedWorkspace)
    return null;
  return (
    <WorkspaceRename
      key={
        state.actor.id +
        ":" +
        state.selectedWorkspace.id +
        ":" +
        state.generation
      }
      notify={notify}
    />
  );
}
const control = (name: string) => screen.getByRole("button", { name });
const input = () => screen.getByRole("textbox", { name: "Workspace name" });
async function mountedEdit(mode: string, edit = true) {
  const request = transport(mode),
    notify = vi.fn();
  const view = () => (
    <WorkspaceProvider>
      <RoutedEditor notify={notify} />
    </WorkspaceProvider>
  );
  const { rerender } = render(view());
  await waitFor(() =>
    expect(control("Rename")).toHaveProperty("disabled", false),
  );
  if (edit) {
    fireEvent.click(control("Rename"));
    fireEvent.change(input(), { target: { value: "Proposed" } });
    fireEvent.click(control("Save name"));
    await waitFor(() => expect(request.patches).toHaveLength(1));
  }
  return { ...request, notify, renderAgain: () => rerender(view()) };
}
const pending = () =>
  screen.queryByText(/earlier save is unconfirmed and may still finish/i);
describe("Workspace rename across actual generation changes", () => {
  it.each(["focus", "online"])(
    "keeps a lost rename visible after %s for the same owner",
    async (event) => {
      const f = await mountedEdit("unknown");
      await waitFor(() => expect(pending()).toBeTruthy());
      await act(async () => fireEvent(window, new Event(event)));
      await waitFor(() => expect(f.reads()).toBe(2));
      expect(pending()).toBeTruthy();
      expect(input()).toHaveProperty("value", "Proposed");
      expect(control("Save name")).toHaveProperty("disabled", true);
      expect(f.patches).toHaveLength(1);
      expect(sessionStorage.length).toBe(0);
    },
  );
  it("shows an unresolved outcome when a held save finishes after same-member reload", async () => {
    const f = await mountedEdit("held");
    await act(async () => fireEvent(window, new Event("focus")));
    await waitFor(() => expect(f.reads()).toBe(2));
    await act(async () =>
      f.release(
        reply({
          workspace: { id: workspace, name: "Proposed", role: "owner" },
          version: 8,
        }),
      ),
    );
    expect(f.notify).not.toHaveBeenCalled();
    expect(pending()).toBeTruthy();
    expect(f.patches).toHaveLength(1);
  });
  it("does not imply cancellation after an inconclusive read and Keep current", async () => {
    const f = await mountedEdit("unknown");
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Reload current workspace name",
      }),
    );
    await screen.findByText(
      "Current saved name: Current workspace. Version 7.",
    );
    fireEvent.change(input(), { target: { value: "Current workspace" } });
    fireEvent.click(control("Keep current workspace name"));
    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: "Workspace name" }),
      ).toBeNull(),
    );
    expect(pending()).toBeTruthy();
    expect(f.patches).toHaveLength(1);
  });
  it("requires a successful detail read after idle refresh fails", async () => {
    const f = await mountedEdit("reload failure", false);
    fireEvent.click(control("Reload workspace details"));
    await screen.findByRole("alert");
    expect(control("Rename")).toHaveProperty("disabled", true);
    expect(f.patches).toHaveLength(0);
    fireEvent.click(control("Reload workspace details"));
    await waitFor(() =>
      expect(control("Rename")).toHaveProperty("disabled", false),
    );
  });
  it.each(["inconsistent", "rejected"])(
    "refuses to adopt a %s revision",
    async (mode) => {
      const f = await mountedEdit(mode);
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Reload current workspace name",
        }),
      );
      await waitFor(() => expect(f.reads()).toBe(2));
      expect(
        screen.queryByRole("button", {
          name: "Use current version for this draft",
        }),
      ).toBeNull();
      expect(control("Save name")).toHaveProperty("disabled", true);
      expect(input()).toHaveProperty("value", "Proposed");
    },
  );
  it("delivers a confirmed name once after delayed owner refresh", async () => {
    const f = await mountedEdit("delayed confirmation");
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Workspace details" }),
      ).toBeNull(),
    );
    await act(async () => f.refresh());
    await screen.findByText("Proposed");
    expect(f.notify).toHaveBeenCalledWith("Workspace name saved.");
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(f.patches).toHaveLength(1);
  });
});

describe("Workspace rename scope recovery", () => {
  it("drops a pending draft when a detail read detects a rejoin before bootstrap", async () => {
    const f = await mountedEdit("rejoined during reload");
    await waitFor(() => expect(pending()).toBeTruthy());
    fireEvent.click(control("Reload current workspace name"));
    await waitFor(() => expect(f.bootstraps()).toBe(2));
    await waitFor(() =>
      expect(control("Rename")).toHaveProperty("disabled", false),
    );
    expect(f.reads()).toBe(3);
    expect(pending()).toBeNull();
    expect(screen.queryByDisplayValue("Proposed")).toBeNull();
    expect(screen.queryByText("Use current version for this draft")).toBeNull();
    fireEvent.click(control("Rename"));
    expect(input()).toHaveProperty("value", "Current workspace");
    expect(f.patches).toHaveLength(1);
    expect(f.notify).not.toHaveBeenCalled();
  });
  it.each(["actor", "denied", "demoted", "rejoined", "session"])(
    "retires the old draft after %s changes access",
    async (mode) => {
      const f = await mountedEdit(mode, false);
      fireEvent.click(control("Rename"));
      fireEvent.change(input(), { target: { value: "Private draft" } });
      if (mode === "session") {
        fixture.session = "session-b";
        await act(async () => f.renderAgain());
      } else await act(async () => fireEvent(window, new Event("focus")));
      expect(screen.queryByDisplayValue("Private draft")).toBeNull();
      if (mode === "session") {
        fixture.session = "session-a";
        await act(async () => f.renderAgain());
      } else await act(async () => fireEvent(window, new Event("online")));
      await waitFor(() =>
        expect(control("Rename")).toHaveProperty("disabled", false),
      );
      expect(screen.queryByDisplayValue("Private draft")).toBeNull();
      expect(f.patches).toHaveLength(0);
    },
  );
  it("hides the draft after a temporary bootstrap failure and offers review after recovery", async () => {
    const f = await mountedEdit("unavailable", false);
    fireEvent.click(control("Rename"));
    fireEvent.change(input(), { target: { value: "Local only" } });
    await act(async () => fireEvent(window, new Event("focus")));
    expect(screen.queryByDisplayValue("Local only")).toBeNull();
    await act(async () => fireEvent(window, new Event("online")));
    await screen.findByText(
      "Current saved name: Current workspace. Version 7.",
    );
    expect(input()).toHaveProperty("value", "Local only");
    expect(control("Save name")).toHaveProperty("disabled", true);
    fireEvent.click(control("Use current version for this draft"));
    expect(control("Save name")).toHaveProperty("disabled", false);
    expect(f.patches).toHaveLength(0);
  });
  it.each(["stale", "missing id"])(
    "refuses to enable rename after a %s read",
    async (mode) => {
      const f = await mountedEdit(mode, false);
      fireEvent.click(control("Reload workspace details"));
      await screen.findByRole("alert");
      expect(control("Rename")).toHaveProperty("disabled", true);
      expect(f.patches).toHaveLength(0);
    },
  );
});
