// @vitest-environment jsdom
import {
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
  idempotencyKey: () => "10000000-0000-4000-8000-000000000001",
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
