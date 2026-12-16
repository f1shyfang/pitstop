// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityLanguage, IdentityNotifications } from "./settings";

const h = vi.hoisted(() => ({
  current: vi.fn(),
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.current(),
}));
vi.mock("@clerk/nextjs", () => ({
  SignInButton: () => null,
  useAuth: () => h.auth,
}));
type PreferenceIdentity = {
  actor: { id: string } | null;
  generation: number;
  selectedWorkspace: {
    id: string;
    name: string;
    role: "owner" | "member";
  } | null;
  status: "ready" | "signed_out";
  current: () => PreferenceIdentity;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};
let identity: PreferenceIdentity;
type Pending = {
  path: string;
  init?: RequestInit;
  resolve: (response: Response) => void;
  reject: (reason: unknown) => void;
};
let calls: Pending[];
function selectedWorkspace() {
  const selected = identity.selectedWorkspace;
  if (!selected) throw Error("A fixture workspace is required");
  return selected;
}
const snapshot = (
  workspaceVersion = 5,
  memberVersion = 7,
  language = "English",
) => ({
  workspace: {
    language,
    notificationEmailEnabled: true,
    failedPosts: true,
    disclosureReview: true,
    version: workspaceVersion,
  },
  member: {
    readyToReview: true,
    dailyDigest: true,
    urgentDecisions: true,
    unfinishedWork: false,
    usageCap: false,
    socialAccounts: true,
    version: memberVersion,
  },
});
const response = (value: unknown) =>
  new Response(JSON.stringify({ data: value }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const failure = (
  status = 409,
  code = "CONFLICT",
  message = "Preferences changed",
) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
const patches = () => calls.filter((call) => call.init?.method === "PATCH");
const body = (call: Pending) => JSON.parse(String(call.init?.body));
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  h.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  identity = {
    status: "ready",
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: { id: "workspace-a", name: "Alpha", role: "owner" },
    current: () => identity,
    clear: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
  };
  h.current.mockImplementation(() => identity);
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (path: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) =>
          calls.push({ path, init, resolve, reject }),
        ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function load(kind: "language" | "notifications") {
  const view = render(
    kind === "language" ? <IdentityLanguage /> : <IdentityNotifications />,
  );
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0].resolve(response(snapshot())));
  await screen.findByRole(kind === "language" ? "combobox" : "switch", {
    name: kind === "language" ? "Language" : "Daily digest",
  });
  return view;
}
it.each(["language", "notifications"] as const)(
  "retries an initial %s load error without writing a preference",
  async (kind) => {
    render(
      kind === "language" ? <IdentityLanguage /> : <IdentityNotifications />,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () =>
      calls[0].reject(Error("Preferences read unavailable")),
    );
    await screen.findAllByText(/Preferences read unavailable/);
    click("Retry loading preferences");
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1].resolve(response(snapshot())));
    await screen.findByRole(kind === "language" ? "combobox" : "switch", {
      name: kind === "language" ? "Language" : "Daily digest",
    });
    expect(patches()).toHaveLength(0);
  },
);
it.each(["language", "workspace", "personal"] as const)(
  "requires explicit CAS reload and deliberate %s retry using its new version",
  async (kind) => {
    await load(kind === "language" ? "language" : "notifications");
    const change = () =>
      kind === "language"
        ? fireEvent.change(screen.getByLabelText("Language"), {
            target: { value: "Spanish" },
          })
        : fireEvent.click(
            screen.getByRole("switch", {
              name: kind === "workspace" ? "Failed posts" : "Daily digest",
            }),
          );
    change();
    await waitFor(() => expect(patches()).toHaveLength(1));
    await act(async () => patches()[0].resolve(failure()));
    await screen.findAllByText(/Preferences changed/);
    change();
    expect(patches()).toHaveLength(1);
    click("Reload current preferences");
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => calls[2].resolve(response(snapshot(6, 8))));
    expect(patches()).toHaveLength(1);
    change();
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(body(patches()[1])).toEqual(
      kind === "language"
        ? { workspaceVersion: 6, language: "Spanish" }
        : kind === "workspace"
          ? { workspaceVersion: 6, failedPosts: false }
          : { memberVersion: 8, personal: { dailyDigest: false } },
    );
  },
);
it("admits only one notification PATCH while its current command is held", async () => {
  await load("notifications");
  act(() => {
    fireEvent.click(screen.getByRole("switch", { name: "Failed posts" }));
    fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
  });
  await waitFor(() => expect(patches().length).toBeGreaterThan(0));
  expect(patches()).toHaveLength(1);
});

it("reconciles a lost committed preference response without replaying it", async () => {
  await load("notifications");
  fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () => patches()[0].reject(Error("Response lost")));
  await screen.findByText("Response lost");
  expect(
    screen.getByText("Unconfirmed choice: Daily digest: false"),
  ).toBeTruthy();
  click("Reload current preferences");
  await waitFor(() => expect(calls).toHaveLength(3));
  const accepted = snapshot(5, 8);
  accepted.member.dailyDigest = false;
  await act(async () => calls[2].resolve(response(accepted)));
  expect(
    screen
      .getByRole("switch", { name: "Daily digest" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(screen.getByText("Previous choice: Daily digest: false")).toBeTruthy();
  expect(patches()).toHaveLength(1);
  fireEvent.click(screen.getByRole("switch", { name: "Urgent decisions" }));
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(body(patches()[1])).toEqual({
    memberVersion: 8,
    personal: { urgentDecisions: false },
  });
});
it("retains the intended language through failed reconciliation and permits only a deliberate change after successful reload", async () => {
  await load("language");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "Spanish" },
  });
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () => patches()[0].resolve(failure()));
  click("Reload current preferences");
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[2].reject(Error("Readback unavailable")));
  await screen.findByText("Readback unavailable");
  expect(screen.getByLabelText("Language")).toHaveProperty("disabled", true);
  expect(
    screen.getByText("Unconfirmed choice: Language: Spanish"),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "French" },
  });
  expect(patches()).toHaveLength(1);
  click("Reload current preferences");
  await waitFor(() => expect(calls).toHaveLength(4));
  await act(async () => calls[3].resolve(response(snapshot(6, 7, "German"))));
  expect(screen.getByLabelText("Language")).toHaveProperty("value", "German");
  expect(patches()).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "Spanish" },
  });
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(body(patches()[1])).toEqual({
    workspaceVersion: 6,
    language: "Spanish",
  });
});
it("keeps member personal choices and language available without exposing owner-only notification mutations", async () => {
  identity = {
    ...identity,
    selectedWorkspace: { ...selectedWorkspace(), role: "member" },
  };
  const view = await load("notifications");
  expect(screen.queryByRole("switch", { name: "Failed posts" })).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(body(patches()[0])).toEqual({
    memberVersion: 7,
    personal: { dailyDigest: false },
  });
  const next = snapshot(5, 8);
  next.member.dailyDigest = false;
  await act(async () => patches()[0].resolve(response(next)));
  view.unmount();
  const languageView = render(<IdentityLanguage />);
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[2].resolve(response(next)));
  fireEvent.change(await screen.findByLabelText("Language"), {
    target: { value: "French" },
  });
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(body(patches()[1])).toEqual({
    workspaceVersion: 5,
    language: "French",
  });
  languageView.unmount();
});
it("refuses a retained owner control immediately after authoritative role loss", async () => {
  const view = await load("notifications");
  const ownerControl = screen.getByRole("switch", { name: "Failed posts" });
  identity = {
    ...identity,
    selectedWorkspace: { ...selectedWorkspace(), role: "member" },
  };
  fireEvent.click(ownerControl);
  expect(patches()).toHaveLength(0);
  view.rerender(<IdentityNotifications />);
  expect(screen.queryByRole("switch", { name: "Failed posts" })).toBeNull();
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[1].resolve(response(snapshot())));
  expect(screen.queryByRole("switch", { name: "Failed posts" })).toBeNull();
});
it.each(["workspace", "actor", "generation", "session", "role"] as const)(
  "fences a late write/finalizer across %s replacement while a newer write is held",
  async (kind) => {
    const view = await load("notifications");
    fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    const oldWrite = patches()[0];
    if (kind === "session") h.auth = { ...h.auth, sessionId: "session-b" };
    else
      identity = {
        ...identity,
        ...(kind === "workspace"
          ? {
              selectedWorkspace: {
                ...selectedWorkspace(),
                id: "workspace-b",
              },
            }
          : kind === "actor"
            ? { actor: { id: "actor-b" } }
            : kind === "role"
              ? {
                  selectedWorkspace: {
                    ...selectedWorkspace(),
                    role: "member",
                  },
                }
              : { generation: 2 }),
      };
    view.rerender(<IdentityNotifications />);
    expect(screen.queryByRole("switch", { name: "Daily digest" })).toBeNull();
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => calls[2].resolve(response(snapshot(9, 12))));
    fireEvent.click(
      await screen.findByRole("switch", { name: "Daily digest" }),
    );
    await waitFor(() => expect(patches()).toHaveLength(2));
    const freshWrite = patches()[1];
    expect(body(freshWrite)).toEqual({
      memberVersion: 12,
      personal: { dailyDigest: false },
    });
    await act(async () => oldWrite.reject(Error("Old write failed")));
    expect(screen.queryByText("Old write failed")).toBeNull();
    expect(screen.getByText("Saving preference…")).toBeTruthy();
    expect(
      screen.getByRole("group", { name: "Notification preference controls" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("switch", { name: "Urgent decisions" }));
    expect(patches()).toHaveLength(2);
    const next = snapshot(9, 13);
    next.member.dailyDigest = false;
    await act(async () => freshWrite.resolve(response(next)));
    expect(
      screen
        .getByRole("switch", { name: "Daily digest" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  },
);
it("does not revive a failed explicit read after workspace replacement", async () => {
  const view = await load("language");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "Spanish" },
  });
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () => patches()[0].resolve(failure()));
  click("Reload current preferences");
  await waitFor(() => expect(calls).toHaveLength(3));
  const oldRead = calls[2];
  identity = {
    ...identity,
    generation: 2,
    selectedWorkspace: { ...selectedWorkspace(), id: "workspace-b" },
  };
  view.rerender(<IdentityLanguage />);
  await waitFor(() => expect(calls).toHaveLength(4));
  await act(async () => oldRead.resolve(response(snapshot(6, 8, "Spanish"))));
  expect(screen.queryByLabelText("Language")).toBeNull();
  await act(async () => calls[3].resolve(response(snapshot(3, 4, "Japanese"))));
  expect(await screen.findByLabelText("Language")).toHaveProperty(
    "value",
    "Japanese",
  );
  expect(screen.queryByText(/Previous choice/)).toBeNull();
});
it("does not read or write preferences while signed out", () => {
  identity = {
    ...identity,
    status: "signed_out",
    actor: null,
    selectedWorkspace: null,
  };
  h.auth = { ...h.auth, isSignedIn: false };
  render(<IdentityLanguage />);
  expect(calls).toHaveLength(0);
  expect(screen.queryByLabelText("Language")).toBeNull();
});
it("treats malformed successful replies as unresolved and never enables speculative writes", async () => {
  await load("language");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "Spanish" },
  });
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () =>
    patches()[0].resolve(response({ workspace: { version: 6 } })),
  );
  await screen.findByText(/saved preference response was incomplete/);
  expect(screen.getByLabelText("Language")).toHaveProperty("disabled", true);
  expect(patches()).toHaveLength(1);
});

it("supports Strict Mode replay without stranding its initial read", async () => {
  render(
    <StrictMode>
      <IdentityLanguage />
    </StrictMode>,
  );
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[0].resolve(response(snapshot(2, 3, "French"))));
  expect(screen.queryByLabelText("Language")).toBeNull();
  await act(async () => calls[1].resolve(response(snapshot(5, 7, "Spanish"))));
  expect(await screen.findByLabelText("Language")).toHaveProperty(
    "value",
    "Spanish",
  );
  expect(patches()).toHaveLength(0);
});
it("does not reload preferences on an unrelated same-scope render", async () => {
  const view = await load("language");
  view.rerender(<IdentityLanguage />);
  await act(async () => Promise.resolve());
  expect(calls).toHaveLength(1);
});
it("uses a confirmed mutation version for the next deliberate choice", async () => {
  await load("language");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "Spanish" },
  });
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () =>
    patches()[0].resolve(response(snapshot(6, 7, "Spanish"))),
  );
  expect(screen.getByLabelText("Language")).toHaveProperty("value", "Spanish");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "French" },
  });
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(body(patches()[1])).toEqual({
    workspaceVersion: 6,
    language: "French",
  });
});
it("blocks denied workspace writes until current values and permissions can be read again", async () => {
  const view = await load("notifications");
  fireEvent.click(screen.getByRole("switch", { name: "Failed posts" }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  await act(async () =>
    patches()[0].resolve(
      failure(403, "FORBIDDEN", "Workspace owner access required"),
    ),
  );
  await screen.findByText("Workspace owner access required");
  expect(identity.refresh).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("group", { name: "Notification preference controls" }),
  ).toHaveProperty("disabled", true);
  identity = {
    ...identity,
    selectedWorkspace: { ...selectedWorkspace(), role: "member" },
  };
  view.rerender(<IdentityNotifications />);
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[2].resolve(response(snapshot(6, 7))));
  expect(screen.queryByRole("switch", { name: "Failed posts" })).toBeNull();
  expect(patches()).toHaveLength(1);
});

it.each(["language", "notifications"] as const)(
  "requires fresh workspace authority for %s after personal preferences restart from version one",
  async (kind) => {
    identity = {
      ...identity,
      selectedWorkspace: { ...selectedWorkspace(), role: "member" },
    };
    const view = await load(kind);
    const change = () =>
      kind === "language"
        ? fireEvent.change(screen.getByLabelText("Language"), {
            target: { value: "Spanish" },
          })
        : fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
    change();
    await waitFor(() => expect(patches()).toHaveLength(1));
    const rejoined = snapshot(6, 1, "Spanish");
    if (kind === "language") {
      await act(async () => patches()[0].resolve(response(rejoined)));
    } else {
      await act(async () => patches()[0].resolve(failure()));
      click("Reload current preferences");
      await waitFor(() => expect(calls).toHaveLength(3));
      await act(async () => calls[2].resolve(response(rejoined)));
    }
    expect(identity.refresh).not.toHaveBeenCalled();
    const previousReads = calls.length;
    click("Refresh workspace");
    expect(identity.refresh).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(previousReads);
    identity = { ...identity, generation: identity.generation + 1 };
    view.rerender(
      kind === "language" ? <IdentityLanguage /> : <IdentityNotifications />,
    );
    await waitFor(() => expect(calls).toHaveLength(previousReads + 1));
    await act(async () => calls[previousReads].resolve(response(rejoined)));
    expect(patches()).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Refresh workspace" }),
    ).toBeNull();
    if (kind === "language") {
      expect(screen.getByLabelText("Language")).toHaveProperty(
        "value",
        "Spanish",
      );
      expect(screen.getByLabelText("Language")).toHaveProperty(
        "disabled",
        false,
      );
    } else {
      change();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(body(patches()[1])).toEqual({
        memberVersion: 1,
        personal: { dailyDigest: false },
      });
    }
  },
);
