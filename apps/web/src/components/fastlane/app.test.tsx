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
import Slowlane from "./app";

const fixture = vi.hoisted(() => {
  const planningCalls: string[] = [];
  const planningFetch = vi.fn(async (path: string) => {
    planningCalls.push(path);
    if (path === "/api/planning/objective")
      return { text: "Grow thoughtfully" };
    if (path === "/api/planning/threads") return { items: [] };
    if (path === "/api/planning/review-queue") return { items: [] };
    if (path === "/api/planning/threads/thread-1")
      return { id: "thread-1", title: "Thread one", version: 1 };
    if (path === "/api/planning/threads/thread-1/messages")
      return {
        items: [
          {
            id: "message-1",
            sequence: 1,
            role: "assistant",
            text: "Working",
            intent: "general",
            requestId: "request-1",
            requestState: "running",
          },
        ],
        nextBeforeSequence: null,
      };
    return {};
  });
  return {
    path: "/home",
    state: {
      status: "ready" as "ready" | "loading" | "signed_out" | "error",
      actor: {
        id: "actor-1",
        displayName: "Ari Account",
        email: "ari@example.test",
      } as { id: string; displayName: string; email: string } | null,
      workspaces: [{ id: "workspace-1", name: "Studio", role: "owner" }],
      selectedWorkspace: {
        id: "workspace-1",
        name: "Studio",
        role: "owner",
      } as { id: string; name: string; role: string } | null,
      generation: 1,
      selectWorkspace: vi.fn(async () => undefined),
      refresh: vi.fn(async () => undefined),
      clear: vi.fn(),
      signOut: () => fixture.signOut(),
      current: () => fixture.state,
    },
    planningCalls,
    planningFetch,
    signOut: vi.fn(async () => undefined),
  };
});

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ signOut: fixture.signOut }),
  useUser: () => ({ user: null, isLoaded: true }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement("a", { href, ...props }, children),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => fixture.path,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.state,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => "test-key",
  usePlanningWorkspace: () => ({ generation: fixture.state.generation }),
  usePlanningFetch: () => fixture.planningFetch,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", () => ({ Settings: () => <div>Settings content</div> }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

afterEach(() => {
  cleanup();
  fixture.path = "/home";
  fixture.state.status = "ready";
  fixture.state.actor = {
    id: "actor-1",
    displayName: "Ari Account",
    email: "ari@example.test",
  };
  fixture.state.workspaces = [
    { id: "workspace-1", name: "Studio", role: "owner" },
  ];
  fixture.state.selectedWorkspace = {
    id: "workspace-1",
    name: "Studio",
    role: "owner",
  };
  fixture.state.generation = 1;
  fixture.planningCalls.splice(0);
  fixture.planningFetch.mockClear();
  vi.clearAllMocks();
});

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

describe("MVP shell", () => {
  it("removes Billing and referral sales UI while keeping account, workspace and pilot copy", () => {
    render(<Slowlane />);
    expect(screen.getByText("FREE pilot")).toBeTruthy();
    expect(screen.getByText("Usage is not available here yet.")).toBeTruthy();
    expect(screen.queryByText(/billing/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /refer/i })).toBeNull();
    expect(screen.queryByText("Growth")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /Studio/ }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Analytics")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /pick a plan/i })).toBeNull();
  });

  it("keeps no-workspace account controls and offers workspace creation without invitation guidance", () => {
    fixture.state.selectedWorkspace = null;
    fixture.state.workspaces = [];
    render(<Slowlane />);
    expect(
      screen.getByRole("heading", { name: "Choose a workspace" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Create a workspace" })
        .getAttribute("href"),
    ).toBe("/settings/workspaces");
    expect(
      screen.getByRole("link", { name: "Account" }).getAttribute("href"),
    ).toBe("/settings/account");
    expect(screen.queryByText(/invitation/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ari Account/ }));
    expect(screen.getByRole("link", { name: /Settings/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(fixture.signOut).toHaveBeenCalledTimes(1);
  });

  it("keeps Home composer and Thread cancellation while omitting the expired-plan notice", async () => {
    const home = render(<Slowlane />);
    expect(screen.getByRole("heading", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message Relay" })).toBeTruthy();
    expect(screen.queryByText("Plan ended.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Pick a plan" })).toBeNull();
    home.unmount();

    fixture.path = "/home/planning/thread-1";
    render(<Slowlane />);
    await screen.findByText("Working");
    expect(screen.getByRole("textbox", { name: "Message Relay" })).toBeTruthy();
    expect(screen.queryByText("Plan ended.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
    await waitFor(() =>
      expect(fixture.planningCalls).toContain(
        "/api/planning/requests/request-1/cancel",
      ),
    );
    expect(screen.queryByRole("link", { name: "Pick a plan" })).toBeNull();
    expect(
      fixture.planningCalls.some((path) => /billing|checkout/i.test(path)),
    ).toBe(false);
  });
});
