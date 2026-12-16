// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { Settings } from "./settings";

const h = vi.hoisted(() => ({
  auth: {
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
    sessionId: "session-a",
  },
  fetch: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => h.auth,
  useClerk: () => ({ signOut: async () => {} }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/modules/identity/client/settings", () => ({
  IdentityAccount: () => null,
  IdentityLanguage: () => null,
  IdentityMembers: () => null,
  IdentityNotifications: () => null,
  IdentityWorkspaces: () => null,
}));
vi.mock("@/modules/advertising/presentation/paid-advertising-settings", () => ({
  PaidAdvertisingSettings: () => null,
}));
vi.mock("@/modules/provisioning/client/existing-account-setup", () => ({
  ExistingAccountSetup: () => null,
}));
vi.mock("./app", () => ({
  InfoRow: ({ title, children }: { title: string; children: ReactNode }) => (
    <div>
      {title}
      {children}
    </div>
  ),
  ThemeSwitch: () => null,
}));
const initial = {
  version: 1,
  people: "anyone",
  businessName: "sometimes",
  influencers: "often",
  captionStyle: "classic",
  textStyles: [],
  tiktokAiLabel: false,
  warmedAdLabel: false,
};
let stored = { ...initial };
let conflict = false;
let failRead = false;
let holdRead = false;
let holdWrite = false;
let loseWriteResponse = false;
let releaseWrite: ((value: Response) => void) | undefined;
let releaseRead: ((value: Response) => void) | undefined;
const calls: { method: string; path: string; body: string }[] = [];
const response = (data: unknown) =>
  new Response(
    JSON.stringify({ data, meta: { requestId: "preferences-test" } }),
    { headers: { "content-type": "application/json" } },
  );
const failure = (status: number) =>
  new Response(
    JSON.stringify({
      error: {
        code: status === 409 ? "VERSION_CONFLICT" : "PROVIDER_UNAVAILABLE",
        message:
          status === 409
            ? "Post preferences changed. Reload before saving."
            : "Preference read unavailable.",
      },
    }),
    { status },
  );
beforeEach(() => {
  stored = { ...initial };
  conflict = false;
  failRead = false;
  holdRead = false;
  holdWrite = false;
  loseWriteResponse = false;
  releaseWrite = undefined;
  releaseRead = undefined;
  calls.length = 0;
  h.auth = {
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
    sessionId: "session-a",
  };
  h.fetch
    .mockReset()
    .mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        const method = init.method ?? "GET";
        const body = String(init.body ?? "");
        calls.push({ path, method, body });
        if (path === "/api/identity/bootstrap")
          return response({
            actor: { id: "actor-a", timezone: "UTC" },
            workspaces: [
              {
                id: "workspace-a",
                name: "A",
                role: "member",
                joinedAt: "2026-01-01",
              },
              {
                id: "workspace-b",
                name: "B",
                role: "member",
                joinedAt: "2026-01-01",
              },
            ],
            selectedWorkspaceId: "workspace-a",
            preferenceVersion: 1,
            nextWorkspaceCursor: null,
          });
        if (path === "/api/identity/me/preferences")
          return response({ preferences: { version: 2 } });
        if (path.startsWith("/api/planning/preferences")) {
          if (method === "PATCH") {
            if (holdWrite) {
              holdWrite = false;
              return await new Promise<Response>((resolve) => {
                releaseWrite = resolve;
              });
            }
            const patch = JSON.parse(body);
            if (conflict) {
              conflict = false;
              stored = { ...stored, version: 2, people: "men" };
              return failure(409);
            }
            if (patch.expectedVersion !== stored.version) return failure(409);
            const { expectedVersion, ...values } = patch;
            stored = { ...stored, ...values, version: stored.version + 1 };
            if (loseWriteResponse) {
              loseWriteResponse = false;
              throw Error("Preference save response lost");
            }
            return response(stored);
          }
          if (holdRead) {
            holdRead = false;
            return await new Promise<Response>((resolve) => {
              releaseRead = resolve;
            });
          }
          if (failRead) {
            failRead = false;
            return failure(503);
          }
          return response(
            path.includes("workspace-b")
              ? { ...initial, version: 8, people: "men" }
              : stored,
          );
        }
        return response({});
      },
    );
  vi.stubGlobal("fetch", h.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function ScopeSwitch() {
  const w = useWorkspace();
  return (
    <>
      <button
        type="button"
        onClick={() => void w.selectWorkspace("workspace-b")}
      >
        Switch workspace
      </button>
      <button type="button" onClick={() => w.updatePreferenceVersion(42)}>
        Refresh context
      </button>
    </>
  );
}
function View({ path }: { path: string }) {
  return (
    <WorkspaceProvider>
      <ScopeSwitch />
      <Settings path={path} dark={false} setDark={vi.fn()} notify={vi.fn()} />
    </WorkspaceProvider>
  );
}
const writes = () =>
  calls.filter(
    (c) =>
      c.path.startsWith("/api/planning/preferences") && c.method === "PATCH",
  );
const edit = (labels: boolean) =>
  fireEvent.click(
    screen.getByRole(labels ? "switch" : "button", {
      name: labels ? "TikTok made with AI label" : "Women only",
    }),
  );
it.each([false, true])(
  "offers explicit read retry after unavailable preferences (labels %s)",
  async (labels) => {
    failRead = true;
    render(
      <View
        path={labels ? "/settings/post-labels" : "/settings/post-choices"}
      />,
    );
    await screen.findByText("Preference read unavailable.");
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved preferences" }),
    );
    await screen.findByRole(labels ? "switch" : "button", {
      name: labels ? "TikTok made with AI label" : "Women only",
    });
    expect(writes()).toHaveLength(0);
  },
);
it.each([false, true])(
  "retains a conflicted draft until explicit reload and uses fresh CAS only on deliberate edit (labels %s)",
  async (labels) => {
    render(
      <View
        path={labels ? "/settings/post-labels" : "/settings/post-choices"}
      />,
    );
    await screen.findByRole(labels ? "switch" : "button", {
      name: labels ? "TikTok made with AI label" : "Women only",
    });
    conflict = true;
    edit(labels);
    await screen.findByText("Post preferences changed. Reload before saving.");
    expect(
      screen
        .getByRole(labels ? "switch" : "button", {
          name: labels ? "TikTok made with AI label" : "Women only",
        })
        .getAttribute(labels ? "aria-checked" : "aria-pressed"),
    ).toBe("true");
    expect(writes()).toHaveLength(1);
    const before = calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved preferences" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Post preferences changed. Reload before saving."),
      ).toBeNull(),
    );
    expect(writes()).toHaveLength(1);
    expect(calls.slice(before).every((c) => c.method === "GET")).toBe(true);
    edit(labels);
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(JSON.parse(writes()[1].body).expectedVersion).toBe(2);
  },
);
it("does not restore an old explicit reload after switching workspace", async () => {
  const view = render(<View path="/settings/post-choices" />);
  await screen.findByRole("button", { name: "Women only" });
  conflict = true;
  edit(false);
  await screen.findByText("Post preferences changed. Reload before saving.");
  holdRead = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Reload saved preferences" }),
  );
  await waitFor(() => expect(releaseRead).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Men only" })
        .getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  await act(async () =>
    releaseRead?.(response({ ...initial, people: "women", version: 3 })),
  );
  expect(
    screen
      .getByRole("button", { name: "Men only" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(writes()).toHaveLength(1);
  view.unmount();
});

it("preserves conflicted choices on a same-scope real provider refresh", async () => {
  render(<View path="/settings/post-choices" />);
  await screen.findByRole("button", { name: "Women only" });
  conflict = true;
  edit(false);
  await screen.findByText("Post preferences changed. Reload before saving.");
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Refresh context" }));
  await act(async () => {});
  expect(
    screen
      .getByRole("button", { name: "Women only" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    screen.getByText("Post preferences changed. Reload before saving."),
  ).toBeTruthy();
  expect(calls).toHaveLength(before);
});
it("ignores a held explicit reload after the active Clerk session changes", async () => {
  const view = render(<View path="/settings/post-choices" />);
  await screen.findByRole("button", { name: "Women only" });
  conflict = true;
  edit(false);
  await screen.findByText("Post preferences changed. Reload before saving.");
  holdRead = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Reload saved preferences" }),
  );
  await waitFor(() => expect(releaseRead).toBeDefined());
  h.auth = { ...h.auth, sessionId: "session-b" };
  view.rerender(<View path="/settings/post-choices" />);
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Men only" })
        .getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  await act(async () =>
    releaseRead?.(response({ ...initial, version: 9, people: "women" })),
  );
  expect(
    screen
      .getByRole("button", { name: "Men only" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(writes()).toHaveLength(1);
});
it("loads preferences under Strict Mode effect replay", async () => {
  render(
    <StrictMode>
      <View path="/settings/post-choices" />
    </StrictMode>,
  );
  expect(
    await screen.findByRole("button", { name: "Women only" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["success", "conflict"] as const)(
  "preserves queued local choices after an earlier save returns %s",
  async (outcome) => {
    render(<View path="/settings/post-choices" />);
    await screen.findByRole("button", { name: "Women only" });
    holdWrite = true;
    edit(false);
    await waitFor(() => expect(releaseWrite).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Always" }));
    expect(
      screen
        .getByRole("button", { name: "Always" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    stored = {
      ...initial,
      version: 2,
      people: outcome === "success" ? "women" : "men",
    };
    await act(async () =>
      releaseWrite?.(outcome === "success" ? response(stored) : failure(409)),
    );
    if (outcome === "success") {
      await waitFor(() => expect(writes()).toHaveLength(2));
      expect(JSON.parse(writes()[1].body)).toMatchObject({
        expectedVersion: 2,
        businessName: "always",
      });
    } else {
      await screen.findByText(
        "Post preferences changed. Reload before saving.",
      );
      fireEvent.click(screen.getByRole("button", { name: "Men only" }));
      await act(async () => {});
      expect(writes()).toHaveLength(1);
      expect(
        screen
          .getByRole("button", { name: "Men only" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    }
    expect(
      screen
        .getByRole("button", { name: "Always" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  },
);
it.each([false, true])(
  "disables editing during an explicit reload and enables fresh edits after readback (labels %s)",
  async (labels) => {
    render(
      <View
        path={labels ? "/settings/post-labels" : "/settings/post-choices"}
      />,
    );
    const name = labels ? "TikTok made with AI label" : "Women only";
    await screen.findByRole(labels ? "switch" : "button", { name });
    conflict = true;
    edit(labels);
    await screen.findByText("Post preferences changed. Reload before saving.");
    holdRead = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved preferences" }),
    );
    await waitFor(() => expect(releaseRead).toBeDefined());
    const control = screen.getByRole(labels ? "switch" : "button", { name });
    expect(control.matches(":disabled")).toBe(true);
    const before = writes().length;
    edit(labels);
    expect(writes()).toHaveLength(before);
    await act(async () => releaseRead?.(response(stored)));
    expect(
      screen
        .getByRole(labels ? "switch" : "button", { name })
        .matches(":disabled"),
    ).toBe(false);
    edit(labels);
    await waitFor(() => expect(writes()).toHaveLength(before + 1));
    expect(JSON.parse(writes().at(-1)?.body ?? "{}").expectedVersion).toBe(
      stored.version - 1,
    );
  },
);
it("reloads authoritative values after an uncertain committed write and saves only the next deliberate edit", async () => {
  render(<View path="/settings/post-choices" />);
  await screen.findByRole("button", { name: "Women only" });
  loseWriteResponse = true;
  edit(false);
  await screen.findByText("Preference save response lost");
  expect(stored).toMatchObject({ version: 2, people: "women" });
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Always" }));
  expect(writes()).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Reload saved preferences" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Preference save response lost")).toBeNull(),
  );
  expect(
    screen
      .getByRole("button", { name: "Women only" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    screen
      .getAllByRole("button", { name: "Sometimes" })[0]
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Always" }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(writes()[1].body)).toEqual({
    expectedVersion: 2,
    businessName: "always",
  });
  expect(stored).toMatchObject({
    version: 3,
    people: "women",
    businessName: "always",
  });
});
it.each(["success", "conflict"] as const)(
  "ignores a held old-workspace write %s and cancels queued old edits",
  async (outcome) => {
    render(<View path="/settings/post-choices" />);
    await screen.findByRole("button", { name: "Women only" });
    holdWrite = true;
    edit(false);
    await waitFor(() => expect(releaseWrite).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Always" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Men only" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await act(async () =>
      releaseWrite?.(
        outcome === "success"
          ? response({ ...initial, version: 2, people: "women" })
          : failure(409),
      ),
    );
    expect(
      screen
        .getByRole("button", { name: "Men only" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getAllByRole("button", { name: "Sometimes" })[0]
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(writes()).toHaveLength(1);
  },
);
it("uses initial version zero for the first member edit", async () => {
  stored = { ...initial, version: 0 };
  render(<View path="/settings/post-labels" />);
  await screen.findByRole("switch", { name: "TikTok made with AI label" });
  expect(writes()).toHaveLength(0);
  edit(true);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0].body)).toEqual({
    expectedVersion: 0,
    tiktokAiLabel: true,
  });
  await waitFor(() =>
    expect(stored).toMatchObject({ version: 1, tiktokAiLabel: true }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});
