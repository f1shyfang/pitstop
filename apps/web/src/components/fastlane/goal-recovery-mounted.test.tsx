// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type React from "react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { Strategy } from "./strategy";

const fixture = vi.hoisted(() => ({
  session: "session-a",
  notify: vi.fn(),
  push: vi.fn(),
  member: true,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "subject-a",
    sessionId: fixture.session,
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: fixture.push }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/modules/publishing/client/calendar-client", () => ({
  CalendarClient: () => null,
}));
function Route() {
  const state = useWorkspace();
  return state.status === "ready" && state.selectedWorkspace ? (
    <Strategy key={state.generation} path="/strategy" notify={fixture.notify} />
  ) : (
    <p>Checking membership</p>
  );
}
function response(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(status === 200 ? { data } : { error: data }),
    { status, headers: { "content-type": "application/json" } },
  );
}
function bootstrap() {
  return response({
    actor: {
      id: "actor-a",
      displayName: "Actor",
      imageUrl: null,
      email: null,
      timezone: "UTC",
      region: null,
    },
    workspaces: fixture.member
      ? [
          {
            id: "workspace-a",
            name: "Workspace",
            role: "owner",
            joinedAt: "2026-01-01T00:00:00.000Z",
          },
        ]
      : [],
    selectedWorkspaceId: fixture.member ? "workspace-a" : null,
    preferenceVersion: 1,
    nextWorkspaceCursor: null,
  });
}
function setup(objective: (init?: RequestInit) => Promise<Response>) {
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      paths.push(url);
      if (url === "/api/identity/bootstrap")
        return Promise.resolve(bootstrap());
      const pathname = new URL(url, "http://controlled.test").pathname;
      if (pathname === "/api/planning/objective") {
        expect(
          new URL(url, "http://controlled.test").searchParams.get(
            "workspaceId",
          ),
        ).toBe("workspace-a");
        return objective(init);
      }
      if (pathname.endsWith("/audiences") || pathname.endsWith("/campaigns"))
        return Promise.resolve(response({ items: [] }));
      throw new Error(`Unexpected controlled path ${pathname}`);
    }),
  );
  return paths;
}
async function open() {
  await screen.findByRole("button", { name: "Change" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Change" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
    target: { value: "Mine" },
  });
}
beforeEach(() => {
  fixture.session = "session-a";
  fixture.member = true;
  fixture.notify.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("Goal recovery with mounted Identity and Planning transport", () => {
  it("reviews real 409 envelopes and saves only after explicit review at the new CAS version", async () => {
    let current = { text: "Original", version: 4 };
    const writes: RequestInit[] = [];
    const paths = setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        if (writes.length === 1) {
          current = { text: "Other", version: 5 };
          return response(
            {
              code: "VERSION_CONFLICT",
              message: "The goal changed. Reload and try again.",
            },
            409,
          );
        }
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({ text: "Mine", expectedVersion: 5 });
        current = { text: body.text, version: 6 };
      }
      return response(current);
    });
    render(
      <StrictMode>
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>
      </StrictMode>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload current goal" }),
    );
    await screen.findByRole("button", { name: "Keep my goal" });
    expect(writes).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep my goal" }));
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    expect(writes).toHaveLength(2);
    expect(writes[1]?.headers).not.toEqual(writes[0]?.headers);
    expect(
      paths.filter((p) => p.includes("/objective?")).length,
    ).toBeGreaterThanOrEqual(4);
  });
  it("replays lost transport with the same scoped body and key and reads current state after historical ACK", async () => {
    const writes: RequestInit[] = [];
    let current = { text: "Original", version: 4 };
    setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        if (writes.length === 1) {
          current = { text: "Newer remote goal", version: 6 };
          throw new TypeError("Lost response");
        }
        return response({ text: "Mine", version: 5 });
      }
      return response(current);
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact goal save" }),
    );
    await screen.findByRole("button", { name: "Keep my goal" });
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body).toBe(writes[0]?.body);
    expect(writes[1]?.headers).toEqual(writes[0]?.headers);
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Mine",
    );
    expect(sessionStorage.length).toBe(0);
  });
  it("suppresses a late write and readback after actual current membership loss", async () => {
    let finish!: (r: Response) => void;
    const writes: RequestInit[] = [];
    const paths = setup(async (init) => {
      if (init?.method === "PATCH") {
        writes.push(init);
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return response({ text: "Original", version: 4 });
    });
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    fixture.member = false;
    await act(async () => fireEvent(window, new Event("focus")));
    await screen.findByText("Checking membership");
    const before = paths.filter((p) => p.includes("/objective?")).length;
    await act(async () => finish(response({ text: "Mine", version: 5 })));
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(paths.filter((p) => p.includes("/objective?"))).toHaveLength(before);
    expect(writes).toHaveLength(1);
  });
});
