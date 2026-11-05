// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settingsGroups } from "./data";
import { Settings } from "./settings";

const boundaries = vi.hoisted(() => ({
  workspaceApi: vi.fn(),
  members: vi.fn(),
  activity: vi.fn(),
  accountPreferences: vi.fn(),
  billing: vi.fn(),
  apiEntitlement: vi.fn(),
  existingAccountSetup: vi.fn(),
  paidAdvertising: vi.fn(),
  workspace: {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1" },
    generation: 1,
  },
  authoritative: null as null | {
    status: string;
    actor: { id: string } | null;
    selectedWorkspace: { id: string } | null;
    generation: number;
  },
}));

const workspaceCurrent = () => boundaries.authoritative ?? boundaries.workspace;

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...boundaries.workspace, current: workspaceCurrent }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href }, children),
}));

vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: boundaries.workspaceApi,
}));

vi.mock("@/modules/identity/client/settings", () => ({
  IdentityAccount: () => React.createElement("div", null, "safe account"),
  IdentityLanguage: () => null,
  IdentityNotifications: () => null,
  IdentityWorkspaces: () => null,
  IdentityMembers: boundaries.members,
  IdentityActivity: boundaries.activity,
  IdentityProfilePreferences: boundaries.accountPreferences,
}));

vi.mock("@/modules/billing/client/BillingSettings", () => ({
  BillingSettings: boundaries.billing,
}));
vi.mock("@/modules/billing/client/ApiEntitlement", () => ({
  ApiEntitlementPanel: boundaries.apiEntitlement,
}));
vi.mock("@/modules/advertising/presentation/paid-advertising-settings", () => ({
  PaidAdvertisingSettings: boundaries.paidAdvertising,
}));
vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: vi.fn(),
  usePlanningFetch: vi.fn(),
  usePlanningWorkspace: vi.fn(),
}));
vi.mock("@/modules/provisioning/client/existing-account-setup", () => ({
  ExistingAccountSetup: () => {
    boundaries.existingAccountSetup();
    return React.createElement("div", null, "existing account setup");
  },
}));
vi.mock("./app", () => ({
  InfoRow: ({
    title,
    description,
    children,
  }: {
    title: string;
    description: string;
    children: React.ReactNode;
  }) => React.createElement("div", null, title, description, children),
  ThemeSwitch: () => null,
}));
afterEach(() => {
  cleanup();
  boundaries.workspace.status = "ready";
  boundaries.workspace.actor = { id: "actor-1" };
  boundaries.workspace.selectedWorkspace = { id: "workspace-1" };
  boundaries.workspace.generation = 1;
  boundaries.authoritative = null;
  vi.clearAllMocks();
});

describe("MVP settings", () => {
  it("omits deferred settings from navigation", () => {
    const keys = settingsGroups.flatMap((group) =>
      group.items.map((item) => item[2]),
    );
    expect(keys).toContain("account");
    expect(keys).toContain("workspaces");
    expect(keys).toContain("members");
    expect(keys).not.toContain("activity");
    expect(keys).not.toContain("billing");
    expect(keys).not.toContain("api");
  });

  it.each(["activity", "billing", "api"])(
    "renders a static %s notice without mounting deferred data hooks",
    (slug) => {
      render(
        <Settings
          path={`/settings/${slug}`}
          dark={false}
          setDark={vi.fn()}
          notify={vi.fn()}
        />,
      );

      expect(
        screen.getByText("This feature is unavailable during the pilot."),
      ).not.toBeNull();
      expect(boundaries.workspaceApi).not.toHaveBeenCalled();
      expect(boundaries.members).not.toHaveBeenCalled();
      expect(boundaries.activity).not.toHaveBeenCalled();
      expect(boundaries.billing).not.toHaveBeenCalled();
      expect(boundaries.apiEntitlement).not.toHaveBeenCalled();
    },
  );

  it("mounts the real workspace member controls on the Members settings page", () => {
    render(
      <Settings
        path="/settings/members"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );

    expect(boundaries.members.mock.calls[0]?.[0]).toEqual({
      notify: expect.any(Function),
    });
    expect(
      screen.queryByText("This feature is unavailable during the pilot."),
    ).toBeNull();
  });

  it("keeps Account to actor display and sign-out while deferring administration", () => {
    render(
      <Settings
        path="/settings/account"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );

    expect(screen.getByText("safe account")).not.toBeNull();
    expect(screen.getByText("Account administration")).not.toBeNull();
    expect(boundaries.accountPreferences).not.toHaveBeenCalled();
  });

  it("routes the canonical and legacy account setup bookmarks to one consumer", () => {
    expect(
      settingsGroups.flatMap((group) => group.items).map((item) => item[2]),
    ).toContain("account-setup");
    for (const slug of ["account-setup", "warmed-accounts", "warmed"]) {
      boundaries.existingAccountSetup.mockClear();
      const view = render(
        <Settings
          path={`/settings/${slug}`}
          dark={false}
          setDark={vi.fn()}
          notify={vi.fn()}
        />,
      );
      expect(
        screen.getByRole("heading", { name: "Account setup" }),
      ).not.toBeNull();
      expect(screen.getByText("existing account setup")).not.toBeNull();
      expect(boundaries.existingAccountSetup).toHaveBeenCalledTimes(1);
      view.unmount();
    }
    expect(boundaries.workspaceApi).not.toHaveBeenCalled();
  });

  it("keeps integrations on the canonical social setup and preserves ad settings", () => {
    render(
      <Settings
        path="/settings/integrations"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(screen.getByText("existing account setup")).not.toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Open ad account settings ›" })
        .getAttribute("href"),
    ).toBe("/settings/integrations/ad-account");
    expect(boundaries.existingAccountSetup).toHaveBeenCalledTimes(1);
    cleanup();

    render(
      <Settings
        path="/settings/integrations/ad-account"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(boundaries.paidAdvertising).toHaveBeenCalledTimes(1);
    expect(boundaries.existingAccountSetup).toHaveBeenCalledTimes(1);
  });

  it("runs a static five-step tour with real navigation links and modal keyboard behavior", () => {
    render(
      <Settings
        path="/settings"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain(
      "A short, static guide to five workspace sections.",
    );
    expect(screen.queryByText(/led by Relay/i)).toBeNull();
    const replay = screen.getByRole("button", { name: "Replay the tour" });
    replay.focus();
    fireEvent.click(replay);
    expect(
      screen.getByRole("dialog", { name: "Tour of Slowlane · 1 of 5" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close" }),
    );
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Next" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(replay);

    fireEvent.click(replay);
    expect(screen.getByRole("heading", { name: "Home" })).toBeTruthy();
    const expected = [
      ["Strategy", "/strategy"],
      ["Studio", "/studio"],
      ["Radar", "/radar"],
      ["Brand", "/brand"],
    ];
    for (const [title, href] of expected) {
      const next = screen.getByRole("button", { name: "Next" });
      fireEvent.click(next);
      expect(screen.getByRole("heading", { name: title })).toBeTruthy();
      expect(
        screen.getByRole("link", { name: "Open page" }).getAttribute("href"),
      ).toBe(href);
    }
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(replay);
    expect(
      screen.getByRole("dialog", { name: "Tour of Slowlane · 1 of 5" }),
    ).toBeTruthy();
    for (let step = 0; step < 4; step++)
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(replay);
    expect(
      screen.getByRole("dialog", { name: "Tour of Slowlane · 1 of 5" }),
    ).toBeTruthy();
  });

  it("hides and closes the tour immediately when path or authoritative workspace scope changes", () => {
    const view = render(
      <Settings
        path="/settings"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Replay the tour" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    view.rerender(
      <Settings
        path="/settings/account"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(
      <Settings
        path="/settings"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Replay the tour" }));
    boundaries.authoritative = {
      status: "ready",
      actor: { id: "actor-2" },
      selectedWorkspace: { id: "workspace-2" },
      generation: 2,
    };
    view.rerender(
      <Settings
        path="/settings"
        dark={false}
        setDark={vi.fn()}
        notify={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
