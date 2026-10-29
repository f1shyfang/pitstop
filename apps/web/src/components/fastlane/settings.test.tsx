// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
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
  InfoRow: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  ThemeSwitch: () => null,
}));
vi.mock("./ui", () => ({
  Button: ({ children, href }: { children: React.ReactNode; href?: string }) =>
    href
      ? React.createElement("a", { href }, children)
      : React.createElement("button", { type: "button" }, children),
  Icon: () => null,
  Modal: () => null,
  PageHeader: ({ title }: { title: string }) =>
    React.createElement("h1", null, title),
  Pills: () => null,
  Toggle: () => null,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MVP settings deferrals", () => {
  it("omits deferred settings from navigation", () => {
    const keys = settingsGroups.flatMap((group) =>
      group.items.map((item) => item[2]),
    );
    expect(keys).toContain("account");
    expect(keys).toContain("workspaces");
    expect(keys).not.toContain("members");
    expect(keys).not.toContain("activity");
    expect(keys).not.toContain("billing");
    expect(keys).not.toContain("api");
  });

  it.each(["members", "activity", "billing", "api"])(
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
});
