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
      <button
        type="button"
        onClick={() =>
          current.updatePreferenceVersion(current.preferenceVersion + 1)
        }
      >
        Refresh preference version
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

const focus = async (event = "focus") => {
  await act(async () => window.dispatchEvent(new Event(event)));
  await act(async () => {});
};
const pick = () =>
  fireEvent.change(screen.getByLabelText("Compatible account for YouTube"), {
    target: { value: JSON.stringify([accountId, "a".repeat(64)]) },
  });
const limit = () =>
  screen.getByLabelText("Daily limit for YouTube") as HTMLInputElement;
const alter = (value: string) =>
  fireEvent.change(limit(), { target: { value } });
const retry = () =>
  screen.queryByRole("button", { name: "Retry exact policy save" });
const toggle = () =>
  screen.queryByRole("switch", {
    name: "Enable YouTube policy",
  }) as HTMLButtonElement | null;
const alternate = (
  f: (url: URL, init: RequestInit) => Response | Promise<Response> | undefined,
) => {
  const normal = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) =>
      f(new URL(String(input), window.location.origin), init ?? {}) ??
      normal(input, init),
  );
};
const fault = (status: number, code: string, message: string) =>
  Response.json(
    { error: { code, message, requestId: "controlled" } },
    { status },
  );
it.each(["rerender", "version", "focus", "online"])(
  "keeps locally staged value on unchanged authority %s",
  async (kind) => {
    row.enabled = true;
    const view = render(root());
    await screen.findByRole("option", { name: "Private account label" });
    alter("7");
    expect(limit().value).toBe("7");
    if (kind === "rerender") await act(async () => view.rerender(root()));
    else if (kind === "version") await click("Refresh preference version");
    else await focus(kind);
    await screen.findByLabelText("Daily limit for YouTube");

    expect(writes).toHaveLength(0);
    expect(limit().value).toBe("7");
  },
);
it.each(["held", "lost", "ack"] as const)(
  "keeps prior request bound during unchanged provider rerender %s",
  async (phase) => {
    mode = phase === "ack" ? "ok" : phase;
    const view = render(root());
    await screen.findByRole("option", { name: "Private account label" });
    pick();
    if (phase === "ack") holdPolicyRead = true;
    await click("Enable YouTube policy");
    await act(async () => view.rerender(root()));
    await act(async () => release?.());
    holdPolicyRead = false;
    if (phase === "ack") await click("Reload saved policies");
    else if (retry()) await click("Retry exact policy save");
    await act(async () => releaseRead?.());

    expect(writes).toHaveLength(phase === "lost" ? 2 : 1);
    if (phase === "lost") expect(writes[1]).toEqual(writes[0]);
    await screen.findByText(/YouTube policy save recorded/);
    expect(retry()).toBeNull();
  },
);
it("distinguishes the two compatible identically named accounts in the current mounted PostgreSQL fixture", async () => {
  const options = [
    accountId,
    `44444444-4444-4444-8444-${accountId.slice(-12)}`,
  ].map((id, i) => ({
    id,
    version: (i ? "b" : "a").repeat(64),
    label: "Same visible channel name",
    place: "youtube",
  }));
  alternate((url) =>
    url.pathname.endsWith("relay-policy-accounts")
      ? ok({ items: options, unavailablePlaces: [] })
      : undefined,
  );
  render(root());
  await waitFor(() =>
    expect(
      (
        screen.getByLabelText(
          "Compatible account for YouTube",
        ) as HTMLSelectElement
      ).options,
    ).toHaveLength(3),
  );
  const picker = screen.getByLabelText(
    "Compatible account for YouTube",
  ) as HTMLSelectElement;
  const labels = Array.from(picker.options)
    .slice(1)
    .map((i) => i.label);
  fireEvent.change(picker, { target: { value: picker.options[2].value } });
  await click("Enable YouTube policy");
  const chosen = JSON.parse(writes[0].body).account;

  expect(chosen).toEqual({ id: options[1].id, version: options[1].version });
  expect(new Set(labels).size).toBe(2);
});
it.each(["compatibility", "generic", "other-code", "refused"])(
  "separates a definitive typed compatibility refusal from unknown failure %s",
  async (kind) => {
    let attempts = 0;
    const message =
      "Publishing cannot currently verify this place. The preference is unchanged.";
    alternate((url, init) => {
      if (init.method === "PATCH" && url.pathname.endsWith("/youtube")) {
        attempts++;
        return fault(
          kind === "refused" ? 422 : 503,
          kind === "other-code"
            ? "FOUNDATION_UNAVAILABLE"
            : kind === "refused"
              ? "VALIDATION_ERROR"
              : "PROVIDER_UNAVAILABLE",
          kind === "generic" ? "Temporarily unavailable" : message,
        );
      }
    });
    render(root());
    await screen.findByRole("option", { name: "Private account label" });
    pick();
    await click("Enable YouTube policy");
    const uncertain = !!retry(),
      refused = !!screen.queryByText(/policy save was refused/i);

    expect(attempts).toBe(1);
    expect(refused).toBe(["compatibility", "refused"].includes(kind));
    expect(uncertain).toBe(["generic", "other-code"].includes(kind));
  },
);
it.each(["actor", "workspace", "member", "same-owner"])(
  "does not leak action or auto-replay on current 403 and scoped bootstrap %s",
  async (kind) => {
    let attempts = 0;
    alternate((url, init) => {
      if (init.method === "PATCH" && url.pathname.endsWith("/youtube")) {
        attempts++;
        if (kind === "actor") actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        if (kind === "workspace")
          selectedWorkspaceId = "33333333-3333-4333-8333-333333333333";
        if (kind === "member") role = "member";
        return fault(403, "FORBIDDEN", "Workspace owner access required.");
      }
    });
    render(root());
    await screen.findByRole("option", { name: "Private account label" });
    pick();
    await click("Enable YouTube policy");
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: "Reload saved policies" });
    const actionable = !!retry();
    if (kind === "member")
      expect(
        screen.queryByLabelText("Compatible account for YouTube"),
      ).toBeNull();
    if (kind !== "same-owner") {
      role = "owner";
      actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      selectedWorkspaceId = workspaceId;
      await focus();
    }

    expect(attempts).toBe(1);
    if (kind !== "same-owner") {
      expect(actionable).toBe(false);
      expect(retry()).toBeNull();
    }
  },
);
it.each([403, 404])(
  "does not create denied GET loops or lose an unknown receipt on repeated explicit %s rechecks",
  async (code) => {
    await start();
    readCode = code;
    for (const event of ["focus", "online"]) {
      await click("Reload saved policies");
      await screen.findByRole("button", { name: "Retry exact policy save" });
      await focus(event);
      expect(retry()).toBeTruthy();
    }

    expect(policyReads).toBe(3);
    expect(writes).toHaveLength(1);
    expect(boots).toBe(5);
    readCode = 0;
    await click("Retry exact policy save");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(retry()).toBeNull();
  },
);
it("rejects a superseded account read started before a conflict when returned after current preference review", async () => {
  let releaseAccount!: () => void,
    releaseRefusal!: () => void,
    held = false,
    attempts = 0;
  alternate((url, init) => {
    if (init.method === "PATCH" && url.pathname.endsWith("/youtube")) {
      attempts++;
      return new Promise<Response>((r) => {
        releaseRefusal = () =>
          r(
            fault(
              409,
              "CONFLICT",
              "This account changed. Refresh the choices and review it again.",
            ),
          );
      });
    }
    if (held && url.pathname.endsWith("relay-policy-accounts"))
      return new Promise<Response>((r) => {
        releaseAccount = () =>
          r(
            ok({
              items: [
                {
                  id: accountId,
                  version: "a".repeat(64),
                  label: "Old account projection",
                  place: "youtube",
                },
              ],
              unavailablePlaces: [],
            }),
          );
      });
  });
  render(root());
  await screen.findByRole("option", { name: "Private account label" });
  pick();
  await click("Enable YouTube policy");
  held = true;
  await click("Reload compatible accounts");
  await act(async () => releaseRefusal());
  await screen.findByText(/policy save was refused/);
  await click("Reload saved policies");
  await click("Review current YouTube preference");
  await act(async () => releaseAccount());
  const stale = !!screen.queryByRole("option", {
    name: "Old account projection",
  });
  if (stale) pick();

  expect(attempts).toBe(1);
  expect(stale).toBe(false);
});
it("requires a new current read after recovery is stopped during an earlier policy read", async () => {
  await start();
  holdPolicyRead = true;
  await click("Reload saved policies");
  await click("Stop policy recovery");
  await act(async () => releaseRead?.());

  expect(writes).toHaveLength(1);
  expect(toggle()?.disabled).toBe(true);
});
