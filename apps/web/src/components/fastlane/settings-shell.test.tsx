// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "@/components/providers/workspace-provider";
import Pitstop from "./app";

const fixture = vi.hoisted(() => ({
  path: "/settings",
  auth: {
    isLoaded: true,
    isSignedIn: true,
    userId: "owner",
    sessionId: "first-session",
  },
  clerk: { signOut: vi.fn(async () => {}) },
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => fixture.auth,
  useClerk: () => fixture.clerk,
  useUser: () => ({ isLoaded: true, user: null }),
  SignInButton: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => fixture.path,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    onClick,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && href) fixture.path = href;
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));

const alpha = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Alpha",
  role: "owner",
};
const beta = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Beta",
  role: "owner",
};
const changes: string[] = [];
let selectedWorkspaceId = alpha.id;
beforeEach(() => {
  fixture.path = "/settings";
  fixture.auth.isSignedIn = true;
  fixture.clerk.signOut.mockClear();
  changes.length = 0;
  selectedWorkspaceId = alpha.id;
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/identity/bootstrap")
      return Response.json({
        data: {
          actor: { id: "actor", displayName: "Ari", email: "ari@example.test" },
          workspaces: [alpha, beta],
          selectedWorkspaceId,
          preferenceVersion: 1,
        },
      });
    if (init?.method && init.method !== "GET") changes.push(path);
    if (path === "/api/identity/me/preferences")
      return Response.json({ data: { preferences: { version: 2 } } });
    // Route headings and local controls remain available through domain outages.
    return Response.json(
      { error: { code: "PROVIDER_UNAVAILABLE", message: "Offline" } },
      { status: 503 },
    );
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollTo");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});
const shell = () => (
  <WorkspaceProvider>
    <Pitstop />
  </WorkspaceProvider>
);
const button = (name: string) => screen.getByRole("button", { name });
const ready = () =>
  screen.findByRole("heading", { name: "Settings", level: 1 });
const theme = () => screen.getByRole("switch", { name: "Light mode" });
const expectDark = (dark: boolean) => {
  expect(
    document.querySelector(".app-shell")?.classList.contains("dark-theme"),
  ).toBe(dark);
  expect(theme().getAttribute("aria-checked")).toBe(String(!dark));
};
it("keeps the device theme through Home and Settings remounts without a server mutation", async () => {
  const app = render(shell());
  await ready();
  expectDark(false);
  fireEvent.click(theme());
  expectDark(true);
  fixture.path = "/home";
  app.rerender(shell());
  await screen.findByRole("heading", { name: "Home", level: 1 });
  expectDark(true);
  app.unmount();
  const reopened = render(shell());
  await screen.findByRole("heading", { name: "Home", level: 1 });
  expectDark(true);
  fireEvent.click(theme());
  expectDark(false);
  fixture.path = "/settings";
  reopened.rerender(shell());
  await ready();
  expectDark(false);
  expect(localStorage.getItem("fastlane:dark")).toBe("false");
  expect(changes).toEqual([]);
});

it("keeps independent storage areas separate for the same account", async () => {
  const first = render(shell());
  await ready();
  fireEvent.click(theme());
  first.unmount();
  const saved = localStorage;
  // Use a second isolated Storage instance with the same controlled Clerk identity.
  vi.stubGlobal("localStorage", sessionStorage);
  const second = render(shell());
  await ready();
  expectDark(false);
  fireEvent.click(theme());
  fireEvent.click(theme());
  second.unmount();
  expect(saved.getItem("fastlane:dark")).toBe("true");
  expect(sessionStorage.getItem("fastlane:dark")).toBe("false");
  expect(changes).toEqual([]);
});

it("does not erase a saved theme when storage cannot be read during startup", async () => {
  localStorage.setItem("fastlane:dark", "true");
  const getter = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
  const first = render(shell());
  await ready();
  expectDark(false);
  first.unmount();
  getter.mockRestore();
  render(shell());
  await ready();
  expectDark(true);
});

it("ignores a malformed non-boolean theme and keeps controls usable with blocked writes", async () => {
  localStorage.setItem("fastlane:dark", JSON.stringify("false"));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Quota", "QuotaExceededError");
  });
  render(shell());
  await ready();
  expectDark(false);
  fireEvent.click(theme());
  expectDark(true);
  fireEvent.click(button("Alpha"));
  fireEvent.click(button("Beta"));
  await screen.findByText("Switched to Beta");
  expectDark(true);
  fireEvent.click(screen.getByRole("button", { name: /Ari/ }));
  fireEvent.click(button("Sign out"));
  await waitFor(() => expect(fixture.clerk.signOut).toHaveBeenCalledTimes(1));
  expect(changes).toEqual(["/api/identity/me/preferences"]);
});

it("restores focus on tour completion and drops the open dialog when a refreshed session changes workspace", async () => {
  render(shell());
  await ready();
  const replay = button("Replay the tour");
  replay.focus();
  fireEvent.click(replay);
  expect(document.activeElement).toBe(button("Close"));
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(button("Next"));
  for (let index = 0; index < 4; index++) fireEvent.click(button("Next"));
  expect(document.activeElement).toBe(button("Done"));
  fireEvent.click(button("Done"));
  expect(document.activeElement).toBe(replay);
  fireEvent.click(replay);
  fireEvent.click(button("Next"));
  selectedWorkspaceId = beta.id;
  fireEvent(window, new Event("online"));
  await screen.findByRole("button", { name: "Beta" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Replay the tour"));
  expect(
    screen.getByRole("dialog", { name: "Tour of Pitstop · 1 of 5" }),
  ).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(changes).toEqual([]);
});

it("opens each advertised section, starts over on return and dismisses the tour on reload and sign-out", async () => {
  const app = render(shell());
  await ready();
  for (const [index, name] of [
    "Home",
    "Strategy",
    "Studio",
    "Radar",
    "Brand",
  ].entries()) {
    fireEvent.click(button("Replay the tour"));
    expect(
      screen.getByRole("dialog", { name: "Tour of Pitstop · 1 of 5" }),
    ).toBeTruthy();
    for (let i = 0; i < index; i++) fireEvent.click(button("Next"));
    fireEvent.click(screen.getByRole("link", { name: "Open page" }));
    expect(fixture.path).toBe(`/${name.toLowerCase()}`);
    app.rerender(shell());
    await screen.findByRole("heading", { level: 1, name });
    expect(screen.queryByRole("dialog")).toBeNull();
    fixture.path = "/settings";
    app.rerender(shell());
    await ready();
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  fireEvent.click(button("Replay the tour"));
  fireEvent.click(button("Next"));
  app.unmount();
  const reopened = render(shell());
  await ready();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Replay the tour"));
  fixture.auth.isSignedIn = false;
  reopened.rerender(shell());
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByRole("heading", { name: "Sign in to continue" });
  expect(changes).toEqual([]);
});
