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
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { ExistingAccountSetup } from "@/modules/provisioning/client/existing-account-setup";
import { platformRequestRecoveryMs } from "./platform-request-memory";

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "user_same",
  sessionId: "session_A",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: async () => {} }),
}));
const primary = "78e172d1-d40a-462e-a817-f328960d2bc2",
  other = "e8556d7a-cf0c-466a-a0f3-a1095d5db68b";
const receipt = "aa502e61-acf3-4234-89cb-a17002639cc9";
const writes: string[] = [],
  notify = vi.fn();
let holdBootstrap = false,
  bootstrapReleases: (() => void)[] = [],
  currentRole = "member";
let boots = 0,
  selected = primary,
  reads = 0,
  held = false,
  release = () => {},
  requestMode = "lost";
const server = new Set<string>();
const ok = (data: unknown) =>
  Response.json({ data, meta: { requestId: "test" } });
const label = "Request a platform",
  retry = "Retry exact platform request";
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const details = () => screen.getByLabelText("What do you need?");
function Frame() {
  const current = useWorkspace();
  const [another, setAnother] = useState(false);
  const [remount, setRemount] = useState(0);
  return (
    <>
      <button type="button" onClick={() => current.updatePreferenceVersion(7)}>
        Advance preferences
      </button>
      <button type="button" onClick={() => void current.selectWorkspace(other)}>
        Switch other
      </button>
      <button
        type="button"
        onClick={() => void current.selectWorkspace(primary)}
      >
        Switch primary
      </button>
      <button type="button" onClick={() => setAnother(true)}>
        Open another setup
      </button>
      <button type="button" onClick={() => setRemount((value) => value + 1)}>
        Remount setup
      </button>
      <ExistingAccountSetup
        key={`${current.generation}:${remount}`}
        notify={notify}
      />
      {another && <ExistingAccountSetup notify={notify} />}
    </>
  );
}
const root = () => (
  <WorkspaceProvider>
    <Frame />
  </WorkspaceProvider>
);
beforeEach(() => {
  holdBootstrap = false;
  bootstrapReleases = [];
  currentRole = "member";
  auth.sessionId = "session_A";
  auth.isSignedIn = true;
  writes.length = 0;
  reads = 0;
  boots = 0;
  selected = primary;
  notify.mockReset();
  held = false;
  requestMode = "lost";
  server.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap") {
        boots++;
        if (holdBootstrap && boots > 1)
          await new Promise<void>((resolve) => bootstrapReleases.push(resolve));
        return ok({
          actor: {
            id: "bfcef770-1e4f-4fd4-ad82-a883b51b6fff",
            displayName: "Member",
            email: "member@example.test",
            timezone: "UTC",
          },
          workspaces: [primary, other].map((id) => ({
            id,
            name: id,
            role: currentRole,
            joinedAt: "2026-01-01",
          })),
          selectedWorkspaceId: selected,
          nextWorkspaceCursor: null,
          preferenceVersion: 1,
        });
      }
      if (path === "/api/identity/me/preferences" && init?.method === "PATCH") {
        selected = JSON.parse(String(init.body)).selectedWorkspaceId;
        return ok({ preferences: { version: 2 } });
      }
      if (path.endsWith("/accounts"))
        return ok({ items: [], nextCursor: null });
      if (path.endsWith("/requests")) {
        if (init?.method !== "POST") {
          reads++;
          return ok({
            items:
              server.size && path.includes(primary)
                ? [
                    {
                      platform: "other",
                      id: receipt,
                      createdAt: "2026-12-10T12:00:00.000Z",
                      sent: false,
                    },
                  ]
                : [],
          });
        }
        const body = String(init.body),
          key = JSON.parse(body).commandKey;
        writes.push(body);
        server.add(key);
        if (writes.length === 1) {
          if (held)
            await new Promise<void>((done) => {
              release = done;
            });
          if (requestMode === "lost")
            throw Error("connection lost after persistence");
          if (requestMode === "malformed")
            return ok({
              saved: true,
              sent: false,
              id: receipt,
              commandKey: other,
            });
        }
        return ok({ saved: true, sent: false, id: receipt, commandKey: key });
      }
      throw Error(`unexpected ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function start() {
  const view = render(root());
  await screen.findByRole("button", { name: label });
  expect(reads).toBe(0);
  await press(label);
  fireEvent.change(screen.getByLabelText("Platform name"), {
    target: { value: " Other Site " },
  });
  fireEvent.change(details(), { target: { value: "  Member note 🎬  " } });
  await press("Save request");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0])).toEqual({
    commandKey: expect.any(String),
    platform: "other",
    otherName: "Other Site",
    details: "Member note 🎬",
  });
  return view;
}
it.each([
  "preferences",
  "focus",
  "online",
  "hold focus",
  "hold online",
  "malformed",
])("maintains one exact intent for current author after %s", async (mode) => {
  held = mode.startsWith("hold");
  if (mode === "malformed") requestMode = "malformed";
  await start();
  if (!held) await screen.findByRole("button", { name: retry });
  if (mode === "preferences") await press("Advance preferences");
  else if (mode === "malformed") {
    await press(label);
    await press(label);
  } else {
    await act(async () => {
      window.dispatchEvent(
        new Event(mode.endsWith("online") ? "online" : "focus"),
      );
    });
    await screen.findByRole("button", { name: label });
    expect(boots).toBe(2);
    if (held) await act(async () => release());
    if (!screen.queryByLabelText("What do you need?")) await press(label);
  }
  expect(writes).toHaveLength(1);
  const recovered = !!screen.queryByRole("button", { name: retry });
  if (recovered) await press(retry);
  else {
    fireEvent.change(screen.getByLabelText("Platform name"), {
      target: { value: "Other Site" },
    });
    fireEvent.change(details(), { target: { value: "Member note 🎬" } });
    await press("Save request");
  }
  expect({
    recovered,
    unique: server.size,
    identical: writes[1] === writes[0],
  }).toEqual({ recovered: true, unique: 1, identical: true });
  expect(notify).toHaveBeenCalledWith(
    "Platform request saved. Nothing was sent.",
  );
});
it.each(["workspace", "session"])(
  "drops stale reply and explicit intent on %s change",
  async (mode) => {
    held = true;
    requestMode = "allowed";
    const view = await start();
    if (mode === "workspace") {
      selected = other;
      await act(async () => window.dispatchEvent(new Event("focus")));
    } else {
      auth.sessionId = "session_B";
      view.rerender(root());
    }
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: label });
    await act(async () => release());
    await press(label);
    expect(screen.queryByRole("button", { name: retry })).toBeNull();
    expect(details()).toHaveProperty("value", "");
    expect(notify).not.toHaveBeenCalled();
    expect(writes).toHaveLength(1);
  },
);

it("reports unproven continuity after overlapping held focus and online bootstraps", async () => {
  await start();
  await screen.findByRole("button", { name: retry });
  holdBootstrap = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(bootstrapReleases).toHaveLength(1));
  await act(async () => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(bootstrapReleases).toHaveLength(2));
  await act(async () => {
    bootstrapReleases[0]();
    bootstrapReleases[1]();
  });
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(screen.getByText(/could not be restored safely/)).toBeTruthy();
  expect(writes).toHaveLength(1);
  expect(details()).toHaveProperty("value", "");
});
it("does not revive a command on genuine workspace departure and return", async () => {
  await start();
  await screen.findByRole("button", { name: retry });
  await press("Switch other");
  await screen.findByRole("button", { name: label });
  await press("Switch primary");
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(details()).toHaveProperty("value", "");
  expect(writes).toHaveLength(1);
});
it("does not revive a command after role departure and return", async () => {
  await start();
  await screen.findByRole("button", { name: retry });
  currentRole = "owner";
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("button", { name: label });
  currentRole = "member";
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(details()).toHaveProperty("value", "");
  expect(writes).toHaveLength(1);
});
it("does not transfer an active request to a second setup instance", async () => {
  await start();
  await screen.findByRole("button", { name: retry });
  await press("Open another setup");
  const toggles = screen.getAllByRole("button", { name: label });
  await act(async () => fireEvent.click(toggles[1]));
  const forms = screen.getAllByRole("region", { name: "Platform request" });
  expect(within(forms[1]).queryByRole("button", { name: retry })).toBeNull();
  expect(within(forms[1]).getByLabelText("What do you need?")).toHaveProperty(
    "value",
    "",
  );
  expect(writes).toHaveLength(1);
});
it("does not transfer an intent to an ordinary same-generation replacement", async () => {
  await start();
  await screen.findByRole("button", { name: retry });
  await press("Remount setup");
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(details()).toHaveProperty("value", "");
  expect(writes).toHaveLength(1);
});
it("does not transfer an intent into a different provider instance", async () => {
  const view = await start();
  await screen.findByRole("button", { name: retry });
  view.unmount();
  render(root());
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(details()).toHaveProperty("value", "");
  expect(writes).toHaveLength(1);
});
it.each(["read", "click"])(
  "checks recovery expiry on actual %s",
  async (mode) => {
    await start();
    await screen.findByRole("button", { name: retry });
    vi.spyOn(Date, "now").mockReturnValue(
      Date.now() + platformRequestRecoveryMs + 1,
    );
    if (mode === "read") {
      await act(async () => window.dispatchEvent(new Event("focus")));
      await screen.findByRole("button", { name: label });
      await press(label);
    } else await press(retry);
    expect(
      screen.getByText(/Recovery for .*platform request expired/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: retry })).toBeNull();
    expect(writes).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  },
);

it("does not revive a request when an earlier session returns", async () => {
  const view = await start();
  await screen.findByRole("button", { name: retry });
  auth.sessionId = "session_B";
  view.rerender(root());
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByRole("button", { name: label });
  auth.sessionId = "session_A";
  view.rerender(root());
  await waitFor(() => expect(boots).toBe(3));
  await screen.findByRole("button", { name: label });
  await press(label);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
  expect(details()).toHaveProperty("value", "");
  expect(writes).toHaveLength(1);
});
it("ignores the original held reply after a recovered exact retry succeeds", async () => {
  held = true;
  requestMode = "allowed";
  await start();
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("button", { name: label });
  await press(label);
  await press(retry);
  await screen.findByText("Platform request saved. Nothing was sent.");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toBe(writes[0]);
  expect(notify).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(notify).toHaveBeenCalledTimes(1);
  expect(server.size).toBe(1);
  expect(screen.queryByRole("button", { name: retry })).toBeNull();
});

it.each(["expiry", "overlap", "expired retry"])(
  "keeps a safe notice through an extra refresh after %s",
  async (reason) => {
    await start();
    await screen.findByRole("button", { name: retry });
    if (reason === "overlap") {
      holdBootstrap = true;
      await act(async () => window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(bootstrapReleases).toHaveLength(1));
      await act(async () => window.dispatchEvent(new Event("online")));
      await waitFor(() => expect(bootstrapReleases).toHaveLength(2));
      holdBootstrap = false;
      await act(async () => {
        bootstrapReleases[0]();
        bootstrapReleases[1]();
      });
    } else {
      vi.spyOn(Date, "now").mockReturnValue(
        Date.now() + platformRequestRecoveryMs + 1,
      );
      if (reason === "expired retry") await press(retry);
      await act(async () => window.dispatchEvent(new Event("online")));
    }
    await screen.findByRole("button", { name: label });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: label });
    expect(screen.getByText(/outcome remains unknown/)).toBeTruthy();
    await press(label);
    expect(screen.getByText(/outcome remains unknown/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: retry })).toBeNull();
    expect(details()).toHaveProperty("value", "");
    expect(writes).toHaveLength(1);
    currentRole = "owner";
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: label });
    expect(screen.queryByText(/outcome remains unknown/)).toBeNull();
  },
);
