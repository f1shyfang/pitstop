// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { AngleSuggestions } from "./angle-suggestions";

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "clerk-current",
  sessionId: "session-one",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: async () => {} }),
}));
const workspaceId = "78e172d1-d40a-462e-a817-f328960d2bc2",
  otherId = "e8556d7a-cf0c-466a-a0f3-a1095d5db68b";
const audienceId = "10000000-0000-4000-8000-000000000001";
const saved = {
  id: "10000000-0000-4000-8000-000000000002",
  kind: "angle_suggestion",
  audienceId,
  state: "unavailable",
  version: 1,
  attempt: 0,
  errorCode: "BILLING_UNAVAILABLE",
  resultId: null,
  canRetry: false,
  canCancel: false,
  createdAt: "2026-12-17T00:00:00Z",
};
const begin = "Suggest 5 angles",
  review = "Review saved command",
  retry = "Retry exact command";
const ok = (data: unknown) =>
  Response.json({ data, meta: { requestId: "controlled" } });
const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
function Frame() {
  const workspace = useWorkspace();
  return workspace.status === "ready" ? (
    <AngleSuggestions
      campaignId="campaign-a"
      audienceId={audienceId}
      onAccepted={vi.fn()}
    />
  ) : null;
}
const page = () => (
  <WorkspaceProvider>
    <Frame />
  </WorkspaceProvider>
);
const commands: { key: string | null; body: unknown }[] = [];
let actorId: string,
  workspace: string,
  role: string,
  hold: boolean,
  boots: number,
  release: () => void;
beforeEach(() => {
  sessionStorage.clear();
  commands.length = 0;
  auth.sessionId = "session-one";
  actorId = "bfcef770-1e4f-4fd4-ad82-a883b51b6fff";
  workspace = workspaceId;
  role = "owner";
  hold = false;
  boots = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap") {
        boots++;
        return ok({
          actor: {
            id: actorId,
            displayName: "Owner",
            email: "owner@example.test",
            timezone: "UTC",
          },
          workspaces: [workspaceId, otherId].map((id) => ({
            id,
            name: id,
            role,
            joinedAt: "2026-01-01",
          })),
          selectedWorkspaceId: workspace,
          nextWorkspaceCursor: null,
          preferenceVersion: 1,
        });
      }
      if (!path.startsWith("/api/planning/angle-suggestions?"))
        throw Error("Unexpected request");
      if (init?.method !== "POST") return ok({ items: [] });
      commands.push({
        key: new Headers(init.headers).get("Idempotency-Key"),
        body: init.body,
      });
      if (commands.length === 1 || commands.length === 3) {
        if (hold)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        throw Error("Lost reply");
      }
      return ok(saved);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function start() {
  const view = render(page());
  await screen.findByText(/No saved angle requests/);
  await press(begin);
  expect(commands).toHaveLength(1);
  expect(commands[0].key).toBeTruthy();
  if (!hold) await screen.findByText(/outcome is uncertain/i);
  return view;
}
async function reload(event: string) {
  const before = boots;
  await act(async () => {
    window.dispatchEvent(new Event(event));
  });
  await waitFor(() => expect(boots).toBeGreaterThan(before));
  await screen.findByText(/No saved angle requests/);
}
it.each([
  "focus",
  "online",
  "held focus",
  "held online",
  "focus then online",
  "storage unavailable",
])("retains one deliberate exact retry after %s", async (reason) => {
  hold = reason.startsWith("held");
  if (reason === "storage unavailable")
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw Error("Storage unavailable");
    });
  const view = await start();
  await reload(reason.includes("focus") ? "focus" : "online");
  if (reason === "focus then online") await reload("online");
  if (hold)
    await act(async () => {
      release();
    });
  expect(commands).toHaveLength(1);
  expect(button(begin)).toHaveProperty("disabled", true);
  await press(review);
  await press(retry);
  await screen.findByText(/Funding is unavailable/);
  expect(commands).toEqual([commands[0], commands[0]]);
  await reload("focus");
  expect(screen.queryByRole("button", { name: review })).toBeNull();
  expect(button(begin)).toHaveProperty("disabled", false);
  expect(sessionStorage.length).toBe(0);
  view.unmount();
  render(page());
  await screen.findByText(/No saved angle requests/);
  expect(screen.queryByRole("button", { name: review })).toBeNull();
  expect(button(begin)).toHaveProperty("disabled", false);
  expect(commands).toHaveLength(2);
});
it.each(["actor", "session", "role", "workspace"])(
  "does not move a held command to a different %s",
  async (change) => {
    hold = true;
    const view = await start();
    if (change === "session") {
      auth.sessionId = "session-two";
      view.rerender(page());
      await waitFor(() => expect(boots).toBe(2));
      await screen.findByText(/No saved angle requests/);
    } else {
      if (change === "actor") actorId = "6f3735b9-c590-4957-8546-6c504bd15167";
      if (change === "role") role = "member";
      if (change === "workspace") workspace = otherId;
      await reload("focus");
    }
    await act(async () => {
      release();
    });
    expect(screen.queryByRole("button", { name: review })).toBeNull();
    expect(screen.queryByRole("button", { name: retry })).toBeNull();
    expect(commands).toHaveLength(1);
  },
);

it.each(["getItem", "removeItem"] as const)(
  "does not revive a settled request after %s is restored",
  async (mode) => {
    await start();
    const denied = vi.spyOn(Storage.prototype, mode).mockImplementation(() => {
      throw Error("Blocked during confirmation");
    });
    await press(retry);
    await screen.findByText(/Funding is unavailable/);
    expect(commands[1]).toEqual(commands[0]);
    denied.mockRestore();
    await reload("focus");
    expect(screen.queryByRole("button", { name: review })).toBeNull();
    expect(button(begin)).toHaveProperty("disabled", false);
    expect(sessionStorage.length).toBe(0);
  },
);

it("preserves the newer uncertain intent while retiring only a matching older receipt", async () => {
  await start();
  const denied = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(() => {
      throw Error("Access temporarily blocked");
    });
  await press(retry);
  await screen.findByText(/Funding is unavailable/);
  await press(begin);
  await screen.findByText(/outcome is uncertain/i);
  expect(commands[2]?.key).not.toBe(commands[0].key);
  denied.mockRestore();
  await reload("online");
  await press(review);
  await press(retry);
  await screen.findByText(/Funding is unavailable/);
  expect(commands).toEqual([
    commands[0],
    commands[0],
    commands[2],
    commands[2],
  ]);
  expect(sessionStorage.length).toBe(0);
});
