// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  request: vi.fn(),
  currentRole: "owner" as "owner" | "member",
  workspace: {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: {
      id: "workspace-1",
      role: "owner" as "owner" | "member",
    },
    generation: 1,
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href }, children),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    ...state.workspace,
    current: () => ({
      ...state.workspace,
      selectedWorkspace: {
        ...state.workspace.selectedWorkspace,
        role: state.currentRole,
      },
    }),
  }),
}));
vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => crypto.randomUUID(),
  usePlanningFetch: () => state.request,
  usePlanningWorkspace: () => ({
    workspaceId: state.workspace.selectedWorkspace.id,
    generation: state.workspace.generation,
  }),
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
  InfoRow: ({
    title,
    children,
  }: {
    title: string;
    children: React.ReactNode;
  }) => React.createElement("div", null, title, children),
  ThemeSwitch: () => null,
}));

import { Settings } from "./settings";

beforeEach(() => {
  state.workspace.status = "ready";
  state.workspace.actor.id = "actor-1";
  state.workspace.selectedWorkspace.id = "workspace-1";
  state.workspace.generation = 1;
  state.request.mockReset();
  state.workspace.selectedWorkspace.role = "owner";
  state.currentRole = "owner";
  state.request.mockImplementation(async (_path, init) =>
    init?.method === "PATCH"
      ? { place: "youtube", enabled: false, dailyLimit: 2, version: 2 }
      : {
          items: [
            { place: "youtube", enabled: true, dailyLimit: 2, version: 1 },
          ],
        },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const view = () =>
  render(
    <Settings
      path="/settings/agent"
      dark={false}
      setDark={vi.fn()}
      notify={vi.fn()}
    />,
  );
describe("Settings relay policy owner controls", () => {
  it("lets members inspect persisted policy while withholding mutation controls", async () => {
    state.workspace.selectedWorkspace.role = "member";
    state.currentRole = "member";
    view();
    await screen.findByText("Approval policy enabled");
    expect(screen.queryByRole("switch")).toBeNull();
    for (const input of screen.getAllByRole("spinbutton"))
      expect((input as HTMLInputElement).disabled).toBe(true);
    expect(
      state.request.mock.calls.every((call) => call[1]?.method !== "PATCH"),
    ).toBe(true);
  });
  it("retains owner disable and blocks a stale owner click after authoritative role loss", async () => {
    view();
    const button = await screen.findByRole("switch", {
      name: "Enable YouTube policy",
    });
    await screen.findByText("Approval policy enabled");
    fireEvent.click(button);
    await waitFor(() =>
      expect(state.request).toHaveBeenCalledWith(
        "/api/planning/relay-policies/youtube",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    state.request.mockClear();
    state.currentRole = "member";
    fireEvent.click(button);
    expect(state.request).not.toHaveBeenCalled();
  });
});

const accountId = "10000000-0000-4000-8000-000000000099",
  accountVersion = "a".repeat(64);
function installPolicy(enabled: boolean) {
  let row = { place: "youtube", enabled, dailyLimit: 2, version: 1 };
  const receipts = new Map<string, typeof row>();
  state.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("relay-policy-accounts"))
      return {
        items: [
          {
            id: accountId,
            label: "Current YouTube channel",
            version: accountVersion,
            place: "youtube",
          },
        ],
        unavailablePlaces: [],
      };
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      const old = receipts.get(key);
      if (old) return old;
      if (body.expectedVersion !== row.version)
        throw Object.assign(new Error("Changed"), { status: 409 });
      row = {
        place: path.split("/").at(-1) ?? "youtube",
        enabled: body.enabled,
        dailyLimit: body.dailyLimit,
        version: row.version + 1,
      };
      receipts.set(key, { ...row });
      return row;
    }
    return { items: [row] };
  });
  return {
    row: () => row,
    change: (next: typeof row) => {
      row = next;
    },
  };
}
it("requires an explicit compatible account before enabling a place preference", async () => {
  installPolicy(false);
  view();
  const toggle = await screen.findByRole("switch", {
    name: "Enable YouTube policy",
  });
  await waitFor(() =>
    expect(
      state.request.mock.calls.some(([path]) =>
        path.endsWith("relay-policies"),
      ),
    ).toBe(true),
  );
  fireEvent.click(toggle);
  expect(
    state.request.mock.calls.filter(([, init]) => init?.method === "PATCH"),
  ).toHaveLength(0);
});
it("binds enabled limit changes to the exact deliberately selected account version", async () => {
  installPolicy(true);
  view();
  const picker = await screen.findByLabelText("Compatible account for YouTube");
  await screen.findByRole("option", { name: "Current YouTube channel" });
  fireEvent.change(picker, {
    target: { value: JSON.stringify([accountId, accountVersion]) },
  });
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "3" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save YouTube limit" }));
  await waitFor(() =>
    expect(
      state.request.mock.calls.filter(([, init]) => init?.method === "PATCH"),
    ).toHaveLength(1),
  );
  const patch = state.request.mock.calls.find(
    ([, init]) => init?.method === "PATCH",
  );
  expect(JSON.parse(String(patch?.[1].body))).toEqual({
    expectedVersion: 1,
    enabled: true,
    dailyLimit: 3,
    account: { id: accountId, version: accountVersion },
  });
});

const patches = () =>
  state.request.mock.calls.filter(([, init]) => init?.method === "PATCH");
const click = async (name: string) =>
  act(async () =>
    fireEvent.click(
      screen.getByRole(name.startsWith("Enable ") ? "switch" : "button", {
        name,
      }),
    ),
  );
async function choose() {
  await screen.findByRole("option", { name: "Current YouTube channel" });
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, accountVersion]) },
  });
}
function intercept(match: (path: string, init: RequestInit) => boolean) {
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let yes: ((data: unknown) => void) | undefined,
    no: ((error: unknown) => void) | undefined,
    count = 0;
  state.request.mockImplementation((path: string, init: RequestInit = {}) =>
    match(path, init) && !count++
      ? new Promise((resolve, reject) => {
          yes = resolve;
          no = reject;
        })
      : original(path, init),
  );
  return {
    resolve: async (data: unknown) => act(async () => yes?.(data)),
    reject: async (error: unknown) => act(async () => no?.(error)),
    count: () => count,
  };
}
it("preserves member inspection without reading owner account options", async () => {
  state.workspace.selectedWorkspace.role = "member";
  state.currentRole = "member";
  installPolicy(true);
  view();
  await screen.findByText("Approval policy enabled");
  expect(
    state.request.mock.calls.some(([path]) =>
      path.endsWith("relay-policy-accounts"),
    ),
  ).toBe(false);
  expect(screen.queryByLabelText("Compatible account for YouTube")).toBeNull();
});
it("disables independently when compatible account lookup fails", async () => {
  installPolicy(true);
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  state.request.mockImplementation((path: string, init: RequestInit = {}) =>
    path.endsWith("relay-policy-accounts")
      ? Promise.reject(new Error("Producer unavailable"))
      : original(path, init),
  );
  view();
  await screen.findByText(/Compatible accounts are unavailable/);
  await screen.findByText("Approval policy enabled");
  await click("Enable YouTube policy");
  await screen.findByText(/YouTube policy save recorded/);
  expect(JSON.parse(String(patches()[0][1].body))).toEqual({
    expectedVersion: 1,
    enabled: false,
    dailyLimit: 2,
  });
});
it("keeps initial writes closed while the saved policy list is held", async () => {
  installPolicy(false);
  const held = intercept((path) => path.endsWith("relay-policies"));
  view();
  await choose();
  expect(
    screen.getByRole("switch", { name: "Enable YouTube policy" }),
  ).toHaveProperty("disabled", true);
  await click("Enable YouTube policy");
  expect(patches()).toHaveLength(0);
  await held.resolve({
    items: [{ place: "youtube", enabled: false, dailyLimit: 2, version: 1 }],
  });
  expect(
    screen.getByRole("switch", { name: "Enable YouTube policy" }),
  ).toHaveProperty("disabled", false);
});
it("keeps unsupported modes disabled while retaining their independent disable", async () => {
  const h = installPolicy(true);
  h.change({ ...h.row(), place: "linkedin" });
  view();
  await screen.findByText("Approval policy enabled");
  expect(
    screen.getByRole("switch", { name: "Enable TikTok (inbox) policy" }),
  ).toHaveProperty("disabled", true);
  await click("Enable LinkedIn policy");
  await screen.findByText(/LinkedIn policy save recorded/);
  expect(JSON.parse(String(patches()[0][1].body))).toEqual({
    expectedVersion: 1,
    enabled: false,
    dailyLimit: 2,
  });
});
it.each(["0", "11", "1.5", "-1", ""])(
  "stages invalid limit %j without any write",
  async (value) => {
    installPolicy(true);
    view();
    await choose();
    fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
      target: { value },
    });
    expect(
      screen.getByRole("button", { name: "Save YouTube limit" }),
    ).toHaveProperty("disabled", true);
    expect(patches()).toHaveLength(0);
  },
);
it("stages ten as one complete explicit save rather than saving partial typing", async () => {
  installPolicy(true);
  view();
  await choose();
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "10" },
  });
  expect(patches()).toHaveLength(0);
  await click("Save YouTube limit");
  await screen.findByText(/YouTube policy save recorded/);
  expect(JSON.parse(String(patches()[0][1].body)).dailyLimit).toBe(10);
});
it("retains exact account, key and body after a lost committed response", async () => {
  installPolicy(false);
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let lost = false;
  state.request.mockImplementation(
    async (path: string, init: RequestInit = {}) => {
      const result = await original(path, init);
      if (init.method === "PATCH" && !lost) {
        lost = true;
        throw new TypeError("Lost reply");
      }
      return result;
    },
  );
  view();
  await choose();
  await click("Enable YouTube policy");
  await screen.findByRole("button", { name: "Retry exact policy save" });
  expect(patches()).toHaveLength(1);
  await click("Reload compatible accounts");
  await choose();
  await click("Retry exact policy save");
  await screen.findByText(/YouTube policy save recorded/);
  expect(patches()).toHaveLength(2);
  expect(patches()[1][1].body).toBe(patches()[0][1].body);
  expect(patches()[1][1].headers).toEqual(patches()[0][1].headers);
});
it("reports a historic replay separately from a newer current opposing preference", async () => {
  const h = installPolicy(false);
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let lost = false;
  state.request.mockImplementation(
    async (path: string, init: RequestInit = {}) => {
      const result = await original(path, init);
      if (init.method === "PATCH" && !lost) {
        lost = true;
        throw new TypeError("Lost reply");
      }
      return result;
    },
  );
  view();
  await choose();
  await click("Enable YouTube policy");
  await screen.findByRole("button", { name: "Retry exact policy save" });
  h.change({ ...h.row(), enabled: false, version: 3 });
  await click("Retry exact policy save");
  await screen.findByText(/current preference changed again at version 3/);
  expect(
    screen
      .getByRole("switch", { name: "Enable YouTube policy" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(patches()[1][1].body).toBe(patches()[0][1].body);
});
it("uses only reads after an ACK whose current readback failed", async () => {
  installPolicy(false);
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let ack = false,
    fail = true;
  state.request.mockImplementation(
    async (path: string, init: RequestInit = {}) => {
      if (path.endsWith("relay-policies") && ack && fail)
        throw Error("Read offline");
      const result = await original(path, init);
      if (init.method === "PATCH") ack = true;
      return result;
    },
  );
  view();
  await choose();
  await click("Enable YouTube policy");
  await screen.findByText(/Current preference readback is still required/);
  expect(patches()).toHaveLength(1);
  fail = false;
  await click("Reload saved policies");
  await screen.findByText(/YouTube policy save recorded/);
  expect(patches()).toHaveLength(1);
});
it.each(["place", "enabled", "dailyLimit", "version"])(
  "rejects an unusable save receipt %s",
  async (field) => {
    installPolicy(false);
    const original = state.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    state.request.mockImplementation(
      async (path: string, init: RequestInit = {}) => {
        const result = await original(path, init);
        return init.method === "PATCH"
          ? {
              ...result,
              [field]:
                field === "place"
                  ? "instagram"
                  : field === "enabled"
                    ? false
                    : field === "dailyLimit"
                      ? 10
                      : 99,
            }
          : result;
      },
    );
    view();
    await choose();
    await click("Enable YouTube policy");
    await screen.findByRole("button", { name: "Retry exact policy save" });
    expect(screen.getByText(/policy save outcome is unknown/)).toBeTruthy();
    expect(screen.queryByText(/YouTube policy save recorded/)).toBeNull();
  },
);
it("requires exact conflict readback and a fresh account pick before a new enabled save", async () => {
  const h = installPolicy(true);
  view();
  await choose();
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "3" },
  });
  h.change({ ...h.row(), dailyLimit: 5, version: 2 });
  await click("Save YouTube limit");
  await screen.findByText(/policy save was refused/);
  expect(
    screen.getByRole("button", { name: "Review current YouTube preference" }),
  ).toHaveProperty("disabled", true);
  await click("Reload saved policies");
  await click("Review current YouTube preference");
  expect(screen.getByLabelText("Daily limit for YouTube")).toHaveProperty(
    "value",
    "3",
  );
  expect(
    screen.getByRole("button", { name: "Save YouTube limit" }),
  ).toHaveProperty("disabled", true);
  await click("Reload compatible accounts");
  await choose();
  await click("Save YouTube limit");
  await screen.findByText(/YouTube policy save recorded/);
  expect(JSON.parse(String(patches()[1][1].body))).toMatchObject({
    expectedVersion: 2,
    dailyLimit: 3,
    account: { id: accountId, version: accountVersion },
  });
  expect(patches()[1][1].headers).not.toEqual(patches()[0][1].headers);
});
it("requires review when refreshing a newer saved limit without discarding staged input", async () => {
  const h = installPolicy(true);
  view();
  await choose();
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "3" },
  });
  h.change({ ...h.row(), dailyLimit: 5, version: 2 });
  await click("Reload saved policies");
  expect(screen.getByLabelText("Daily limit for YouTube")).toHaveProperty(
    "value",
    "3",
  );
  expect(
    screen.getByRole("button", { name: "Save YouTube limit" }),
  ).toHaveProperty("disabled", true);
  await click("Keep staged YouTube limit at version 2");
  expect(patches()).toHaveLength(0);
  expect(
    screen.getByRole("button", { name: "Save YouTube limit" }),
  ).toHaveProperty("disabled", true);
  await choose();
  await click("Save YouTube limit");
  await screen.findByText(/YouTube policy save recorded/);
  expect(JSON.parse(String(patches()[0][1].body)).expectedVersion).toBe(2);
});
it.each(["workspace", "actor", "role"])(
  "ignores a held saved preference read after %s changes",
  async (change) => {
    installPolicy(false);
    const held = intercept((path) => path.endsWith("relay-policies"));
    const v = view();
    if (change === "workspace")
      state.workspace.selectedWorkspace.id = "workspace-2";
    if (change === "actor") state.workspace.actor.id = "actor-2";
    if (change === "role") {
      state.workspace.selectedWorkspace.role = "member";
      state.currentRole = "member";
    }
    state.workspace.generation++;
    v.rerender(
      <Settings
        path="/settings/agent"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    await held.resolve({
      items: [{ place: "youtube", enabled: true, dailyLimit: 9, version: 99 }],
    });
    expect(screen.queryByText("Saved daily limit 9 · version 99.")).toBeNull();
    expect(patches()).toHaveLength(0);
  },
);
it("serializes duplicate mutations and never sends a newly selected account in an older command", async () => {
  installPolicy(false);
  view();
  await choose();
  const held = intercept((_path, init) => init.method === "PATCH");
  await act(async () => {
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable YouTube policy" }),
    );
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable YouTube policy" }),
    );
  });
  expect(patches()).toHaveLength(1);
  expect(
    screen.getByLabelText("Compatible account for YouTube"),
  ).toHaveProperty("disabled", true);
  await held.resolve({
    place: "youtube",
    enabled: true,
    dailyLimit: 2,
    version: 2,
  });
  await screen.findByText(/Current preference readback is still required/);
  expect(patches()).toHaveLength(1);
});

it.each(["workspace", "actor", "role"])(
  "ignores a held write receipt after %s replacement",
  async (change) => {
    installPolicy(false);
    const v = view();
    await choose();
    const held = intercept((_path, init) => init.method === "PATCH");
    await click("Enable YouTube policy");
    expect(patches()).toHaveLength(1);
    if (change === "workspace")
      state.workspace.selectedWorkspace.id = "workspace-2";
    if (change === "actor") state.workspace.actor.id = "actor-2";
    if (change === "role") {
      state.workspace.selectedWorkspace.role = "member";
      state.currentRole = "member";
    }
    state.workspace.generation++;
    v.rerender(
      <Settings
        path="/settings/agent"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    await held.resolve({
      place: "youtube",
      enabled: true,
      dailyLimit: 2,
      version: 2,
    });
    expect(screen.queryByText(/YouTube policy save recorded/)).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Policy save recovery" }),
    ).toBeNull();
    expect(patches()).toHaveLength(1);
  },
);
it("drops private account options returned after owner role loss", async () => {
  installPolicy(false);
  const held = intercept((path) => path.endsWith("relay-policy-accounts"));
  const v = view();
  await screen.findByRole("switch", { name: "Enable YouTube policy" });
  state.workspace.selectedWorkspace.role = "member";
  state.currentRole = "member";
  state.workspace.generation++;
  v.rerender(
    <Settings
      path="/settings/agent"
      dark={false}
      setDark={vi.fn()}
      notify={vi.fn()}
    />,
  );
  await held.resolve({
    items: [
      {
        id: accountId,
        label: "Private old owner channel",
        version: accountVersion,
        place: "youtube",
      },
    ],
    unavailablePlaces: [],
  });
  expect(screen.queryByText("Private old owner channel")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
});
it("keeps the latest explicit account catalogue read and its selected exact version", async () => {
  installPolicy(false);
  const held = intercept((path) => path.endsWith("relay-policy-accounts"));
  view();
  await screen.findByRole("button", { name: "Reload compatible accounts" });
  await click("Reload compatible accounts");
  await choose();
  await held.resolve({
    items: [
      {
        id: accountId,
        label: "Old catalogue channel",
        version: "b".repeat(64),
        place: "youtube",
      },
    ],
    unavailablePlaces: [],
  });
  expect(screen.queryByText("Old catalogue channel")).toBeNull();
  await click("Enable YouTube policy");
  await screen.findByText(/YouTube policy save recorded/);
  expect(JSON.parse(String(patches()[0][1].body)).account).toEqual({
    id: accountId,
    version: accountVersion,
  });
});
it("does not let a pre-ACK policy read replace the required fresh read", async () => {
  const h = installPolicy(false);
  view();
  await choose();
  const write = intercept((_path, init) => init.method === "PATCH");
  await click("Enable YouTube policy");
  const read = intercept((path) => path.endsWith("relay-policies"));
  await click("Reload saved policies");
  h.change({ ...h.row(), enabled: true, version: 2 });
  await write.resolve(h.row());
  await screen.findByText(/YouTube policy save recorded/);
  await read.resolve({
    items: [{ place: "youtube", enabled: false, dailyLimit: 2, version: 1 }],
  });
  expect(
    screen
      .getByRole("switch", { name: "Enable YouTube policy" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByText("Saved daily limit 2 · version 2.")).toBeTruthy();
});
it("rejects a missing observed version-zero row instead of claiming a new default", async () => {
  const h = installPolicy(true);
  h.change({ ...h.row(), version: 0 });
  view();
  await screen.findByText("Approval policy enabled");
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  state.request.mockImplementation((path: string, init: RequestInit = {}) =>
    path.endsWith("relay-policies")
      ? Promise.resolve({ items: [] })
      : original(path, init),
  );
  await click("Reload saved policies");
  await screen.findByText(/Saved preferences could not be verified/);
  expect(
    screen.getByRole("switch", { name: "Enable YouTube policy" }),
  ).toHaveProperty("disabled", true);
  expect(patches()).toHaveLength(0);
});
it("never treats an unavailable place as a usable account selection", async () => {
  installPolicy(false);
  const original = state.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  state.request.mockImplementation(
    async (path: string, init: RequestInit = {}) =>
      path.endsWith("relay-policy-accounts")
        ? {
            items: [
              {
                id: accountId,
                label: "Listed channel",
                version: accountVersion,
                place: "youtube",
              },
            ],
            unavailablePlaces: ["youtube"],
          }
        : original(path, init),
  );
  view();
  await screen.findByRole("option", { name: "Listed channel" });
  expect(
    screen.getByLabelText("Compatible account for YouTube"),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("switch", { name: "Enable YouTube policy" }),
  ).toHaveProperty("disabled", true);
  expect(patches()).toHaveLength(0);
});
