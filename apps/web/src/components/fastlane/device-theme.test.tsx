// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Pitstop from "./app";

const key = "fastlane:dark";
const fixture = vi.hoisted(() => ({
  path: "/home",
  state: {
    status: "ready",
    actor: { id: "actor", displayName: "Ari Account" },
    workspaces: [
      { id: "first", name: "Studio" },
      { id: "other", name: "Other" },
    ],
    selectedWorkspace: { id: "first", name: "Studio" },
    generation: 1,
    selectWorkspace: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
  },
  planningFetch: vi.fn(async (path: string) =>
    path === "/api/planning/objective"
      ? { text: "Make a short film" }
      : { items: [], nextCursor: null },
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => fixture.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: "theme-session",
    userId: fixture.state.actor.id,
  }),
  useUser: () => ({ isLoaded: true, user: null }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...fixture.state, current: () => fixture.state }),
}));
vi.mock("@/modules/planning/client/api", () => ({
  usePlanningFetch: () => fixture.planningFetch,
  usePlanningWorkspace: () => ({ generation: fixture.state.generation }),
}));
vi.mock("@/modules/billing/client/PilotUsage", () => ({
  PilotAccountStatus: () => null,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});

async function open(path: "/home" | "/settings") {
  fixture.path = path;
  const view = render(<Pitstop />);
  if (path === "/home") await screen.findByText(/Make a short film/);
  else screen.getByRole("heading", { name: "Settings" });
  return view;
}

const switchControl = () => screen.getByRole("switch", { name: "Light mode" });
function expectTheme(dark: boolean) {
  expect(switchControl().getAttribute("aria-checked")).toBe(String(!dark));
  expect(
    screen
      .getByRole("main")
      .closest(".app-shell")
      ?.classList.contains("dark-theme"),
  ).toBe(dark);
}

it("shares the device choice between Home and Settings on reload and only writes on user action", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem");
  const home = await open("/home");
  expectTheme(false);
  expect(localStorage.getItem(key)).toBeNull();
  fireEvent.click(switchControl());
  expectTheme(true);
  expect(localStorage.getItem(key)).toBe("true");
  home.unmount();

  const settings = await open("/settings");
  expectTheme(true);
  fireEvent.click(switchControl());
  expectTheme(false);
  expect(localStorage.getItem(key)).toBe("false");
  settings.unmount();

  await open("/home");
  expectTheme(false);
  expect(set.mock.calls.filter(([name]) => name === key)).toEqual([
    [key, "true"],
    [key, "false"],
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it("warns when storage cannot be read and retries without replacing the saved preference", async () => {
  localStorage.setItem(key, "true");
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("Access denied", "SecurityError");
  });
  await open("/settings");
  expectTheme(false);
  expect(screen.getByRole("status").textContent).toMatch(
    /couldn’t load your theme/i,
  );
  read.mockRestore();
  expect(localStorage.getItem(key)).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Retry loading theme" }));
  expectTheme(true);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps the selected theme visible after a write failure and saves it on retry", async () => {
  localStorage.setItem(key, "false");
  const home = await open("/home");
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
  fireEvent.click(switchControl());
  expectTheme(true);
  expect(
    screen.getByText(/couldn’t save your theme/i).getAttribute("role"),
  ).toBe("status");
  const retry = screen.getByRole("button", { name: "Retry saving theme" });
  fireEvent.click(retry);
  expect(localStorage.getItem(key)).toBe("false");
  expectTheme(true);
  write.mockRestore();
  fireEvent.click(retry);
  expect(screen.queryByText(/couldn’t save your theme/i)).toBeNull();
  expect(localStorage.getItem(key)).toBe("true");
  home.unmount();
  await open("/settings");
  expectTheme(true);
});

it.each(['"false"', "{", "null", "1", "", "{}"])(
  "shows a light fallback for invalid storage %j until an explicit reset",
  async (stored) => {
    localStorage.setItem(key, stored);
    await open("/settings");
    expectTheme(false);
    expect(screen.getByRole("status").textContent).toMatch(
      /saved theme.*invalid/i,
    );
    expect(localStorage.getItem(key)).toBe(stored);
    fireEvent.click(screen.getByRole("button", { name: "Save light mode" }));
    expect(localStorage.getItem(key)).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
  },
);

it("keeps workspace switching and sign-out usable without storage and only retries the latest choice", async () => {
  localStorage.setItem(key, "true");
  vi.stubGlobal("localStorage", undefined);
  await open("/settings");
  expectTheme(false);
  expect(
    screen.getByRole("button", { name: "Retry loading theme" }),
  ).toBeTruthy();
  fireEvent.click(switchControl());
  expectTheme(true);
  fireEvent.click(switchControl());
  expectTheme(false);
  expect(
    screen.queryByRole("button", { name: "Retry loading theme" }),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Studio" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
  });
  expect(fixture.state.selectWorkspace).toHaveBeenCalledWith("other");
  fireEvent.click(screen.getByRole("button", { name: /Ari Account/ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(fixture.state.signOut).toHaveBeenCalledOnce();

  vi.unstubAllGlobals();
  fireEvent.click(screen.getByRole("button", { name: "Retry saving theme" }));
  expect(localStorage.getItem(key)).toBe("false");
  expect(screen.queryByText(/couldn’t save your theme/i)).toBeNull();
});
