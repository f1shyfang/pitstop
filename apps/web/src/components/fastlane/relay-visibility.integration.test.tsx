// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { RelayRequestStatusPanel } from "./relay-request-status";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
    sessionId: "session-a",
  }),
  useClerk: () => ({ signOut: async () => {} }),
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const requestId = "10000000-0000-4000-8000-000000000001";
const owner = {
  id: "workspace-a",
  name: "Workspace",
  role: "owner",
  joinedAt: "2026-01-01T00:00:00Z",
};
const success = (data: unknown) => Response.json({ data });
const failure = (status: number) =>
  Response.json(
    {
      error: {
        code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
        message: "Request unavailable.",
      },
    },
    { status },
  );
function bootstrap(selected: typeof owner | null = owner) {
  return success({
    actor: {
      id: "actor-a",
      displayName: "Actor",
      email: "actor@example.test",
      imageUrl: null,
      timezone: "UTC",
      region: null,
    },
    workspaces: selected ? [selected] : [],
    selectedWorkspaceId: selected?.id ?? null,
    preferenceVersion: 1,
    nextWorkspaceCursor: null,
  });
}
function Content() {
  const workspace = useWorkspace();
  if (workspace.status !== "ready") return <p>{workspace.status}</p>;
  if (!workspace.selectedWorkspace) return <p>No workspace</p>;
  if (workspace.selectedWorkspace.role !== "owner")
    return <p>Membership changed</p>;
  return (
    <RelayRequestStatusPanel
      requestId={requestId}
      threadId="10000000-0000-4000-8000-000000000002"
      initialState="running"
      onStatus={() => {}}
    />
  );
}
function mount() {
  render(
    <WorkspaceProvider>
      <Content />
    </WorkspaceProvider>,
  );
}
it.each([403, 404])(
  "rechecks access once on %i and lets the user retry a restricted request",
  async (status) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let reads = 0,
      bootstraps = 0,
      available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/identity/bootstrap") {
          bootstraps++;
          return bootstrap();
        }
        if (
          path === `/api/planning/requests/${requestId}?workspaceId=${owner.id}`
        ) {
          reads++;
          if (available)
            return success({
              id: requestId,
              version: 2,
              state: "running",
              canCancel: true,
              errorCode: null,
              cancellationPending: false,
            });
          // Stop a broken refresh loop even before the assertion runs.
          if (reads >= 4) return new Promise<Response>(() => {});
          return failure(status);
        }
        throw Error(`Unexpected request ${path}`);
      }),
    );
    mount();
    await waitFor(() => expect(bootstraps).toBeGreaterThanOrEqual(2));
    await act(async () => vi.advanceTimersByTime(9000));
    expect(reads).toBe(1);
    expect(bootstraps).toBe(2);
    expect(screen.getByText("Request unavailable.")).toBeTruthy();
    expect(screen.queryByText("running")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
    available = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Retry request status" }),
    );
    await screen.findByRole("button", { name: "Cancel request" });
    expect(reads).toBe(2);
  },
);
it.each(["removed", "demoted", "unavailable"] as const)(
  "honors a changed workspace after denial (%s)",
  async (outcome) => {
    let bootstraps = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/identity/bootstrap") {
          if (++bootstraps === 1) return bootstrap();
          if (outcome === "unavailable") throw Error("Unavailable");
          return bootstrap(
            outcome === "demoted" ? { ...owner, role: "member" } : null,
          );
        }
        return failure(404);
      }),
    );
    mount();
    await screen.findByText(
      outcome === "unavailable"
        ? "error"
        : outcome === "demoted"
          ? "Membership changed"
          : "No workspace",
    );
    expect(
      screen.queryByRole("button", { name: "Retry request status" }),
    ).toBeNull();
    expect(bootstraps).toBe(2);
  },
);
it("clears the workspace on a signed-out response", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path === "/api/identity/bootstrap" ? bootstrap() : failure(401),
    ),
  );
  mount();
  await screen.findByText("signed_out");
  expect(
    screen.queryByRole("button", { name: "Retry request status" }),
  ).toBeNull();
});
