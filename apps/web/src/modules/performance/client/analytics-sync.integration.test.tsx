// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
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
import { AnalyticsDashboard } from "./AnalyticsDashboard";
import { AttributionConsent } from "./AttributionConsent";
import {
  syncRecoveryStorageKey,
  syncRecoveryTtl,
} from "./analytics-sync-recovery";

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "user_sync",
  sessionId: "session_sync",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: async () => {} }),
}));
const workspaceId = "11111111-1111-4111-8111-111111111111",
  sourceId = "22222222-2222-4222-8222-222222222222",
  runId = "33333333-3333-4333-8333-333333333333";
const ok = (data: unknown) =>
  Response.json({ data, meta: { requestId: "controlled" } });
let actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let role = "owner",
  selectedWorkspaceId = workspaceId,
  statusPatch: Record<string, unknown> = {},
  statusFailure = 0,
  analyticsFailure = false;
type Refusal = [number, string, string];
const refused = ([status, code, message]: Refusal) =>
  Response.json(
    { error: { code, message }, meta: { requestId: "controlled" } },
    { status },
  );
let measurementDenial: Refusal | undefined;
let admissionError: Refusal | undefined, readError: Refusal | undefined;
let mode = "lost",
  writes: { body: string; key: string }[] = [],
  statusReads = 0,
  analyticsReads: URL[] = [],
  boots = 0,
  release: (() => void) | undefined;
let stored: { sourceId: string; from: string; to: string } | null = null;
function Frame() {
  const workspace = useWorkspace();
  return workspace.status === "ready" ? (
    <AnalyticsDashboard key={workspace.generation} />
  ) : (
    <p>Checking workspace</p>
  );
}
const app = () => (
  <WorkspaceProvider>
    <Frame />
  </WorkspaceProvider>
);
beforeEach(() => {
  auth.sessionId = "session_sync";
  auth.isSignedIn = true;
  actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  role = "owner";
  selectedWorkspaceId = workspaceId;
  statusPatch = {};
  statusFailure = 0;
  admissionError = readError = undefined;
  analyticsFailure = false;
  measurementDenial = undefined;
  mode = "lost";
  writes = [];
  statusReads = 0;
  analyticsReads = [];
  boots = 0;
  release = undefined;
  stored = null;
  sessionStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin),
        path = url.pathname;
      if (path === "/api/identity/bootstrap") {
        boots++;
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
          ],
          selectedWorkspaceId,
          preferenceVersion: 1,
          nextWorkspaceCursor: null,
        });
      }
      if (path.endsWith("/sync") && init?.method === "POST") {
        stored = JSON.parse(String(init.body));
        writes.push({
          body: String(init.body),
          key: new Headers(init.headers).get("Idempotency-Key") ?? "",
        });
        if (writes.length === 1 && mode === "held")
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        if (writes.length === 1 && mode === "lost")
          throw new TypeError("Lost after admission");
        if (admissionError) return refused(admissionError);
        return ok({ id: runId, status: "queued" });
      }
      if (path.endsWith(`/sync/${runId}`)) {
        statusReads++;
        if (readError) return refused(readError);
        if (statusFailure) {
          statusFailure--;
          throw new TypeError("Status offline");
        }
        return ok({
          id: runId,
          source_id: stored?.sourceId,
          status: "succeeded",
          range_start: stored?.from,
          range_end: stored?.to,
          attempt: 1,
          next_attempt_at: null,
          sanitized_error: null,
          ...statusPatch,
        });
      }
      if (path.endsWith("/analytics")) {
        analyticsReads.push(url);
        if (measurementDenial && analyticsReads.length === 1)
          return refused(measurementDenial);
        if (analyticsFailure) throw new TypeError("Analytics unavailable");
        return ok({
          range: {
            from: url.searchParams.get("from"),
            to: url.searchParams.get("to"),
          },
          totals: [],
          currencyTotals: [],
          coverage: [],
          freshness: "current",
          completeness: "complete",
          series: [],
          sources: [
            {
              id: sourceId,
              provider: "youtube",
              state: "active",
              capabilities: {},
            },
          ],
        });
      }
      if (
        path.endsWith("/conversions") ||
        path.endsWith("/learnings") ||
        path.endsWith("/decisions")
      )
        return ok([]);
      throw Error(`Unexpected controlled path ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
async function start() {
  const view = render(app());
  await screen.findByRole("button", { name: "Queue sync" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Queue sync" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Queue sync" })),
  );
  expect(writes).toHaveLength(1);
  return view;
}
it("replays exact sync command after a lost reply without changing source, range or key", async () => {
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact sync request" }),
    ),
  );
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(statusReads).toBe(1);
});
it.each(["focus", "online"])(
  "retains a pending sync as uncertain after real %s rebootstrap",
  async (event) => {
    mode = "held";
    await start();
    await act(async () => window.dispatchEvent(new Event(event)));
    await waitFor(() => expect(boots).toBe(2));
    await screen.findByRole("button", { name: "Retry exact sync request" });
    expect(writes).toHaveLength(1);
    await act(async () => release?.());
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact sync request" }),
      ),
    );
    await screen.findByText(/Sync completed/);
    expect(writes[1]).toEqual(writes[0]);
  },
);
it("refreshes measurements only by explicit action for the selected run's exact range", async () => {
  mode = "ok";
  await start();
  await screen.findByText(/Sync completed/);
  const count = analyticsReads.length;
  expect(count).toBe(1);
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
  await waitFor(() => expect(analyticsReads).toHaveLength(count + 1));
  await screen.findByRole("button", {
    name: "Refresh measurements for this sync",
  });
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", {
        name: "Refresh measurements for this sync",
      }),
    ),
  );
  await waitFor(() => expect(analyticsReads).toHaveLength(count + 2));
  expect(analyticsReads.at(-1)?.searchParams.get("from")).toBe(stored?.from);
  expect(analyticsReads.at(-1)?.searchParams.get("to")).toBe(stored?.to);
  expect(writes).toHaveLength(1);
});

const click = async (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
it("keeps acknowledged status recovery read-only after a failed detail read", async () => {
  mode = "ok";
  statusFailure = 1;
  await start();
  await screen.findByText(/selected sync status could not be verified/);
  expect(
    screen.queryByRole("button", { name: "Verify original sync receipt" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Check sync status");
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(1);
  expect(statusReads).toBe(2);
});
it.each(["id", "source_id", "range_start", "range_end", "status"])(
  "rejects unbound or malformed exact status %s",
  async (field) => {
    mode = "ok";
    statusPatch = {
      [field]:
        field === "id" || field === "source_id"
          ? "44444444-4444-4444-8444-444444444444"
          : field === "status"
            ? "complete"
            : "2020-01-01T00:00:00.000Z",
    };
    await start();
    await screen.findByText(/selected sync status could not be verified/);
    expect(
      screen.queryByRole("button", {
        name: "Refresh measurements for this sync",
      }),
    ).toBeNull();
    expect(screen.queryByText(/Sync completed/)).toBeNull();
    expect(writes).toHaveLength(1);
    statusPatch = {};
    await click("Check sync status");
    await screen.findByText(/Sync completed/);
    expect(writes).toHaveLength(1);
  },
);
it("reads a restored run without inferring its original receipt from storage", async () => {
  mode = "ok";
  const view = await start();
  await screen.findByText(/Sync completed/);
  view.unmount();
  render(app());
  await screen.findByText(/Saved sync selection restored/);
  const before = statusReads;
  expect(writes).toHaveLength(1);
  await click("Check sync status");
  await screen.findByText(/original request receipt remains unverified/);
  expect(statusReads).toBe(before + 1);
  expect(screen.queryByText(/Sync completed/)).toBeNull();
  await click("Verify original sync receipt");
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
it("recovers a selected run independently of failed measurement reads", async () => {
  mode = "ok";
  const view = await start();
  await screen.findByText(/Sync completed/);
  view.unmount();
  analyticsFailure = true;
  render(app());
  await screen.findByText(/Saved sync selection restored/);
  await screen.findByText(/Analytics could not be loaded/);
  await click("Check sync status");
  await screen.findByText(/original request receipt remains unverified/);
  expect(writes).toHaveLength(1);
});
it("retains exact source and range when a view filter changes after uncertainty", async () => {
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
  await waitFor(() => expect(analyticsReads).toHaveLength(2));
  await click("Retry exact sync request");
  await screen.findByText(/Sync completed/);
  expect(writes[1]).toEqual(writes[0]);
});
it("locks filters and duplicate clicks during a held admission", async () => {
  mode = "held";
  await start();
  expect(screen.getByLabelText("Range")).toHaveProperty("disabled", true);
  expect(screen.getByLabelText("Platform")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Queue sync" }));
  expect(writes).toHaveLength(1);
  await act(async () => release?.());
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(1);
});
it.each(["role", "session", "signout", "workspace"])(
  "never restores or writes old-scope commands after %s change",
  async (change) => {
    const view = await start();
    await screen.findByRole("button", { name: "Retry exact sync request" });
    if (change === "role") role = "member";
    if (change === "workspace")
      selectedWorkspaceId = "55555555-5555-4555-8555-555555555555";
    if (change === "session") {
      auth.sessionId = "other_session";
      view.rerender(app());
    } else if (change === "signout") {
      auth.isSignedIn = false;
      view.rerender(app());
    } else await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Retry exact sync request" }),
      ).toBeNull(),
    );
    expect(writes).toHaveLength(1);
    expect(screen.queryByText(/Sync completed/)).toBeNull();
  },
);
it("stores bounded command metadata without credentials or metric payloads", async () => {
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  const raw = sessionStorage.getItem(syncRecoveryStorageKey);
  expect(raw).not.toBeNull();
  const data = JSON.parse(raw ?? "{}");
  expect(Object.keys(data).sort()).toEqual(
    [
      "v",
      "context",
      "nonce",
      "key",
      "sourceId",
      "from",
      "to",
      "createdAt",
    ].sort(),
  );
  expect(raw).not.toContain(auth.sessionId);
  expect(raw).not.toContain(auth.userId);
  expect(raw).not.toContain("totals");
  expect(raw).not.toContain("capabilities");
});
it("preserves malformed recovery data and uses explicit limited in-memory recovery", async () => {
  sessionStorage.setItem(syncRecoveryStorageKey, "{bad");
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  expect(screen.getByText(/Saved sync recovery is invalid/)).toBeTruthy();
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe("{bad");
  await click("Retry exact sync request");
  await screen.findByText(/Sync completed/);
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe("{bad");
  expect(writes[1]).toEqual(writes[0]);
});
it("allows normal writes when storage is unavailable and retains exact local retry", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("Storage blocked");
  });
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  expect(
    screen.getByText(/Browser recovery storage is unavailable/),
  ).toBeTruthy();
  await click("Retry exact sync request");
  await screen.findByText(/Sync completed/);
  expect(writes[1]).toEqual(writes[0]);
});
it.each(["read", "click"])(
  "expires the original key before a late %s",
  async (action) => {
    const view = await start();
    await screen.findByRole("button", { name: "Retry exact sync request" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + syncRecoveryTtl + 1);
    if (action === "read") {
      view.unmount();
      render(app());
      await screen.findByText(/Saved sync recovery expired/);
    } else {
      await click("Retry exact sync request");
      await screen.findByText(/Sync recovery expired/);
    }
    expect(writes).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Retry exact sync request" }),
    ).toBeNull();
  },
);
it("does not overwrite a newer stored command when an older admission completes", async () => {
  mode = "held";
  await start();
  const old = JSON.parse(
    sessionStorage.getItem(syncRecoveryStorageKey) ?? "{}",
  );
  const newer = JSON.stringify({
    ...old,
    nonce: "66666666-6666-4666-8666-666666666666",
    key: "77777777-7777-4777-8777-777777777777",
  });
  sessionStorage.setItem(syncRecoveryStorageKey, newer);
  await act(async () => release?.());
  await screen.findByText(/Sync completed/);
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe(newer);
  await click("Stop sync recovery");
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe(newer);
  expect(writes).toHaveLength(1);
});
it("does not echo arbitrary sanitized provider errors or infer complete coverage", async () => {
  mode = "ok";
  statusPatch = {
    status: "partial",
    sanitized_error: "private_provider_detail",
  };
  await start();
  await screen.findByText(/partial status/i);
  expect(screen.queryByText(/partial coverage/i)).toBeNull();
  expect(screen.queryByText("private_provider_detail")).toBeNull();
  expect(analyticsReads).toHaveLength(1);
  expect(writes).toHaveLength(1);
});

it("keeps newer exact-range measurements when an older range request finishes later", async () => {
  mode = "ok";
  await start();
  await screen.findByText(/Sync completed/);
  const fetcher = vi.mocked(fetch).getMockImplementation();
  if (!fetcher) throw Error("Missing controlled transport");
  let releaseOld: ((response: Response) => void) | undefined;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), window.location.origin);
    if (
      url.pathname.endsWith("/analytics") &&
      url.searchParams.get("from") !== stored?.from
    )
      return new Promise((resolve) => {
        releaseOld = resolve;
      });
    return fetcher(input, init);
  });
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
  await waitFor(() => expect(releaseOld).toBeTypeOf("function"));
  await click("Refresh measurements for this sync");
  await waitFor(() => expect(analyticsReads).toHaveLength(2));
  await act(async () =>
    releaseOld?.(
      ok({
        range: { from: "2020-01-01T00:00:00Z", to: "2020-01-08T00:00:00Z" },
        totals: [{ metric: "STALE_RESULT", value: "0" }],
        sources: [],
        currencyTotals: [],
        coverage: [],
        series: [],
        freshness: "old",
        completeness: "complete",
      }),
    ),
  );
  expect(screen.queryByText("STALE_RESULT")).toBeNull();
  expect(screen.getByLabelText("Range")).toHaveProperty("value", "sync");
  expect(writes).toHaveLength(1);
});
it("rejects a current response with the wrong measurement range", async () => {
  mode = "ok";
  await start();
  await screen.findByText(/Sync completed/);
  const fetcher = vi.mocked(fetch).getMockImplementation();
  if (!fetcher) throw Error("Missing controlled transport");
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname.endsWith("/analytics"))
      return ok({
        range: { from: "2020-01-01T00:00:00Z", to: "2020-01-08T00:00:00Z" },
        totals: [{ metric: "WRONG_RANGE", value: "0" }],
        sources: [],
        currencyTotals: [],
        coverage: [],
        series: [],
        freshness: "current",
        completeness: "complete",
      });
    return fetcher(input, init);
  });
  await click("Refresh measurements for this sync");
  await screen.findByText(/Analytics could not be loaded/);
  expect(screen.queryByText("WRONG_RANGE")).toBeNull();
  expect(writes).toHaveLength(1);
});
it("ignores a held status response after the authenticated actor changes", async () => {
  mode = "ok";
  const view = await start();
  await screen.findByText(/Sync completed/);
  const fetcher = vi.mocked(fetch).getMockImplementation();
  if (!fetcher) throw Error("Missing controlled transport");
  let finish: ((response: Response) => void) | undefined;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).endsWith(`/sync/${runId}`)
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : fetcher(input, init),
  );
  await click("Check sync status");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByRole("button", { name: "Queue sync" });
  await act(async () =>
    finish?.(
      ok({
        id: runId,
        source_id: sourceId,
        status: "succeeded",
        range_start: stored?.from,
        range_end: stored?.to,
        attempt: 1,
        next_attempt_at: null,
        sanitized_error: null,
      }),
    ),
  );
  expect(screen.queryByText(/Sync completed/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Check sync status" }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
  view.unmount();
});
it("does not recompute the original range when midnight passes before replay", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-16T23:55:00Z"));
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  const original = writes[0];
  vi.setSystemTime(new Date("2026-12-17T00:05:00Z"));
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
  await waitFor(() => expect(analyticsReads).toHaveLength(2));
  await click("Retry exact sync request");
  await screen.findByText(/Sync completed/);
  expect(writes[1]).toEqual(original);
});
it("stops recovery without writing and requires a fresh explicit intent for another sync", async () => {
  await start();
  await screen.findByRole("button", { name: "Retry exact sync request" });
  await click("Stop sync recovery");
  expect(writes).toHaveLength(1);
  expect(screen.getByText(/Existing work may still run/)).toBeTruthy();
  await click("Queue sync");
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(2);
  expect(writes[1].key).not.toBe(writes[0].key);
});
it.each(["queued", "running", "failed", "unavailable"])(
  "reads actual %s state without a completion or measurements claim",
  async (status) => {
    mode = "ok";
    statusPatch = { status };
    await start();
    await waitFor(() => expect(statusReads).toBe(1));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Check sync status" }),
      ).toHaveProperty("disabled", false),
    );
    expect(screen.queryByText(/Sync completed/)).toBeNull();
    expect(analyticsReads).toHaveLength(1);
    expect(writes).toHaveLength(1);
  },
);

it("preserves read-only selected-run recovery after the exact replay window expires", async () => {
  mode = "ok";
  const view = await start();
  await screen.findByText(/Sync completed/);
  view.unmount();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + syncRecoveryTtl + 1);
  render(app());
  await screen.findByText(/sync replay window expired/);
  expect(
    screen.getByRole("button", { name: "Verify original sync receipt" }),
  ).toHaveProperty("disabled", true);
  await click("Check sync status");
  await screen.findByText(/original request receipt remains unverified/);
  expect(writes).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Refresh measurements for this sync" }),
  ).toHaveProperty("disabled", false);
});

it("keeps an already-sent admission receipt readable when replay time expires in flight", async () => {
  mode = "held";
  await start();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + syncRecoveryTtl + 1);
  await act(async () => release?.());
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Check sync status" }),
  ).toHaveProperty("disabled", false);
});

const planRefusal: Refusal = [
  402,
  "FORBIDDEN",
  "Analytics requires an eligible plan",
];
const differentPayload: Refusal = [
  409,
  "CONFLICT",
  "Idempotency key was used with a different sync request",
];
it.each<[Refusal, RegExp]>([
  [planRefusal, /eligible plan/i],
  [
    [503, "PROVIDER_UNAVAILABLE", "No configured provider source is available"],
    /source configuration/i,
  ],
  [
    [
      503,
      "PROVIDER_UNAVAILABLE",
      "No current verified Metrics configuration is available",
    ],
    /source configuration/i,
  ],
  [differentPayload, /key.*different/i],
  [[400, "VALIDATION_ERROR", "invalid input"], /refused/i],
])(
  "explains a definite first refusal (%j) without suggesting an exact retry",
  async (error, guidance) => {
    mode = "ok";
    admissionError = error;
    await start();
    expect(screen.getByText(guidance)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Retry exact sync request" }),
    ).toBeNull();
    expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBeNull();
    expect(writes).toHaveLength(1);
    expect(statusReads).toBe(0);
  },
);
it.each<[Refusal]>([
  [[503, "PROVIDER_UNAVAILABLE", "Performance request could not be completed"]],
  [[409, "CONFLICT", "Sync request is already in progress"]],
  [[503, "PROVIDER_UNAVAILABLE", "private_provider_detail"]],
])(
  "keeps ambiguous response %j recoverable without disclosing its payload",
  async (error) => {
    mode = "ok";
    admissionError = error;
    await start();
    expect(screen.getByText(/outcome is unknown/i)).toBeTruthy();
    expect(screen.queryByText(/private_provider_detail/)).toBeNull();
    admissionError = undefined;
    await click("Retry exact sync request");
    await screen.findByText(/Sync completed/);
    expect(writes[1]).toEqual(writes[0]);
  },
);
it("keeps the original lost request and plan guidance on later refusal", async () => {
  await start();
  const saved = sessionStorage.getItem(syncRecoveryStorageKey);
  admissionError = planRefusal;
  await click("Retry exact sync request");
  expect(screen.getByText(/eligible plan.*unconfirmed/i)).toBeTruthy();
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe(saved);
  admissionError = undefined;
  await click("Retry exact sync request");
  await screen.findByText(/Sync completed/);
  expect(writes).toEqual([writes[0], writes[0], writes[0]]);
});
it("prevents a known key conflict from looping on a lost request", async () => {
  await start();
  admissionError = differentPayload;
  await click("Retry exact sync request");
  expect(screen.getByText(/key.*different.*unconfirmed/i)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Retry exact sync request" }),
  ).toBeNull();
  await click("Stop sync recovery");
  expect(writes).toHaveLength(2);
});
it.each([
  [
    "partial",
    0,
    "source_configuration_changed",
    null,
    /configuration changed/i,
  ],
  ["partial", 1, "superseded", null, /superseded/i],
  ["partial", 1, "runner_budget_reached", null, /processing limit/i],
  ["failed", 5, "analytics_entitlement_required", null, /eligible plan/i],
  [
    "failed",
    5,
    "provider_connection_unavailable",
    null,
    /connection.*unavailable/i,
  ],
  ["failed", 5, "provider_adapter_unavailable", null, /provider.*unavailable/i],
  ["failed", 5, "upstream_failed", null, /failed after 5 attempts/i],
  ["failed", 5, "retry_limit", null, /retry limit.*5/i],
  [
    "queued",
    2,
    "upstream_failed",
    "2026-12-17T10:20:00.000Z",
    /retry.*2026-12-17T10:20/i,
  ],
] as const)(
  "explains %s at attempt %d without claiming measurement coverage",
  async (status, attempt, reason, next, pattern) => {
    mode = "ok";
    statusPatch = {
      status,
      attempt,
      sanitized_error: reason,
      next_attempt_at: next,
    };
    await start();
    expect(screen.getByText(pattern)).toBeTruthy();
    expect(
      screen.queryByText(/partial coverage|Sync completed|upstream_failed/),
    ).toBeNull();
    expect(analyticsReads).toHaveLength(1);
  },
);
it("returns a safe status message on a missing run after a same-owner refresh", async () => {
  mode = "ok";
  readError = [404, "NOT_FOUND", "sync missing"];
  await start();
  await waitFor(() => expect(boots).toBe(2));
  await screen.findByText(/selected run.*unavailable/i);
  expect(writes).toHaveLength(1);
  expect(statusReads).toBe(1);
  readError = undefined;
  await click("Check sync status");
  await screen.findByText(/original request receipt remains unverified/);
  expect(writes).toHaveLength(1);
});
it("offers a status-only read after plan loss following admission", async () => {
  mode = "ok";
  readError = planRefusal;
  await start();
  expect(screen.getByText(/eligible plan/i)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Verify original sync receipt" }),
  ).toBeNull();
  readError = undefined;
  await click("Check sync status");
  await screen.findByText(/Sync completed/);
  expect(writes).toHaveLength(1);
});
it.each(["ok", "lost"])(
  "keeps %s recovery if browser storage cannot remove it",
  async (result) => {
    mode = result;
    await start();
    const saved = sessionStorage.getItem(syncRecoveryStorageKey);
    const remove = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw Error("Blocked");
      });
    await click("Stop sync recovery");
    expect(screen.queryByText(/recovery cleared/i)).toBeNull();
    expect(screen.getByText(/could not remove/i)).toBeTruthy();
    expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe(saved);
    remove.mockRestore();
    await click("Stop sync recovery");
    expect(screen.queryByText(/could not remove/i)).toBeNull();
    expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBeNull();
    expect(writes).toHaveLength(1);
  },
);

it("explains a restored run's terminal reason without trusting its stored receipt", async () => {
  mode = "ok";
  statusPatch = {
    status: "partial",
    attempt: 0,
    sanitized_error: "source_configuration_changed",
  };
  const view = await start();
  view.unmount();
  render(app());
  await screen.findByText(/Saved sync selection restored/);
  await click("Check sync status");
  expect(
    screen.getByText(
      /configuration changed.*original request receipt remains unverified/i,
    ),
  ).toBeTruthy();
  expect(writes).toHaveLength(1);
});

it.each(["focus", "online", "remount"])(
  "does not offer rejected keys after %s",
  async (trigger) => {
    const view = await start();
    admissionError = differentPayload;
    await click("Retry exact sync request");
    if (trigger === "remount") {
      view.unmount();
      render(app());
    } else await act(async () => window.dispatchEvent(new Event(trigger)));
    await screen.findByRole("button", { name: "Stop sync recovery" });
    expect(
      screen.queryByRole("button", { name: "Retry exact sync request" }),
    ).toBeNull();
    expect(screen.getByText(/cannot be replayed|key.*different/i)).toBeTruthy();
    expect(writes).toHaveLength(2);
  },
);
it("never replays a rejected selection when removal fails and storage later recovers", async () => {
  mode = "ok";
  admissionError = [400, "VALIDATION_ERROR", "invalid"];
  const remove = vi
    .spyOn(Storage.prototype, "removeItem")
    .mockImplementation(() => {
      throw Error("Blocked");
    });
  await start();
  expect(screen.getByText(/could not remove/i)).toBeTruthy();
  remove.mockRestore();
  await act(async () => window.dispatchEvent(new Event("online")));
  await screen.findByRole("button", { name: "Stop sync recovery" });
  expect(
    screen.queryByRole("button", { name: "Retry exact sync request" }),
  ).toBeNull();
  await click("Stop sync recovery");
  expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBeNull();
  expect(writes).toHaveLength(1);
});
it.each(["ok", "lost"])(
  "removes expired %s notices before a fresh admission",
  async (result) => {
    mode = result;
    const view = await start();
    view.unmount();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + syncRecoveryTtl + 1);
    render(app());
    await screen.findByText(/expired/i);
    if (result === "ok") await click("Stop sync recovery");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Queue sync" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await click("Queue sync");
    await screen.findByText(/Sync completed/);
    expect(screen.queryByText(/expired/i)).toBeNull();
    expect(writes).toHaveLength(2);
    expect(writes[1].key).not.toBe(writes[0].key);
  },
);

it.each<[Refusal, boolean]>([
  [differentPayload, false],
  [[400, "VALIDATION_ERROR", "invalid input"], false],
  [differentPayload, true],
])(
  "suppresses rejected retry when the marker write fails (%j, removal blocked %s)",
  async (error, blocked) => {
    await start();
    admissionError = error;
    const original = Storage.prototype.setItem;
    const quota = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === syncRecoveryStorageKey && JSON.parse(value).replayBlocked)
          throw new DOMException("No room", "QuotaExceededError");
        original.call(this, key, value);
      });
    const remove = blocked
      ? vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
          throw Error("blocked");
        })
      : null;
    await click("Retry exact sync request");
    expect(screen.getByText(/unconfirmed/i)).toBeTruthy();
    expect(
      screen.queryByText(/keep this view open for exact retry/i),
    ).toBeNull();
    quota.mockRestore();
    remove?.mockRestore();
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: "Queue sync" });
    await waitFor(() =>
      expect(screen.queryByText(/Checking saved sync/)).toBeNull(),
    );
    expect(
      screen.queryByRole("button", { name: "Retry exact sync request" }),
    ).toBeNull();
    if (blocked) expect(screen.getByText(/cannot be replayed/i)).toBeTruthy();
    else expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBeNull();
    expect(writes).toEqual([writes[0], writes[0]]);
  },
);

it.each(["read", "access"])(
  "blocks a definitive rejection before a failed storage %s",
  async (fault) => {
    await start();
    const saved = sessionStorage.getItem(syncRecoveryStorageKey);
    admissionError = differentPayload;
    const blocked =
      fault === "read"
        ? vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw Error("blocked");
          })
        : vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
            throw Error("blocked");
          });
    await click("Retry exact sync request");
    expect(screen.getByText(/unconfirmed/i)).toBeTruthy();
    blocked.mockRestore();
    expect(sessionStorage.getItem(syncRecoveryStorageKey)).toBe(saved);
    await act(async () => window.dispatchEvent(new Event("online")));
    await screen.findByRole("button", { name: "Stop sync recovery" });
    expect(
      screen.queryByRole("button", { name: "Retry exact sync request" }),
    ).toBeNull();
    expect(screen.getByText(/cannot be replayed/i)).toBeTruthy();
    expect(writes).toEqual([writes[0], writes[0]]);
  },
);

it.each([403, 404])(
  "rechecks a %i measurement refusal without reloading the same resource until explicit retry",
  async (status) => {
    measurementDenial = [
      status,
      status === 403 ? "FORBIDDEN" : "NOT_FOUND",
      "private diagnostic",
    ];
    render(app());
    await waitFor(() => expect(boots).toBe(2));
    expect(analyticsReads).toHaveLength(1);
    await screen.findByText(/Analytics could not be loaded/);
    expect(screen.queryByText(/private diagnostic/)).toBeNull();
    await click("Refresh");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Queue sync" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(analyticsReads).toHaveLength(2);
    expect(boots).toBe(2);
    expect(writes).toHaveLength(0);
  },
);

it("reloads measurements if the refusal recheck finds a demoted owner", async () => {
  measurementDenial = [403, "FORBIDDEN", "private diagnostic"];
  const fetcher = globalThis.fetch;
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).includes("/performance/analytics")) role = "member";
    return fetcher(...args);
  });
  render(app());
  await waitFor(() => expect(analyticsReads).toHaveLength(2));
  expect(boots).toBe(2);
  expect(screen.queryByText(/Analytics could not be loaded/)).toBeNull();
  await screen.findByText(/Only a current workspace owner/);
  expect(screen.getByRole("button", { name: "Queue sync" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(writes).toHaveLength(0);
});

it("restores only the selected actor's report filters on reload and fetches fresh measurements", async () => {
  const first = render(app());
  await screen.findByRole("button", { name: "Refresh" });
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Range"), {
      target: { value: "7" },
    }),
  );
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Platform"), {
      target: { value: "youtube" },
    }),
  );
  first.unmount();
  analyticsReads = [];
  const second = render(app());
  await screen.findByRole("button", { name: "Refresh" });
  expect(analyticsReads).toHaveLength(1);
  const params = analyticsReads[0]?.searchParams;
  expect(params?.get("platform")).toBe("youtube");
  expect(
    Date.parse(params?.get("to") ?? "") - Date.parse(params?.get("from") ?? ""),
  ).toBe(7 * 86400000);
  expect(screen.getByLabelText("Range")).toHaveProperty("value", "7");
  second.unmount();
  analyticsReads = [];
  actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  render(app());
  await screen.findByRole("button", { name: "Refresh" });
  await waitFor(() => expect(analyticsReads).toHaveLength(1));
  expect(analyticsReads.at(-1)?.searchParams.has("platform")).toBe(false);
  expect(screen.getByLabelText("Range")).toHaveProperty("value", "28");
  expect(writes).toHaveLength(0);
});

it.each(["read", "write"])(
  "clears verified consent after a denied %s until the owner checks again",
  async (kind) => {
    const fetcher = globalThis.fetch;
    let attempts = 0;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      if (!String(args[0]).endsWith("/performance/consent"))
        return fetcher(...args);
      attempts++;
      if (attempts === 2) return refused([403, "FORBIDDEN", "private denial"]);
      return ok({ enabled: true, generation: "3", changedAt: null });
    });
    render(
      <WorkspaceProvider>
        <AttributionConsent />
      </WorkspaceProvider>,
    );
    await screen.findByText("Enabled");
    await click(
      kind === "read" ? "Refresh consent status" : "Disable attribution",
    );
    await screen.findByText("Unavailable");
    expect(boots).toBe(2);
    expect(attempts).toBe(2);
    expect(screen.queryByText(/private denial/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Enable attribution" }),
    ).toHaveProperty("disabled", true);
    await click("Refresh consent status");
    await screen.findByText("Enabled");
    expect(attempts).toBe(3);
  },
);

it("restores the rolling platform when leaving a sync range", async () => {
  mode = "ok";
  const view = await start();
  await screen.findByText(/Sync completed/);
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Platform"), {
      target: { value: "youtube" },
    }),
  );
  await click("Refresh measurements for this sync");
  expect(screen.getByLabelText("Platform")).toHaveProperty("value", "all");
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Range"), {
      target: { value: "7" },
    }),
  );
  expect(analyticsReads.at(-1)?.searchParams.get("platform")).toBe("youtube");
  view.unmount();
  render(app());
  await screen.findByRole("button", { name: "Refresh" });
  expect(screen.getByLabelText("Platform")).toHaveProperty("value", "youtube");
  expect(screen.getByLabelText("Range")).toHaveProperty("value", "7");
  expect(writes).toHaveLength(1);
});
