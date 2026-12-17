// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { RelayPolicyControls } from "./relay-policy-controls";

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "policy-user",
  sessionId: "policy-session",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: async () => {} }),
}));
vi.mock("./app", () => ({
  InfoRow: ({
    title,
    children,
  }: {
    title: string;
    children: React.ReactNode;
  }) => <section aria-label={title}>{children}</section>,
}));
let role = "owner",
  actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  selectedWorkspaceId = "11111111-1111-4111-8111-111111111111",
  holdPolicyRead = false;
let releaseRead: (() => void) | undefined;
let holdBoot = false;
let bootReleases: (() => void)[] = [];
const workspaceId = "11111111-1111-4111-8111-111111111111",
  accountId = "22222222-2222-4222-8222-222222222222";
const ok = (data: unknown) =>
  Response.json({ data, meta: { requestId: "controlled" } });
let readCode = 0,
  readEndpoint = "policies",
  policyReads = 0,
  accountReads = 0;
let row = { place: "youtube", enabled: false, dailyLimit: 2, version: 1 },
  writes: { body: string; key: string }[] = [],
  mode = "lost",
  boots = 0,
  release: (() => void) | undefined;
const receipts = new Map<string, typeof row>();
function Frame() {
  const current = useWorkspace();
  return current.status === "ready" ? (
    <>
      <button
        type="button"
        onClick={() => void current.selectWorkspace(workspaceId)}
      >
        Primary workspace
      </button>
      <button
        type="button"
        onClick={() =>
          void current.selectWorkspace("33333333-3333-4333-8333-333333333333")
        }
      >
        Other workspace
      </button>
      <RelayPolicyControls key={current.generation} />
    </>
  ) : (
    <p>Checking access</p>
  );
}
const root = () => (
  <WorkspaceProvider>
    <Frame />
  </WorkspaceProvider>
);
beforeEach(() => {
  holdBoot = false;
  bootReleases = [];
  role = "owner";
  actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  selectedWorkspaceId = workspaceId;
  holdPolicyRead = false;
  releaseRead = undefined;
  auth.userId = "policy-user";
  auth.isSignedIn = true;
  auth.sessionId = "policy-session";
  readCode = 0;
  readEndpoint = "policies";
  policyReads = 0;
  accountReads = 0;
  row = { place: "youtube", enabled: false, dailyLimit: 2, version: 1 };
  writes = [];
  mode = "lost";
  boots = 0;
  release = undefined;
  receipts.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/api/identity/bootstrap") {
        boots++;
        if (holdBoot)
          await new Promise<void>((resolve) => bootReleases.push(resolve));
        return ok({
          actor: {
            id: actorId,
            displayName: "Owner",
            email: "owner@example.test",
            timezone: "UTC",
          },
          workspaces: [
            {
              id: workspaceId,
              name: "Workspace",
              role,
              joinedAt: "2026-01-01",
            },
            {
              id: "33333333-3333-4333-8333-333333333333",
              name: "Other",
              role: "owner",
              joinedAt: "2026-01-01",
            },
          ],
          selectedWorkspaceId,
          preferenceVersion: 1,
          nextWorkspaceCursor: null,
        });
      }
      if (
        url.pathname === "/api/identity/me/preferences" &&
        init?.method === "PATCH"
      ) {
        selectedWorkspaceId = JSON.parse(String(init.body)).selectedWorkspaceId;
        return ok({ preferences: { version: 2 } });
      }
      if (url.pathname === "/api/planning/relay-policy-accounts") {
        accountReads++;
        if (readEndpoint === "accounts" && readCode && accountReads <= 3)
          return Response.json(
            {
              error: {
                code: readCode === 403 ? "FORBIDDEN" : "NOT_FOUND",
                message: "Read denied",
                requestId: "controlled",
              },
            },
            { status: readCode },
          );
        return ok({
          items: [
            {
              id: accountId,
              label: "Private account label",
              version: "a".repeat(64),
              place: "youtube",
            },
          ],
          unavailablePlaces: [],
        });
      }
      if (url.pathname === "/api/planning/relay-policies") {
        policyReads++;
        if (readEndpoint === "policies" && readCode && policyReads <= 3)
          return Response.json(
            {
              error: {
                code: readCode === 403 ? "FORBIDDEN" : "NOT_FOUND",
                message: "Read denied",
                requestId: "controlled",
              },
            },
            { status: readCode },
          );
        const captured = { ...row };
        if (holdPolicyRead)
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        return ok({ items: [captured] });
      }
      if (
        url.pathname === "/api/planning/relay-policies/youtube" &&
        init?.method === "PATCH"
      ) {
        const body = String(init.body),
          key = new Headers(init.headers).get("Idempotency-Key") ?? "";
        writes.push({ body, key });
        const prior = receipts.get(key);
        if (prior) return ok(prior);
        const data = JSON.parse(body);
        if (data.expectedVersion !== row.version)
          return Response.json(
            {
              error: {
                code: "CONFLICT",
                message: "Changed",
                requestId: "controlled",
              },
            },
            { status: 409 },
          );
        row = {
          place: "youtube",
          enabled: data.enabled,
          dailyLimit: data.dailyLimit,
          version: row.version + 1,
        };
        receipts.set(key, { ...row });
        if (mode === "held")
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        if (mode === "lost") throw new TypeError("Reply lost after commit");
        return ok(row);
      }
      throw Error(`Unexpected path ${url.pathname}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const click = async (name: string) =>
  act(async () =>
    fireEvent.click(
      screen.getByRole(name.startsWith("Enable ") ? "switch" : "button", {
        name,
      }),
    ),
  );
async function start() {
  const view = render(root());
  await screen.findByRole("option", { name: "Private account label" });
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, "a".repeat(64)]) },
  });
  await click("Enable YouTube policy");
  expect(writes).toHaveLength(1);
  return view;
}
it.each(["focus", "online"])(
  "preserves an uncertain exact policy request after actual %s remount",
  async (event) => {
    await start();
    await screen.findByRole("button", { name: "Retry exact policy save" });
    await act(async () => window.dispatchEvent(new Event(event)));
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: "Retry exact policy save" });
    expect(writes).toHaveLength(1);
    await click("Retry exact policy save");
    await screen.findByText(/YouTube policy save recorded/);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  },
);
it.each(["focus", "online"])(
  "preserves a held request as uncertain on actual %s remount",
  async (event) => {
    mode = "held";
    await start();
    await act(async () => window.dispatchEvent(new Event(event)));
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: "Retry exact policy save" });
    await act(async () => release?.());
    expect(writes).toHaveLength(1);
    await click("Retry exact policy save");
    await screen.findByText(/YouTube policy save recorded/);
    expect(writes[1]).toEqual(writes[0]);
  },
);

it.each([403, 404])(
  "pauses an automatic policy-read %s rebootstrap without an automatic loop",
  async (code) => {
    readCode = code;
    render(root());
    await waitFor(() => expect(boots).toBeGreaterThanOrEqual(2));
    await screen.findByRole("button", { name: "Reload saved policies" });
    await act(async () => {});
    expect(policyReads).toBe(1);
    expect(boots).toBe(2);
    expect(writes).toHaveLength(0);
    readCode = 0;
    await click("Reload saved policies");
    await waitFor(() => expect(policyReads).toBe(2));
    expect(writes).toHaveLength(0);
  },
);

it.each([403, 404])(
  "pauses account-read %s while preserving independent disable",
  async (code) => {
    row.enabled = true;
    readEndpoint = "accounts";
    readCode = code;
    render(root());
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: "Reload saved policies" });
    expect(accountReads).toBe(1);
    readCode = 0;
    await click("Reload saved policies");
    mode = "ok";
    await click("Enable YouTube policy");
    await screen.findByText(/YouTube policy save recorded/);
    expect(JSON.parse(writes[0].body)).toEqual({
      expectedVersion: 1,
      enabled: false,
      dailyLimit: 2,
    });
    expect(accountReads).toBe(1);
  },
);
it("restores acknowledged save read-only while authoritative GET is held", async () => {
  mode = "ok";
  holdPolicyRead = true;
  render(root());
  await waitFor(() => expect(releaseRead).toBeDefined());
  holdPolicyRead = false;
  await act(async () => releaseRead?.());
  await screen.findByRole("option", { name: "Private account label" });
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, "a".repeat(64)]) },
  });
  holdPolicyRead = true;
  await click("Enable YouTube policy");
  await screen.findByText(/Policy save recorded. Reloading/);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByText(/Earlier policy save recorded/);
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(
    screen.queryByRole("option", { name: "Private account label" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  holdPolicyRead = false;
  await click("Reload saved policies");
  await screen.findByText(/YouTube policy save recorded/);
  await act(async () => releaseRead?.());
  expect(writes).toHaveLength(1);
});
it.each(["role", "actor", "session", "signout"])(
  "discards old recovery across %s departure and return",
  async (change) => {
    const view = await start();
    if (change === "role") role = "member";
    if (change === "actor") actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    if (change === "session") auth.sessionId = "another-session";
    if (change === "signout") auth.isSignedIn = false;
    if (change === "session" || change === "signout") view.rerender(root());
    else await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Retry exact policy save" }),
      ).toBeNull(),
    );
    if (change === "role") role = "owner";
    if (change === "actor") actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    if (change === "session") auth.sessionId = "policy-session";
    if (change === "signout") auth.isSignedIn = true;
    if (change === "session" || change === "signout") view.rerender(root());
    else await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("option", { name: "Private account label" });
    expect(
      screen.queryByRole("button", { name: "Retry exact policy save" }),
    ).toBeNull();
    expect(writes).toHaveLength(1);
  },
);
it("does not revive a command on actual workspace departure and return", async () => {
  await start();
  await click("Other workspace");
  await screen.findByRole("option", { name: "Private account label" });
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  await click("Primary workspace");
  await screen.findByRole("option", { name: "Private account label" });
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
});
it("preserves staged limit for review against a newer preference", async () => {
  row.enabled = true;
  render(root());
  await screen.findByRole("option", { name: "Private account label" });
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "4" },
  });
  row = { ...row, dailyLimit: 3, version: 2 };
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(/Staged policy limits restored/);
  expect(screen.getByLabelText("Daily limit for YouTube")).toHaveProperty(
    "value",
    "4",
  );
  expect(writes).toHaveLength(0);
  await click("Reload saved policies");
  await screen.findByRole("button", {
    name: "Keep staged YouTube limit at version 2",
  });
  expect(
    screen.getByRole("button", { name: "Save YouTube limit" }),
  ).toHaveProperty("disabled", true);
});
it("checks retry expiry on click and retains the explicit read gate after focus", async () => {
  await start();
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60 * 1000 + 1);
  await click("Retry exact policy save");
  await screen.findByText(/Policy recovery expired/);
  expect(writes).toHaveLength(1);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByRole("button", { name: "Reload saved policies" });
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
});
it("does not share a command with a separate provider instance", async () => {
  const view = await start();
  view.unmount();
  render(root());
  await screen.findByRole("option", { name: "Private account label" });
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
});
it("restarts StrictMode reads without duplicate writes", async () => {
  mode = "ok";
  render(<StrictMode>{root()}</StrictMode>);
  await screen.findByRole("option", { name: "Private account label" });
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, "a".repeat(64)]) },
  });
  await click("Enable YouTube policy");
  await screen.findByText(/YouTube policy save recorded/);
  expect(writes).toHaveLength(1);
});

it("retires exact recovery when overlapping bootstraps cannot prove one authority continuation", async () => {
  await start();
  holdBoot = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(boots).toBe(2));
  await act(async () => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(boots).toBe(3));
  holdBoot = false;
  await act(async () => {
    for (const resolve of bootReleases) resolve();
  });
  await screen.findByText(/Policy recovery needs a current read/);
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Reload saved policies");
  expect(writes).toHaveLength(1);
});

it("keeps the new exact retry settlement when the aborted old response returns later", async () => {
  mode = "held";
  await start();
  const first = release;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("button", { name: "Retry exact policy save" });
  await click("Retry exact policy save");
  await screen.findByText(/YouTube policy save recorded/);
  await act(async () => first?.());
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  await act(async () => window.dispatchEvent(new Event("online")));
  await screen.findByRole("option", { name: "Private account label" });
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(2);
});

it("expires recovery on remount without replay and retains a safe current-read warning", async () => {
  await start();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60 * 1000 + 1);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(/Policy recovery expired/);
  expect(
    screen.queryByRole("button", { name: "Retry exact policy save" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Reload saved policies");
  expect(writes).toHaveLength(1);
});

it("keeps stopped recovery gated through another automatic refresh", async () => {
  await start();
  await click("Stop policy recovery");
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByRole("button", { name: "Reload saved policies" });
  expect(
    screen.queryByRole("option", { name: "Private account label" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Reload saved policies");
  expect(writes).toHaveLength(1);
});

it("preserves a submitted staged limit exactly and clears only its consumed draft after replay", async () => {
  row.enabled = true;
  render(root());
  await screen.findByRole("option", { name: "Private account label" });
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, "a".repeat(64)]) },
  });
  fireEvent.change(screen.getByLabelText("Daily limit for YouTube"), {
    target: { value: "4" },
  });
  await click("Save YouTube limit");
  await screen.findByRole("button", { name: "Retry exact policy save" });
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByRole("button", { name: "Retry exact policy save" });
  expect(screen.getByLabelText("Daily limit for YouTube")).toHaveProperty(
    "value",
    "4",
  );
  await click("Retry exact policy save");
  await screen.findByText(/YouTube policy save recorded/);
  expect(writes[1]).toEqual(writes[0]);
  expect(
    screen.queryByRole("button", { name: "Save YouTube limit" }),
  ).toBeNull();
  await act(async () => window.dispatchEvent(new Event("online")));
  await screen.findByRole("option", { name: "Private account label" });
  expect(
    screen.queryByRole("button", { name: "Save YouTube limit" }),
  ).toBeNull();
  expect(writes).toHaveLength(2);
});
