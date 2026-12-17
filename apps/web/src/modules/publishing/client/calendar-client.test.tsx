// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PublicationState,
  PublishingCalendarItem,
  PublishingCalendarPage,
} from "../contracts";
import { CalendarClient } from "./calendar-client";
import {
  actorCalendarTimeZone,
  calendarCurrentMonth,
  calendarMonthBounds,
  calendarPlacementDeepLink,
  calendarToday,
  instantIsInRange,
  mergeCalendarItems,
  normalizeCalendarTimeZone,
} from "./calendar-model";

const mock = vi.hoisted(() => ({
  workspace: {
    status: "ready" as string,
    actor: { id: "actor-a" } as { id: string; timezone?: string | null } | null,
    selectedWorkspace: { id: "workspace-a" } as { id: string } | null,
    generation: 1,
    preferenceVersion: 1,
  },
  search: "",
  realApi: false,
  sessionId: "calendar-session",
  clear: vi.fn(),
  request: vi.fn(),
  queueRequest: vi.fn(),
  refresh: vi.fn(),
  current: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: mock.sessionId,
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mock.search),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () =>
    Object.assign(mock.workspace, {
      current: mock.current,
      refresh: mock.refresh,
      clear: mock.clear,
    }),
}));
vi.mock("@/lib/client/api-fetch", async (original) => {
  const actual = await original<typeof import("@/lib/client/api-fetch")>();
  return {
    ...actual,
    useWorkspaceApi: () => {
      const api = actual.useWorkspaceApi();
      return mock.realApi ? api : { request: mock.request };
    },
  };
});
vi.mock("@/modules/planning/client/api", () => ({
  usePlanningFetch: () => mock.queueRequest,
}));

function item(
  overrides: Partial<PublishingCalendarItem> = {},
): PublishingCalendarItem {
  return {
    placementId: "10000000-0000-4000-8000-000000000001",
    revision: 1,
    state: "scheduled",
    reason: null,
    scheduledAt: "2026-03-08T07:30:00.000000Z",
    sourceTimeZone: "America/New_York",
    chosenOffset: "-04:00",
    displayDate: "2026-03-08",
    displayTime: "03:30:00",
    displayOffset: "-04:00",
    ...overrides,
  };
}
function utcItem(
  overrides: Partial<PublishingCalendarItem> = {},
): PublishingCalendarItem {
  return item({
    sourceTimeZone: "UTC",
    chosenOffset: "+00:00",
    scheduledAt: "2026-03-08T07:30:00.000000Z",
    displayDate: "2026-03-08",
    displayTime: "07:30:00",
    displayOffset: "+00:00",
    ...overrides,
  });
}
function page(
  items: PublishingCalendarItem[],
  nextCursor: string | null = null,
  displayTimeZone = "UTC",
  from = "2026-03-01T00:00:00Z",
  to = "2026-04-01T00:00:00Z",
  workspaceId = "workspace-a",
): PublishingCalendarPage & { preferenceVersion?: number } {
  return {
    preferenceVersion: mock.workspace.preferenceVersion,
    workspaceId,
    from,
    to,
    displayTimeZone,
    coverage: {
      dateBasis: "current_snapshot_scheduled_at",
      plannedDrafts: "unavailable",
    },
    items,
    nextCursor,
  };
}
function pageForRequest(
  path: string,
  items: PublishingCalendarItem[] = [],
  nextCursor: string | null = null,
): PublishingCalendarPage {
  const query = new URL(`https://local${path}`).searchParams;
  const result = page(
    items,
    nextCursor,
    query.get("timezone") ?? "UTC",
    query.get("from") ?? "2026-03-01T00:00:00Z",
    query.get("to") ?? "2026-04-01T00:00:00Z",
    mock.workspace.selectedWorkspace?.id ?? "workspace-a",
  );
  const state = query.get("state");
  return state === null
    ? result
    : { ...result, state: state as PublicationState };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("calendar model", () => {
  it("accepts only one exact placement UUID and bounded month for a Calendar deep link", () => {
    const placementId = "00000000-0000-4000-8000-000000000001";
    expect(
      calendarPlacementDeepLink(
        new URLSearchParams({ month: "2026-10", placementId }),
      ),
    ).toEqual({ year: 2026, month: 10, placementId });
    for (const search of [
      "month=2026-10",
      `month=2026-13&placementId=${placementId}`,
      `month=1999-12&placementId=${placementId}`,
      `month=2026-10&placementId=//other.example`,
      `month=2026-10&month=2026-11&placementId=${placementId}`,
      `month=2026-10&placementId=${placementId}&placementId=${placementId}`,
    ])
      expect(calendarPlacementDeepLink(new URLSearchParams(search))).toBeNull();
  });

  it("uses persisted actor zones, defaults only absent preferences and derives the local month", () => {
    expect(actorCalendarTimeZone(undefined)).toBe("UTC");
    expect(actorCalendarTimeZone(null)).toBe("UTC");
    expect(actorCalendarTimeZone("US/Eastern")).toBe("America/New_York");
    expect(actorCalendarTimeZone("invalid/timezone")).toBeNull();
    expect(actorCalendarTimeZone("")).toBeNull();
    expect(
      calendarCurrentMonth(
        "America/Los_Angeles",
        new Date("2026-02-01T00:30:00Z"),
      ),
    ).toEqual({ year: 2026, month: 1 });
  });

  it("uses half-open timezone month bounds through leap, year, and DST boundaries", () => {
    expect(calendarMonthBounds(2024, 2, "US/Eastern")).toEqual({
      start: "2024-02-01T05:00:00Z",
      end: "2024-03-01T05:00:00Z",
    });
    expect(normalizeCalendarTimeZone("US/Eastern")).toBe("America/New_York");
    expect(calendarMonthBounds(2026, 3, "America/New_York")).toEqual({
      start: "2026-03-01T05:00:00Z",
      end: "2026-04-01T04:00:00Z",
    });
    expect(calendarMonthBounds(2026, 12, "UTC")).toEqual({
      start: "2026-12-01T00:00:00Z",
      end: "2027-01-01T00:00:00Z",
    });
    expect(
      instantIsInRange(
        "2026-04-01T03:59:59.999999Z",
        "2026-03-01T05:00:00Z",
        "2026-04-01T04:00:00Z",
      ),
    ).toBe(true);
    expect(
      instantIsInRange(
        "2026-04-01T04:00:00Z",
        "2026-03-01T05:00:00Z",
        "2026-04-01T04:00:00Z",
      ),
    ).toBe(false);
  });
  it("computes Today in the display zone and keeps the highest placement revision", () => {
    expect(
      calendarToday("Pacific/Kiritimati", new Date("2026-01-01T12:30:00Z")),
    ).toBe("2026-01-02");
    const old = item({ revision: 1 });
    const current = item({
      revision: 4,
      state: "processing",
      reason: "sending",
    });
    const laterObservation = item({
      revision: 4,
      state: "published",
      reason: "sent",
    });
    const stale = item({ revision: 2, state: "scheduled" });
    expect(mergeCalendarItems([old], [laterObservation])).toEqual([
      laterObservation,
    ]);
    expect(mergeCalendarItems([current], [stale, laterObservation])).toEqual([
      laterObservation,
    ]);
    expect(mergeCalendarItems([current], [stale])).toEqual([current]);
  });
});

describe("Publishing calendar client", () => {
  beforeEach(() => {
    mock.workspace = {
      status: "ready",
      actor: { id: "actor-a" },
      selectedWorkspace: { id: "workspace-a" },
      generation: 1,
      preferenceVersion: 1,
    };
    mock.search = "";
    mock.realApi = false;
    mock.sessionId = "calendar-session";
    mock.current.mockImplementation(() => mock.workspace);
    mock.refresh.mockReset();
    mock.clear.mockReset();
    mock.refresh.mockResolvedValue(undefined);
    mock.request.mockReset();
    mock.queueRequest.mockReset();
    mock.queueRequest.mockResolvedValue({ items: [], nextCursor: null });
    mock.request.mockResolvedValue(page([]));
    vi.setSystemTime(new Date("2026-03-08T01:30:00Z"));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function installRealWorkspaceTransport() {
    mock.realApi = true;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      try {
        return new Response(
          JSON.stringify({ data: await mock.request(path, init) }),
          { status: 200 },
        );
      } catch (cause) {
        const status =
          cause && typeof cause === "object" && "status" in cause
            ? Number(cause.status)
            : 0;
        if (status >= 400)
          return new Response(
            JSON.stringify({
              error: {
                code: "CONFLICT",
                message:
                  cause instanceof Error ? cause.message : "Request refused",
              },
            }),
            { status },
          );
        throw cause;
      }
    });
  }

  const placementId = "d8556d7a-cf0c-466a-a0f3-a1095d5db68b",
    accountId = "a4dc97ad-7328-4e75-8d9c-7704da134383",
    mediaId = "9215c626-c42e-4741-b687-f8c289a45d83";
  function context() {
    return {
      workspaceId: mock.workspace.selectedWorkspace?.id,
      placementId,
      revision: 1,
      state: "scheduled",
      caption: "Private original caption",
      mode: "tiktok_direct",
      audience: "public",
      disclosures: ["synthetic_media"],
      scheduledAt: new Date(Date.now() + 3600000).toISOString(),
      timeZone: "UTC",
      chosenOffset: "+00:00",
      account: { id: accountId, label: "Original creator", revision: "1" },
      media: {
        id: mediaId,
        assetVersion: "1",
        durationMs: 12000,
        previewPath: `/api/workspaces/${mock.workspace.selectedWorkspace?.id}/creative/media/${mediaId}/preview?version=1`,
      },
      canCancel: true,
      canReschedule: true,
      reason: null,
      tiktokChoices: {
        allowComment: false,
        allowDuet: false,
        allowStitch: false,
        commercialContent: false,
        brandOrganic: false,
        brandContent: false,
      },
    };
  }
  function creator() {
    return {
      receiptId: "6e50e42d-d48a-42b9-bcbd-0a557a231be2",
      accountId,
      accountRevision: "1",
      digest: "b".repeat(64),
      observedAt: new Date().toISOString().replace("Z", "000Z"),
      expiresAt: new Date(Date.now() + 300000)
        .toISOString()
        .replace("Z", "000Z"),
      creator: {
        username: "real_creator",
        nickname: "Original creator",
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 60,
      },
    };
  }
  it.each(["success", "failure", "page-two-target", "reload-failure"] as const)(
    "reloads after genuine cancellation while an obsolete continuation has %s",
    async (mode) => {
      mock.workspace.selectedWorkspace = {
        id: "78e172d1-d40a-462e-a817-f328960d2bc2",
      };
      const cancellation = deferred<unknown>();
      const oldContinuation = deferred<PublishingCalendarPage>();
      const freshFirstPage = deferred<PublishingCalendarPage>();
      const freshRetry = deferred<PublishingCalendarPage>();
      const freshContinuation = deferred<PublishingCalendarPage>();
      let cancelled = false;
      let firstPages = 0;
      const later = (index: number) =>
        utcItem({
          placementId: `c0000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`,
          displayDate: "2026-03-09",
          scheduledAt: "2026-03-09T07:30:00.000000Z",
        });
      const initialItems =
        mode === "page-two-target"
          ? Array.from({ length: 50 }, (_, index) => later(index))
          : [
              utcItem({ placementId }),
              ...Array.from({ length: 49 }, (_, index) => later(index)),
            ];
      mock.request.mockImplementation(async (path: string) => {
        if (path.includes("/calendar?")) {
          const cursor = new URL(path, "https://local").searchParams.get(
            "cursor",
          );
          if (cursor === "old-page-two" && mode === "page-two-target")
            return pageForRequest(
              path,
              [utcItem({ placementId })],
              "old-page-three",
            );
          if (cursor === "old-page-two" || cursor === "old-page-three")
            return oldContinuation.promise;
          if (cursor === "fresh-page-two") return freshContinuation.promise;
          if (cursor) throw Error("Unexpected cursor");
          if (++firstPages === 1)
            return pageForRequest(path, initialItems, "old-page-two");
          return firstPages === 2 ? freshFirstPage.promise : freshRetry.promise;
        }
        if (path.endsWith("/delivery"))
          return {
            operationId: "test",
            version: "1",
            state: cancelled ? "cancelled" : "scheduled",
          };
        if (path.endsWith("/editor"))
          return { ...context(), scheduledAt: utcItem().scheduledAt };
        if (path.endsWith("/tiktok-creator-review")) return creator();
        if (path.endsWith("/cancel")) return cancellation.promise;
        throw Error(`Unexpected request ${path}`);
      });
      render(<CalendarClient />);
      await screen.findByRole("button", { name: "Load more placements" });
      if (mode === "page-two-target") {
        fireEvent.click(
          screen.getByRole("button", { name: "Load more placements" }),
        );
        await screen.findByText("1 placement");
      }
      fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Manage schedule" }),
      );
      const read = await screen.findByRole("button", {
        name: "Read latest TikTok creator details",
      });
      vi.useFakeTimers();
      try {
        await act(async () => fireEvent.click(read));
        fireEvent.change(screen.getByLabelText("TikTok privacy"), {
          target: { value: "PUBLIC_TO_EVERYONE" },
        });
        fireEvent.click(screen.getByLabelText(/By posting, I agree/));
        fireEvent.click(
          screen.getByRole("button", { name: "Cancel saved placement" }),
        );
        fireEvent.click(
          screen.getByRole("button", { name: "Load more placements" }),
        );
        const oldRequest = mock.request.mock.calls.find(([path]) =>
          path.includes(
            mode === "page-two-target"
              ? "cursor=old-page-three"
              : "cursor=old-page-two",
          ),
        );
        if (!oldRequest) throw Error("Held continuation missing");
        const oldSignal = oldRequest[1].signal as AbortSignal;
        await act(async () => vi.advanceTimersByTimeAsync(300001));
        expect(
          screen.getByRole("button", { name: "Cancel saved placement" }),
        ).toHaveProperty("disabled", true);
        cancelled = true;
        await act(async () =>
          cancellation.resolve({
            placementId,
            revision: 1,
            state: "cancelled",
          }),
        );
        expect(firstPages).toBe(2);
        expect(oldSignal.aborted).toBe(true);
        expect(screen.queryByText("Private original caption")).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Load more placements" }),
        ).toBeNull();
        if (mode === "failure")
          await act(async () =>
            oldContinuation.reject(Error("Obsolete page failed")),
          );
        else
          await act(async () =>
            oldContinuation.resolve(
              pageForRequest(oldRequest[0], [
                utcItem({
                  placementId,
                  revision: 99,
                  reason: "Obsolete scheduled row",
                }),
              ]),
            ),
          );
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByText(/Obsolete scheduled row/)).toBeNull();
        const freshPath = mock.request.mock.calls.filter(
          ([path]) =>
            path.includes("/calendar?") &&
            !new URL(path, "https://local").searchParams.has("cursor"),
        )[1][0];
        const freshItems =
          mode === "page-two-target"
            ? initialItems
            : [
                utcItem({
                  placementId,
                  state: "cancelled",
                  reason: "cancelled_by_member",
                }),
                ...initialItems.slice(1),
              ];
        if (mode === "reload-failure") {
          await act(async () =>
            freshFirstPage.reject(Error("Fresh read unavailable")),
          );
          expect(screen.getByRole("alert").textContent).toContain(
            "Calendar could not load.",
          );
          expect(screen.queryByText(/07:30:00 .* · scheduled/)).toBeNull();
          const retry = screen.getByRole("button", { name: "Retry" });
          fireEvent.click(retry);
          fireEvent.click(retry);
          expect(firstPages).toBe(3);
          await act(async () =>
            freshRetry.resolve(
              pageForRequest(freshPath, freshItems, "fresh-page-two"),
            ),
          );
        } else {
          await act(async () =>
            freshFirstPage.resolve(
              pageForRequest(freshPath, freshItems, "fresh-page-two"),
            ),
          );
        }
        if (mode !== "page-two-target")
          expect(screen.getByText(/07:30:00 .* · cancelled/)).toBeTruthy();
        else
          expect(screen.queryByText("No placements on this day.")).toBeNull();
        const more = screen.getByRole("button", {
          name: "Load more placements",
        });
        fireEvent.click(more);
        fireEvent.click(more);
        const freshReads = mock.request.mock.calls.filter(([path]) =>
          path.includes("cursor=fresh-page-two"),
        );
        expect(freshReads).toHaveLength(1);
        const extra =
          mode === "page-two-target"
            ? utcItem({
                placementId,
                state: "cancelled",
                reason: "cancelled_by_member",
              })
            : later(50);
        await act(async () =>
          freshContinuation.resolve(pageForRequest(freshReads[0][0], [extra])),
        );
        expect(screen.getByText(/07:30:00 .* · cancelled/)).toBeTruthy();
        expect(screen.queryByText(/07:30:00 .* · scheduled/)).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Load more placements" }),
        ).toBeNull();
        const reads = mock.request.mock.calls.filter(([path]) =>
          path.includes("/calendar?"),
        );
        expect(reads).toHaveLength(
          mode === "page-two-target" || mode === "reload-failure" ? 5 : 4,
        );
        expect(
          screen.getByRole("button", { name: /2026-03-09/ }).textContent,
        ).toContain("50 placements");
        expect(
          mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
        ).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["workspace", "actor", "month", "timezone", "offline"] as const)(
    "keeps a confirmed old cancellation and obsolete cursor out of a changed %s scope",
    async (change) => {
      mock.workspace.selectedWorkspace = {
        id: "78e172d1-d40a-462e-a817-f328960d2bc2",
      };
      const cancellation = deferred<unknown>();
      const continuation = deferred<PublishingCalendarPage>();
      mock.request.mockImplementation(async (path: string) => {
        if (path.includes("/calendar?")) {
          if (new URL(path, "https://local").searchParams.has("cursor"))
            return continuation.promise;
          const first =
            mock.request.mock.calls.filter(
              ([called]) =>
                called.includes("/calendar?") &&
                !new URL(called, "https://local").searchParams.has("cursor"),
            ).length === 1;
          return pageForRequest(
            path,
            first ? [utcItem({ placementId })] : [],
            first ? "old-cursor" : null,
          );
        }
        if (path.endsWith("/editor"))
          return { ...context(), scheduledAt: utcItem().scheduledAt };
        if (path.endsWith("/delivery"))
          return { operationId: "test", version: "1", state: "scheduled" };
        if (path.endsWith("/cancel")) return cancellation.promise;
        throw Error(`Unexpected request ${path}`);
      });
      const view = render(<CalendarClient />);
      await screen.findByText("1 placement");
      fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Manage schedule" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Cancel saved placement" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Load more placements" }),
      );
      const oldPage = mock.request.mock.calls.find(([path]) =>
        path.includes("cursor=old-cursor"),
      );
      if (!oldPage) throw Error("Old continuation missing");
      if (change === "workspace") {
        mock.workspace = {
          ...mock.workspace,
          selectedWorkspace: { id: "workspace-b" },
          generation: 2,
        };
        view.rerender(<CalendarClient />);
      } else if (change === "actor") {
        mock.workspace = {
          ...mock.workspace,
          actor: { id: "actor-b" },
          generation: 2,
        };
        view.rerender(<CalendarClient />);
      } else if (change === "offline") {
        mock.workspace = { ...mock.workspace, status: "error" };
        view.rerender(<CalendarClient />);
      } else if (change === "month")
        fireEvent.click(screen.getByTitle("Next month"));
      else
        fireEvent.change(screen.getByLabelText("Display timezone"), {
          target: { value: "Asia/Tokyo" },
        });
      const firstPageReads = () =>
        mock.request.mock.calls.filter(
          ([path]) =>
            path.includes("/calendar?") &&
            !new URL(path, "https://local").searchParams.has("cursor"),
        );
      if (change !== "offline")
        await waitFor(() => expect(firstPageReads()).toHaveLength(2));
      expect(screen.queryByText("Private original caption")).toBeNull();
      expect((oldPage[1].signal as AbortSignal).aborted).toBe(true);
      await act(async () =>
        cancellation.resolve({ placementId, revision: 1, state: "cancelled" }),
      );
      await act(async () =>
        continuation.resolve(
          pageForRequest(oldPage[0], [
            utcItem({ placementId, reason: "Old scope cursor" }),
          ]),
        ),
      );
      expect(firstPageReads()).toHaveLength(change === "offline" ? 1 : 2);
      expect(screen.queryByText(/Old scope cursor/)).toBeNull();
      expect(screen.queryByText(/07:30:00 .* · scheduled/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Load more placements" }),
      ).toBeNull();
    },
  );

  it.each(["single", "concurrent", "concurrent-with-page"])(
    "retains other cancellation ownership across first receipt %s",
    async (mode) => {
      installRealWorkspaceTransport();
      const otherId = "df3af9d3-35f0-4bd1-a5ab-c01fb4037b59";
      mock.workspace.selectedWorkspace = {
        id: "78e172d1-d40a-462e-a817-f328960d2bc2",
      };
      const requests = new Map(
        [placementId, otherId].map((id) => [id, deferred<unknown>()]),
      );
      const done = new Set<string>();
      const more = deferred<unknown>();
      const rows = () =>
        [placementId, otherId].map((id, i) =>
          utcItem({
            placementId: id,
            scheduledAt: `2026-03-08T0${7 + i}:30:00.000000Z`,
            displayTime: `0${7 + i}:30:00`,
            ...(done.has(id)
              ? { state: "cancelled", reason: "cancelled_by_member" }
              : {}),
          }),
        );
      const later = Array.from({ length: 48 }, (_, i) =>
        utcItem({
          placementId: `c0000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
          displayDate: "2026-03-09",
          scheduledAt: "2026-03-09T07:30:00.000000Z",
        }),
      );
      let firstPages = 0;
      const refresh = deferred<PublishingCalendarPage>();
      const ack = (id: string) => ({
        placementId: id,
        revision: 1,
        state: "cancelled",
      });
      const signals = new Map<string, AbortSignal>();
      mock.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.includes("/calendar?")) {
            if (path.includes("cursor=")) return more.promise;
            firstPages++;
            if (firstPages === 2) return refresh.promise;
            return mode === "concurrent-with-page"
              ? pageForRequest(path, [...rows(), ...later], "continue")
              : pageForRequest(path, rows());
          }
          if (path.endsWith("/delivery"))
            return { operationId: "test", version: "1", state: "scheduled" };
          if (path.endsWith("/editor")) {
            const row = rows().find((row) => path.includes(row.placementId));
            if (!row) throw Error("Unknown editor target");
            return {
              ...context(),
              placementId: row.placementId,
              scheduledAt: row.scheduledAt,
              caption: `Edit ${row.placementId}`,
            };
          }
          if (path.endsWith("/cancel")) {
            const id = JSON.parse(String(init?.body)).placementId;
            if (!init?.signal) throw Error("Scoped signal missing");
            signals.set(id, init.signal);
            const command = requests.get(id);
            if (!command) throw Error("Unknown command target");
            return command.promise;
          }
          throw Error(`Unexpected request ${path}`);
        },
      );
      render(<CalendarClient />);
      await screen.findByText("2 placements");
      fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
      const manage = await screen.findAllByRole("button", {
        name: "Manage schedule",
      });
      for (const button of manage) fireEvent.click(button);
      await screen.findByText(`Edit ${otherId}`);
      await screen.findByText(`Edit ${placementId}`);
      const cancel = screen.getAllByRole("button", {
        name: "Cancel saved placement",
      });
      fireEvent.click(cancel[0]);
      if (mode !== "single") fireEvent.click(cancel[1]);
      if (mode === "concurrent-with-page")
        fireEvent.click(
          screen.getByRole("button", { name: "Load more placements" }),
        );
      const resolve = async (id: string) => {
        done.add(id);
        const command = requests.get(id);
        if (!command) throw Error("Unknown completion target");
        await act(async () => command.resolve(ack(id)));
      };
      await resolve(placementId);
      if (mode !== "single") {
        expect(firstPages).toBe(1);
        expect(signals.get(otherId)?.aborted).toBe(false);
        expect(screen.getByText(`Edit ${otherId}`)).toBeTruthy();
        expect(screen.getByText(/Previous states remain visible/)).toBeTruthy();
        await resolve(otherId);
      }
      const fresh = mock.request.mock.calls.filter(
        ([p]) => p.includes("/calendar?") && !p.includes("cursor="),
      )[1][0];
      expect(firstPages).toBe(2);
      await act(async () =>
        refresh.resolve(
          pageForRequest(
            fresh,
            mode === "concurrent-with-page" ? [...rows(), ...later] : rows(),
            mode === "concurrent-with-page" ? "fresh" : null,
          ),
        ),
      );
      expect(screen.getByText(/07:30:00 .* · cancelled/)).toBeTruthy();
      if (mode === "single") {
        expect(screen.getByText(/08:30:00 .* · scheduled/)).toBeTruthy();
        return;
      }
      const cursorCall = mock.request.mock.calls.find(([p]) =>
        p.includes("cursor="),
      );
      if (cursorCall)
        await act(async () => more.resolve(pageForRequest(cursorCall[0])));
      const actual = {
        firstPages,
        secondUpdated: !!screen.queryByText(/08:30:00 .* · cancelled/),
        secondStale: !!screen.queryByText(/08:30:00 .* · scheduled/),
        posts: signals.size,
      };
      expect(actual).toEqual({
        firstPages: 2,
        secondUpdated: true,
        secondStale: false,
        posts: 2,
      });
    },
  );
  async function mountSiblingCommands(publicationState?: PublicationState) {
    installRealWorkspaceTransport();
    mock.workspace.selectedWorkspace = {
      id: "78e172d1-d40a-462e-a817-f328960d2bc2",
    };
    const otherId = "df3af9d3-35f0-4bd1-a5ab-c01fb4037b59";
    const commands = new Map(
      [placementId, otherId].map((id) => [id, deferred<unknown>()]),
    );
    const done = new Set<string>();
    const failReads = new Set<string>();
    const ineligible = new Set<string>();
    const signals = new Map<string, AbortSignal>();
    let firstPages = 0;
    const rows = () =>
      [placementId, otherId].map((id, index) =>
        utcItem({
          placementId: id,
          displayTime: `0${7 + index}:30:00`,
          ...(done.has(id)
            ? { state: "cancelled", reason: "cancelled_by_member" }
            : {}),
        }),
      );
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.includes("/calendar?")) {
          firstPages++;
          const filter = new URL(path, "https://local").searchParams.get(
            "state",
          );
          return pageForRequest(
            path,
            rows().filter((row) => !filter || row.state === filter),
          );
        }
        if (path.endsWith("/delivery"))
          return { operationId: "test", version: "1", state: "scheduled" };
        if (path.endsWith("/editor")) {
          const id = path.includes(otherId) ? otherId : placementId;
          if (failReads.has(id)) throw Error("Current placement read failed");
          return {
            ...context(),
            placementId: id,
            caption: `Edit ${id}`,
            scheduledAt: utcItem().scheduledAt,
            ...(done.has(id)
              ? { state: "cancelled", canCancel: false, canReschedule: false }
              : ineligible.has(id)
                ? {
                    canCancel: false,
                    canReschedule: false,
                    reason: "Content may have started.",
                  }
                : {}),
          };
        }
        if (path.endsWith("/cancel")) {
          const id = String(JSON.parse(String(init?.body)).placementId);
          const pending = commands.get(id);
          if (!pending || !init?.signal) throw Error("Expected scoped command");
          signals.set(id, init.signal);
          return pending.promise;
        }
        throw Error(`Unexpected sibling request ${path}`);
      },
    );
    const view = render(<CalendarClient />);
    await screen.findByText("2 placements");
    if (publicationState) {
      await act(async () =>
        fireEvent.change(screen.getByLabelText("Publication state"), {
          target: { value: publicationState },
        }),
      );
      await screen.findByText("2 placements");
    }
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    for (const button of await screen.findAllByRole("button", {
      name: "Manage schedule",
    }))
      fireEvent.click(button);
    await screen.findByText(`Edit ${otherId}`);
    const cancel = screen.getAllByRole("button", {
      name: "Cancel saved placement",
    });
    fireEvent.click(cancel[0]);
    fireEvent.click(cancel[1]);
    const complete = async (id: string) => {
      const pending = commands.get(id);
      if (!pending) throw Error("Expected pending completion");
      done.add(id);
      await act(async () =>
        pending.resolve({ placementId: id, revision: 1, state: "cancelled" }),
      );
    };
    return {
      otherId,
      commands,
      done,
      failReads,
      ineligible,
      signals,
      view,
      complete,
      firstPages: () => firstPages,
    };
  }

  it.each([
    "exact retry",
    "current readback",
    "terminal refusal",
    "closed day",
    "different day",
  ] as const)(
    "keeps a sibling's uncertain command recoverable through %s with real scoped transport",
    async (recovery) => {
      const h = await mountSiblingCommands();
      await h.complete(placementId);
      expect(h.firstPages()).toBe(1);
      expect(h.signals.get(h.otherId)?.aborted).toBe(false);
      const pending = h.commands.get(h.otherId);
      if (!pending) throw Error("Second command missing");
      await act(async () =>
        pending.reject(
          recovery === "terminal refusal"
            ? Object.assign(Error("Current cancellation was refused"), {
                status: 409,
              })
            : Error("Cancellation response lost"),
        ),
      );
      if (recovery === "terminal refusal") {
        await screen.findByText(/07:30:00 .* · cancelled/);
        expect(screen.getByText(/08:30:00 .* · scheduled/)).toBeTruthy();
        expect(h.firstPages()).toBe(2);
        expect(screen.queryByText(/Previous states remain visible/)).toBeNull();
        expect(
          mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
        ).toHaveLength(2);
        return;
      }
      await screen.findByRole("button", { name: "Retry saved cancellation" });
      expect(h.firstPages()).toBe(1);
      if (recovery === "current readback") {
        h.done.add(h.otherId);
        fireEvent.click(
          screen.getByRole("button", { name: "Reload saved placement" }),
        );
      } else {
        if (recovery === "closed day")
          fireEvent.click(screen.getByRole("button", { name: "Close" }));
        else if (recovery === "different day")
          fireEvent.click(screen.getByRole("button", { name: /2026-03-09/ }));
        else {
          fireEvent.click(
            screen.getByRole("button", { name: "Close schedule editor" }),
          );
          h.failReads.add(h.otherId);
          fireEvent.click(
            screen.getAllByRole("button", { name: "Manage schedule" })[1],
          );
          await screen.findByText("Current placement read failed");
        }
        expect(h.firstPages()).toBe(1);
        if (recovery !== "exact retry")
          expect(screen.getByText(`Edit ${h.otherId}`)).toBeTruthy();
        const retry = screen.getByRole("button", {
          name: "Retry saved cancellation",
        });
        h.commands.set(h.otherId, deferred<unknown>());
        fireEvent.click(retry);
        fireEvent.click(retry);
        await h.complete(h.otherId);
        const writes = mock.request.mock.calls.filter(
          ([path, init]) =>
            path.endsWith("/cancel") &&
            JSON.parse(String(init?.body)).placementId === h.otherId,
        );
        expect(writes).toHaveLength(2);
        expect(writes[1][1].body).toBe(writes[0][1].body);
      }
      if (recovery === "closed day" || recovery === "different day") {
        await screen.findByText("2 placements");
        fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
      }
      await screen.findByText(/08:30:00 .* · cancelled/);
      expect(h.firstPages()).toBe(2);
      expect(screen.queryByText(/08:30:00 .* · scheduled/)).toBeNull();
      expect(screen.queryByText(/Previous states remain visible/)).toBeNull();
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
      ).toHaveLength(recovery === "current readback" ? 2 : 3);
    },
  );

  it.each(["session", "workspace", "unmount"] as const)(
    "cleans up sibling command ownership after %s replacement without accepting an obsolete completion",
    async (change) => {
      const h = await mountSiblingCommands();
      await h.complete(placementId);
      expect(h.firstPages()).toBe(1);
      const readsBeforeReplacement = h.firstPages();
      if (change === "unmount") h.view.unmount();
      else {
        if (change === "session") mock.sessionId = "new-calendar-session";
        else
          mock.workspace = {
            ...mock.workspace,
            generation: 2,
            selectedWorkspace: { id: "workspace-b" },
          };
        h.view.rerender(<CalendarClient />);
      }
      if (change === "unmount")
        expect(h.firstPages()).toBe(readsBeforeReplacement);
      const before = h.firstPages();
      await h.complete(h.otherId);
      expect(h.firstPages()).toBe(before);
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
      ).toHaveLength(2);
      expect(screen.queryByText(`Edit ${h.otherId}`)).toBeNull();
    },
  );

  it.each([0, 408, 503])(
    "sends the exact uncertain cancellation retry after a same-version ineligible read following status %s",
    async (status) => {
      const h = await mountSiblingCommands();
      await h.complete(placementId);
      const pending = h.commands.get(h.otherId);
      if (!pending) throw Error("Missing sibling command");
      await act(async () =>
        pending.reject(
          status
            ? Object.assign(Error("Reply uncertain"), { status })
            : Error("Reply uncertain"),
        ),
      );
      await screen.findByRole("button", { name: "Retry saved cancellation" });
      h.ineligible.add(h.otherId);
      fireEvent.click(
        screen.getByRole("button", { name: "Reload saved placement" }),
      );
      await screen.findByText("Content may have started.");
      expect(h.firstPages()).toBe(1);
      h.commands.set(h.otherId, deferred<unknown>());
      fireEvent.click(
        screen.getByRole("button", { name: "Retry saved cancellation" }),
      );
      const writes = mock.request.mock.calls.filter(
        ([path, init]) =>
          path.endsWith("/cancel") &&
          JSON.parse(String(init?.body)).placementId === h.otherId,
      );
      expect(writes).toHaveLength(2);
      expect(writes[1][1].body).toBe(writes[0][1].body);
      await h.complete(h.otherId);
      await screen.findByText(/08:30:00 .* · cancelled/);
      expect(h.firstPages()).toBe(2);
      expect(screen.queryByText(/Previous states remain visible/)).toBeNull();
    },
  );

  it("releases readback after the original ineligible cancellation retry receives a definitive refusal", async () => {
    const h = await mountSiblingCommands();
    await h.complete(placementId);
    const original = h.commands.get(h.otherId);
    if (!original) throw Error("Missing original cancellation");
    await act(async () => original.reject(Error("Reply lost")));
    await screen.findByRole("button", { name: "Retry saved cancellation" });
    h.ineligible.add(h.otherId);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved placement" }),
    );
    await screen.findByText("Content may have started.");
    const retry = deferred<unknown>();
    h.commands.set(h.otherId, retry);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry saved cancellation" }),
    );
    expect(
      mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
    ).toHaveLength(3);
    await act(async () =>
      retry.reject(
        Object.assign(Error("Cancellation is no longer eligible"), {
          status: 409,
        }),
      ),
    );
    await screen.findByText(/07:30:00 .* · cancelled/);
    expect(screen.getByText(/08:30:00 .* · scheduled/)).toBeTruthy();
    expect(h.firstPages()).toBe(2);
    expect(
      screen.queryByRole("button", { name: "Retry saved cancellation" }),
    ).toBeNull();
    expect(screen.queryByText(/Previous states remain visible/)).toBeNull();
  });

  async function prepareMixedReview(
    phase = "normal",
    holdConfirmation = false,
    nextDay = false,
  ) {
    const date = nextDay ? "2026-03-09" : "2026-03-08";
    installRealWorkspaceTransport();
    const otherId = "df3af9d3-35f0-4bd1-a5ab-c01fb4037b59";
    mock.workspace.selectedWorkspace = {
      id: "78e172d1-d40a-462e-a817-f328960d2bc2",
    };
    const requests = new Map(
      [placementId, otherId].map((id) => [id, deferred<unknown>()]),
    );
    const done = new Set<string>(),
      blocked = new Set<string>();
    const more = deferred<unknown>(),
      refresh = deferred<unknown>();
    let draft = false,
      confirmed = false;
    const rows = () =>
      [placementId, otherId].map((id, i) =>
        utcItem({
          placementId: id,
          scheduledAt: `2026-03-08T0${7 + i}:30:00.000000Z`,
          displayTime: `0${7 + i}:30:00`,
          ...(id === otherId && draft
            ? {
                revision: 2,
                state: confirmed ? "scheduled" : "draft",
                reason: confirmed ? null : "reschedule_requires_approval",
                displayDate: date,
                scheduledAt: date + "T09:30:00.000000Z",
                displayTime: "09:30:00",
              }
            : {}),
          ...(done.has(id)
            ? { state: "cancelled", reason: "cancelled_by_member" }
            : {}),
        }),
      );
    const later = Array.from({ length: 48 }, (_, i) =>
      utcItem({
        placementId: `c0000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
        displayDate: "2026-03-09",
        scheduledAt: "2026-03-09T07:30:00.000000Z",
      }),
    );
    const ack = (id: string) => ({
      placementId: id,
      revision: 1,
      state: "cancelled",
    });
    const signals = new Map<string, AbortSignal>();
    const pages: { path: string; signal: AbortSignal }[] = [];
    const posts: { body: string; id: string }[] = [];
    mock.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.includes("/calendar?")) {
          if (path.includes("cursor=")) return more.promise;
          if (!init?.signal) throw Error("Scoped calendar signal missing");
          pages.push({ path, signal: init.signal });
          if (pages.length === 2 && phase === "review") return refresh.promise;
          return pageForRequest(path, [...rows(), ...later], "continue");
        }
        if (path.endsWith("/delivery"))
          return { operationId: "test", version: "1", state: "scheduled" };
        if (path.endsWith("/editor")) {
          const row = rows().find((row) => path.includes(row.placementId));
          if (!row) throw Error("Unknown reviewed placement");
          return {
            ...context(),
            mode: "youtube_shorts",
            tiktokChoices: null,
            placementId: row.placementId,
            revision: row.revision,
            state: row.state,
            scheduledAt: row.scheduledAt,
            caption: `Edit ${row.placementId}`,
            ...(blocked.has(row.placementId)
              ? {
                  canCancel: false,
                  canReschedule: false,
                  reason:
                    "Publishing has started or its delivery state is ambiguous.",
                }
              : {}),
            ...(done.has(row.placementId)
              ? { state: "cancelled", canCancel: false, canReschedule: false }
              : {}),
          };
        }
        if (path.endsWith("/confirm")) {
          const body = String(init?.body);
          posts.push({ body, id: otherId });
          if (holdConfirmation) {
            const pending = requests.get(otherId);
            if (!pending || !init?.signal)
              throw Error("Confirmation transport missing");
            signals.set(otherId, init.signal);
            const receipt = await pending.promise;
            confirmed = true;
            return receipt;
          }
          confirmed = true;
          return {
            placementId: otherId,
            revision: 2,
            state: "scheduled",
            scheduledAt: "2026-03-08T09:30:00.000000Z",
            jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
          };
        }
        if (path.endsWith("/cancel") || path.endsWith("/reschedule/review")) {
          const id = JSON.parse(String(init?.body)).placementId;
          posts.push({ body: String(init?.body), id });
          if (!init?.signal) throw Error("Scoped review signal missing");
          signals.set(id, init.signal);
          const pending = requests.get(id);
          if (!pending) throw Error("Unknown review request");
          return pending.promise;
        }
        throw Error(`Unexpected request ${path}`);
      },
    );
    const view = render(<CalendarClient />);
    await screen.findByText("2 placements");
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    const manage = await screen.findAllByRole("button", {
      name: "Manage schedule",
    });
    for (const button of manage) fireEvent.click(button);
    await screen.findByText(`Edit ${otherId}`);
    await screen.findByText(`Edit ${placementId}`);
    const cancel = screen.getAllByRole("button", {
      name: "Cancel saved placement",
    });
    if (phase !== "solo") fireEvent.click(cancel[0]);
    if (phase === "review" || phase === "solo") {
      const inputs = screen.getAllByLabelText("New local publishing time");
      fireEvent.change(inputs[1], { target: { value: date + "T09:30" } });
      fireEvent.click(
        screen.getAllByRole("button", {
          name: "Review new publishing time",
        })[1],
      );
    } else fireEvent.click(cancel[1]);
    expect(posts).toHaveLength(phase === "solo" ? 1 : 2);
    const resolve = async (id: string) => {
      done.add(id);
      const pending = requests.get(id);
      if (!pending) throw Error("Unknown cancellation");
      await act(async () => pending.resolve(ack(id)));
    };
    const reject = async (id: string, status = 0) => {
      const pending = requests.get(id);
      if (!pending) throw Error("Unknown rejection");
      await act(async () =>
        pending.reject(
          Object.assign(new Error("unknown or declined"), { status }),
        ),
      );
    };
    const review = async () => {
      draft = true;
      const pending = requests.get(otherId);
      if (!pending) throw Error("Unknown review completion");
      await act(async () =>
        pending.resolve({
          placementId: otherId,
          revision: 2,
          state: "draft",
          digest: "d".repeat(64),
          expiresAt: "2026-03-08T01:35:00Z",
          accountLabel: "Original creator",
          snapshot: {
            scheduledAt: date + "T09:30:00Z",
            timeZone: "UTC",
            chosenOffset: "+00:00",
            caption: `Edit ${otherId}`,
            disclosures: ["synthetic_media"],
          },
        }),
      );
    };
    return {
      view,
      review,
      setDraft: (value: boolean) => {
        draft = value;
      },
      resolve,
      reject,
      posts,
      requests,
      signals,
      pages,
      rows,
      later,
      blocked,
      more,
      refresh,
      otherId,
    };
  }

  it.each([
    "lost across days",
    "failed read",
    "editor first",
    "calendar first",
    "draft before old page",
    "old page before draft",
    "confirmed by another reader",
    "close after old page",
  ] as const)(
    "uses current placement evidence across calendar and editor replies: %s",
    async (mode) => {
      const nextDay = mode === "lost across days" || mode === "editor first";
      const h = await prepareMixedReview("review", false, nextDay);
      await h.resolve(placementId);
      const old = h.rows();
      const page = async (items: ReturnType<typeof h.rows>) =>
        act(async () =>
          h.refresh.resolve(pageForRequest(h.pages[1].path, items)),
        );
      if (mode === "close after old page") {
        await h.review();
        await page(old);
      } else {
        await h.reject(h.otherId);
        expect(h.pages).toHaveLength(2);
        h.setDraft(true);
        const current = h.rows();
        const reload = () =>
          act(async () =>
            fireEvent.click(
              screen.getByRole("button", { name: "Reload saved placement" }),
            ),
          );
        if (mode === "failed read")
          await act(async () =>
            h.refresh.reject(Error("Unavailable calendar")),
          );
        if (mode === "old page before draft") await page(old);
        const editorStale =
          mode === "editor first" || mode === "calendar first";
        if (editorStale) h.setDraft(false);
        if (mode === "calendar first" || mode === "lost across days")
          await page(current);
        await reload();
        if (mode === "editor first") await page(current);
        if (mode === "draft before old page") await page(old);
        if (mode === "confirmed by another reader") {
          await page(
            current.map((row) =>
              row.placementId === h.otherId
                ? { ...row, state: "scheduled", reason: null }
                : row,
            ),
          );
          expect(
            (
              screen.queryByRole("button", {
                name: "Cancel unconfirmed review",
              }) as HTMLButtonElement | null
            )?.disabled,
          ).not.toBe(false);
          expect(screen.getByText(/09:30:00 .* · scheduled/)).toBeTruthy();
          return;
        }
        expect(
          (
            screen.queryByRole("button", {
              name: "Cancel saved placement",
            }) as HTMLButtonElement | null
          )?.disabled,
        ).not.toBe(false);
        expect(
          screen.queryByRole("button", { name: "Confirm new publishing time" }),
        ).toBeNull();
        if (editorStale) {
          h.setDraft(true);
          await reload();
        }
        expect(
          screen.getByRole("button", { name: "Cancel unconfirmed review" }),
        ).toHaveProperty("disabled", false);
      }
      expect(screen.queryByText(/08:30:00 .* · scheduled/)).toBeNull();
      expect(screen.getByText(/09:30:00 .* · Planned draft/)).toBeTruthy();
      if (nextDay)
        expect(
          screen.getByText("Saved placement editor for 2026-03-09."),
        ).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Close schedule editor" }),
      );
      expect(screen.queryByText(/08:30:00 .* · scheduled/)).toBeNull();
      expect(h.posts).toHaveLength(2);
    },
  );

  it("refreshes a saved draft without a sibling command and retires the earlier time on close", async () => {
    const h = await prepareMixedReview("solo");
    await h.review();
    expect(h.pages).toHaveLength(2);
    const button = screen.getByRole("button", {
      name: "Confirm new publishing time",
    });
    const editor = button.closest(
      "section[aria-label='Manage saved placement']",
    );
    if (!editor) throw Error("Missing retained review");
    fireEvent.click(
      within(editor as HTMLElement).getByRole("button", {
        name: "Close schedule editor",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Confirm new publishing time" }),
    ).toBeNull();
    expect(screen.getByText(/09:30:00 .* · Planned draft/)).toBeTruthy();
    expect(h.posts).toHaveLength(1);
  });

  it.each(["cancel-first", "review-first", "solo"])(
    "a real command result stays confirmable with %s",
    async (mode) => {
      const h = await prepareMixedReview(mode === "solo" ? "solo" : "review");
      expect(h.posts.at(-1)?.id).toBe(h.otherId);
      const originalReview = h.posts.at(-1);
      if (!originalReview) throw Error("Review submission missing");
      expect(JSON.parse(originalReview.body)).toMatchObject({
        localDateTime: "2026-03-08T09:30",
        expectedRevision: 1,
        chosenOffset: "+00:00",
        timeZone: "UTC",
      });
      if (mode === "cancel-first") {
        await h.resolve(placementId);
        expect(h.pages).toHaveLength(1);
        expect(h.signals.get(h.otherId)?.aborted).toBe(false);
      }
      await h.review();
      if (mode === "review-first") {
        expect(
          screen.getByRole("button", { name: "Confirm new publishing time" }),
        ).toBeTruthy();
        await h.resolve(placementId);
      }
      if (mode !== "solo") {
        expect(h.pages).toHaveLength(2);
        await act(async () =>
          h.refresh.resolve(
            pageForRequest(h.pages[1].path, [...h.rows(), ...h.later]),
          ),
        );
      }
      const confirm = !!screen.queryByRole("button", {
        name: "Confirm new publishing time",
      });

      expect(confirm).toBe(true);
      expect(h.posts).toHaveLength(mode === "solo" ? 1 : 2);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm new publishing time" }),
      );
      await waitFor(() =>
        expect(h.posts).toHaveLength(mode === "solo" ? 2 : 3),
      );
      const submitted = h.posts.at(-1);
      if (!submitted) throw Error("Confirmation submission missing");
      expect(JSON.parse(submitted.body)).toMatchObject({
        placementId: h.otherId,
        expectedRevision: 2,
        reviewDigest: "d".repeat(64),
      });
      expect(JSON.parse(submitted.body).requestKey).not.toBe(
        JSON.parse(originalReview.body).requestKey,
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Confirm new publishing time" }),
        ).toBeNull(),
      );
    },
  );

  it.each(["day", "calendar close", "editor close"] as const)(
    "retires a completed review pin on deliberate %s after preserving it through pending readback",
    async (exit) => {
      const h = await prepareMixedReview("review");
      await h.resolve(placementId);
      await h.review();
      expect(
        screen.getByRole("button", { name: "Confirm new publishing time" }),
      ).toBeTruthy();
      expect(h.pages).toHaveLength(2);
      if (exit === "day")
        fireEvent.click(screen.getByRole("button", { name: /2026-03-10/ }));
      else
        fireEvent.click(
          screen.getByRole("button", {
            name: exit === "editor close" ? "Close schedule editor" : "Close",
          }),
        );
      expect(
        screen.queryByRole("button", { name: "Confirm new publishing time" }),
      ).toBeNull();
      expect(screen.queryByText(`Edit ${h.otherId}`)).toBeNull();
      await act(async () =>
        h.refresh.resolve(
          pageForRequest(h.pages[1].path, [...h.rows(), ...h.later]),
        ),
      );
      expect(
        screen.queryByRole("button", { name: "Confirm new publishing time" }),
      ).toBeNull();
      expect(screen.queryByText(`Edit ${h.otherId}`)).toBeNull();
      expect(h.posts).toHaveLength(2);
      expect(h.pages).toHaveLength(2);
    },
  );

  it.each([401, 403, 404])(
    "does not dispatch a cleanup read or apply its post-unmount status %s",
    async (status) => {
      const h = await mountSiblingCommands();
      await h.complete(placementId);
      const original = mock.request.getMockImplementation();
      if (!original) throw Error("Original transport missing");
      const response = deferred<unknown>();
      const calendarCalls = () =>
        mock.request.mock.calls.filter(([path]) => path.includes("/calendar?"));
      mock.request.mockImplementation((path: string, init?: RequestInit) =>
        path.includes("/calendar?") ? response.promise : original(path, init),
      );
      const before = calendarCalls().length;
      h.view.unmount();
      if (calendarCalls().length > before)
        await act(async () =>
          response.reject(Object.assign(Error("Late denial"), { status })),
        );
      const pending = h.commands.get(h.otherId);
      if (!pending) throw Error("Pending sibling missing");
      await act(async () => pending.reject(Error("Obsolete completion")));
      expect(calendarCalls()).toHaveLength(before);
      expect(mock.clear).not.toHaveBeenCalled();
      expect(mock.refresh).not.toHaveBeenCalled();
    },
  );
  async function readyHeldConfirmation() {
    const h = await prepareMixedReview("review", true);
    await h.resolve(placementId);
    await h.review();
    const reply = deferred<unknown>();
    h.requests.set(h.otherId, reply);
    return {
      h,
      reply,
      read: (items = [...h.rows(), ...h.later], cursor: string | null = null) =>
        act(async () =>
          h.refresh.resolve(pageForRequest(h.pages[1].path, items, cursor)),
        ),
    };
  }
  it.each([
    "lost before read",
    "lost after read",
    "503 before read",
    "503 after read",
    "lost before failed read",
  ])("preserves the exact confirmation and error after %s", async (order) => {
    const { h, reply, read } = await readyHeldConfirmation();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm new publishing time" }),
    );
    const original = h.posts[2].body;
    const fail = () =>
      act(async () =>
        reply.reject(
          Object.assign(Error("Confirmation reply unavailable"), {
            status: order.startsWith("503") ? 503 : 0,
          }),
        ),
      );
    if (order.includes("before")) await fail();
    if (order.includes("failed read"))
      await act(async () =>
        h.refresh.reject(Error("Calendar read unavailable")),
      );
    else await read();
    if (order.includes("after")) await fail();
    const retry =
      screen.queryByRole("button", { name: "Retry saved confirmation" }) ??
      screen.queryByRole("button", { name: "Confirm new publishing time" });
    expect(retry).not.toBeNull();
    expect(screen.getByText("Confirmation reply unavailable")).toBeTruthy();
    const result = deferred<unknown>();
    h.requests.set(h.otherId, result);
    if (!retry) throw Error("Confirmation recovery missing");
    fireEvent.click(retry);
    expect(h.posts).toHaveLength(4);
    expect(h.posts[3].body).toBe(original);
    await act(async () =>
      result.resolve({
        placementId: h.otherId,
        revision: 2,
        state: "scheduled",
        scheduledAt: "2026-03-08T09:30:00.000000Z",
        jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
      }),
    );
    expect(h.pages).toHaveLength(3);
  });
  it.each([
    "same draft",
    "cancelled",
    "newer draft",
    "missing",
    "older row",
  ] as const)(
    "keeps ordinary confirmation only for compatible current readback %s",
    async (state) => {
      const { h, read } = await readyHeldConfirmation();
      const rows =
        state === "missing"
          ? h.rows().filter((row) => row.placementId !== h.otherId)
          : h
              .rows()
              .map((row) =>
                row.placementId !== h.otherId
                  ? row
                  : state === "cancelled"
                    ? utcItem({ ...row, state: "cancelled" })
                    : state === "newer draft"
                      ? utcItem({ ...row, revision: 3 })
                      : state === "older row"
                        ? utcItem({ ...row, revision: 1, state: "scheduled" })
                        : row,
              );
      await read(
        [...rows, ...h.later],
        state === "missing" ? "more-current" : null,
      );
      const button = screen.queryByRole("button", {
        name: "Confirm new publishing time",
      });
      expect(!!button).toBe(state !== "cancelled" && state !== "newer draft");
      if (state === "cancelled" || state === "newer draft")
        expect(h.posts).toHaveLength(2);
    },
  );
  it.each(["same day", "other day", "other placement"] as const)(
    "retires a ready review consistently on deep-link navigation %s",
    async (target) => {
      const { h, read } = await readyHeldConfirmation();
      await read();
      if (target === "same day")
        fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
      else {
        mock.search = `month=2026-03&placementId=${target === "other placement" ? placementId : h.later[0].placementId}`;
        await act(async () => h.view.rerender(<CalendarClient />));
      }
      expect(
        !!screen.queryByRole("button", { name: "Confirm new publishing time" }),
      ).toBe(target === "same day");
      expect(h.posts).toHaveLength(2);
    },
  );

  it.each([
    "cancelled",
    "newer",
    "deep link",
    "reload",
    "reload failure",
  ] as const)(
    "keeps only the original uncertain confirmation recoverable through %s",
    async (change) => {
      const { h, reply, read } = await readyHeldConfirmation();
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm new publishing time" }),
      );
      const original = h.posts[2].body;
      await act(async () =>
        reply.reject(
          Object.assign(Error("Confirmation outcome unknown"), { status: 503 }),
        ),
      );
      const rows = h
        .rows()
        .map((row) =>
          row.placementId !== h.otherId
            ? row
            : change === "cancelled"
              ? utcItem({ ...row, state: "cancelled" })
              : change === "newer"
                ? utcItem({ ...row, revision: 3 })
                : row,
        );
      await read([...rows, ...h.later]);
      if (change === "deep link") {
        mock.search = `month=2026-03&placementId=${placementId}`;
        await act(async () => h.view.rerender(<CalendarClient />));
      }
      if (change === "reload" || change === "reload failure") {
        if (change === "reload failure") {
          const original = mock.request.getMockImplementation();
          if (!original) throw Error("Original confirmation transport missing");
          mock.request.mockImplementation(
            (path: string, init?: RequestInit) => {
              if (path.endsWith("/editor") && path.includes(h.otherId))
                throw Error("Current confirmation read failed");
              return original(path, init);
            },
          );
        }
        fireEvent.click(
          screen.getByRole("button", { name: "Close schedule editor" }),
        );
        fireEvent.click(
          screen.getAllByRole("button", { name: "Manage schedule" })[1],
        );
        if (change === "reload failure")
          await screen.findByText("Current confirmation read failed");
        else await screen.findByText(`Edit ${h.otherId}`);
      }
      const recovery = await screen.findByRole("button", {
        name: "Retry saved confirmation",
      });
      expect(
        screen.queryByRole("button", { name: "Confirm new publishing time" }),
      ).toBeNull();
      const response = deferred<unknown>();
      h.requests.set(h.otherId, response);
      fireEvent.click(recovery);
      expect(h.posts).toHaveLength(4);
      expect(h.posts[3].body).toBe(original);
      expect(JSON.parse(h.posts[3].body)).toMatchObject({
        expectedRevision: 2,
        reviewDigest: "d".repeat(64),
      });
      if (change === "cancelled" || change === "newer") {
        await act(async () =>
          response.reject(
            Object.assign(Error("Original confirmation is no longer current"), {
              status: 409,
            }),
          ),
        );
        expect(
          screen.queryByRole("button", { name: "Confirm new publishing time" }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Retry saved confirmation" }),
        ).toBeNull();
        expect(
          screen.getByText("Original confirmation is no longer current"),
        ).toBeTruthy();
      } else {
        await act(async () =>
          response.resolve({
            placementId: h.otherId,
            revision: 2,
            state: "scheduled",
            scheduledAt: "2026-03-08T09:30:00.000000Z",
            jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
          }),
        );
        expect(h.pages).toHaveLength(3);
        expect(
          screen.queryByRole("button", { name: "Retry saved confirmation" }),
        ).toBeNull();
      }
    },
  );

  it("labels dated planned drafts distinctly in month and day without implying approval", async () => {
    mock.request.mockResolvedValue({
      ...page([
        utcItem({ state: "draft" }),
        utcItem({ placementId: "10000000-0000-4000-8000-000000000002" }),
      ]),
      coverage: {
        dateBasis: "current_snapshot_scheduled_at",
        plannedDrafts: "dated_current_snapshots",
      },
    });
    render(<CalendarClient />);
    await screen.findByText("1 planned draft");
    expect(screen.getByText("1 placement")).toBeTruthy();
    expect(screen.queryByText(/Planned drafts are unavailable/)).toBeNull();
    expect(
      screen.getByRole("link", { name: "Library" }).getAttribute("href"),
    ).toBe("/studio/library");
    expect(mock.request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(
      await screen.findByText("07:30:00 +00:00 · Planned draft"),
    ).toBeTruthy();
    expect(
      screen.getByText("This planned draft is not approved for publishing."),
    ).toBeTruthy();
    expect(screen.getByText("07:30:00 +00:00 · scheduled")).toBeTruthy();
    expect(
      mock.request.mock.calls.some(([path]) => path.includes("/drafts")),
    ).toBe(false);
    expect(
      mock.request.mock.calls.every(
        ([, options]) => !options?.method || options.method === "GET",
      ),
    ).toBe(true);
  });

  it("replaces a planned draft count with its newer placement state on the next dated page", async () => {
    mock.request
      .mockResolvedValueOnce(page([utcItem({ state: "draft" })], "next"))
      .mockResolvedValueOnce(
        page([utcItem({ revision: 2, state: "scheduled" })]),
      );
    render(<CalendarClient />);
    await screen.findByText("1 planned draft");
    expect(screen.getByText(/Planned drafts are unavailable/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Load more placements" }),
    );
    await screen.findByText("1 placement");
    expect(screen.queryByText("1 planned draft")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(await screen.findByText("07:30:00 +00:00 · scheduled")).toBeTruthy();
    expect(screen.queryByText(/not approved for publishing/)).toBeNull();
  });

  it("queries the calendar endpoint, groups by server date, and shows each server time and offset", async () => {
    const rows = [
      item({
        placementId: "10000000-0000-4000-8000-000000000001",
        state: "scheduled",
      }),
      item({
        placementId: "10000000-0000-4000-8000-000000000002",
        revision: 2,
        state: "processing",
        scheduledAt: "2026-03-09T01:00:00.000000Z",
        displayDate: "2026-03-08",
        displayTime: "21:00:00",
        displayOffset: "-04:00",
      }),
      item({
        placementId: "10000000-0000-4000-8000-000000000003",
        state: "outcome_unknown",
        scheduledAt: "2026-03-10T14:00:00.000000Z",
        displayTime: "10:00:00",
        displayDate: "2026-03-10",
      }),
      item({
        placementId: "10000000-0000-4000-8000-000000000004",
        state: "awaiting_user_action",
        scheduledAt: "2026-03-11T14:00:00.000000Z",
        displayTime: "10:00:00",
        displayDate: "2026-03-11",
      }),
      item({
        placementId: "10000000-0000-4000-8000-000000000005",
        state: "failed",
        scheduledAt: "2026-03-12T14:00:00.000000Z",
        displayTime: "10:00:00",
        displayDate: "2026-03-12",
      }),
    ];
    mock.request.mockImplementation((path: string) => {
      const params = new URL(`https://local${path}`).searchParams;
      return Promise.resolve(
        params.get("timezone") === "America/New_York"
          ? page(
              rows,
              null,
              "America/New_York",
              "2026-03-01T05:00:00Z",
              "2026-04-01T04:00:00Z",
            )
          : page([]),
      );
    });
    render(<CalendarClient />);
    await screen.findByText(/Planned drafts are unavailable/);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "America/New_York" },
    });
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    await screen.findByText("2 placements");
    expect(mock.request.mock.calls[0]?.[0]).toContain(
      "/api/publishing/workspaces/:workspaceId/calendar?",
    );
    expect(mock.request.mock.calls[0]?.[0]).not.toContain("/drafts");
    const params = new URL(`https://local${mock.request.mock.calls[1]?.[0]}`)
      .searchParams;
    expect(params.get("timezone")).toBe("America/New_York");
    expect(params.get("from")).toBe("2026-03-01T05:00:00Z");
    expect(params.get("to")).toBe("2026-04-01T04:00:00Z");
    expect(screen.getByText(/Planned drafts are unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(await screen.findByText("03:30:00 -04:00 · scheduled")).toBeTruthy();
    expect(screen.getByText("21:00:00 -04:00 · processing")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Manage schedule" }),
    ).toHaveLength(2);
    for (const [date, state] of [
      ["2026-03-10", "outcome unknown"],
      ["2026-03-11", "awaiting user action"],
      ["2026-03-12", "failed"],
    ]) {
      fireEvent.click(screen.getByRole("button", { name: date }));
      await screen.findByText(new RegExp(state));
    }
  });

  it("loads a second page manually with the same scope and opaque cursor", async () => {
    mock.request.mockResolvedValueOnce(page([utcItem()], "opaque-token===z"));
    mock.request.mockResolvedValueOnce(
      page([
        utcItem({
          placementId: "10000000-0000-4000-8000-000000000002",
          displayDate: "2026-03-09",
          scheduledAt: "2026-03-09T07:30:00.000000Z",
        }),
      ]),
    );
    render(<CalendarClient />);
    await screen.findByText("Load more placements");
    fireEvent.click(screen.getByText("Load more placements"));
    await screen.findByText(/Planned drafts are unavailable/);
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    const first = new URL(
      `https://local${mock.request.mock.calls[0][0].replace(":workspaceId", "workspace-a")}`,
    );
    const second = new URL(
      `https://local${mock.request.mock.calls[1][0].replace(":workspaceId", "workspace-a")}`,
    );
    expect(second.searchParams.get("cursor")).toBe("opaque-token===z");
    for (const key of ["timezone", "from", "to", "limit"])
      expect(second.searchParams.get(key)).toBe(first.searchParams.get(key));
  });

  it("does not claim an empty month before all cursor pages are exhausted", async () => {
    mock.request.mockResolvedValueOnce(page([], "still-more"));
    mock.request.mockResolvedValueOnce(page([]));
    render(<CalendarClient />);
    await screen.findByText("Load more placements");
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
    fireEvent.click(screen.getByText("Load more placements"));
    await screen.findByText(/Nothing scheduled in/);
  });

  it("moves Today and the highlight in the display timezone across the UTC month boundary", async () => {
    vi.setSystemTime(new Date("2026-02-01T00:30:00Z"));
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path)),
    );
    render(<CalendarClient />);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "America/Los_Angeles" },
    });
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { name: "January 2026" })).toBeTruthy();
    const highlightedToday = screen.getByRole("button", {
      name: "2026-01-31, Today",
    });
    expect(highlightedToday.className).toContain("today");
    expect(
      screen.queryByRole("button", { name: "2026-02-01, Today" }),
    ).toBeNull();
  });

  it("keeps the newest same-revision placement state across pages", async () => {
    const placementId = "10000000-0000-4000-8000-000000000001";
    mock.request.mockResolvedValueOnce(
      page(
        [
          utcItem({
            placementId,
            revision: 4,
            state: "processing",
            reason: "sending",
          }),
        ],
        "same-revision-page",
      ),
    );
    mock.request.mockResolvedValueOnce(
      page([
        utcItem({
          placementId,
          revision: 4,
          state: "published",
          reason: "sent",
        }),
      ]),
    );
    render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    await screen.findByText(/published · sent/);
    expect(screen.queryByText(/processing · sending/)).toBeNull();
    expect(
      screen.getByRole("button", { name: /2026-03-08/ }).textContent,
    ).toContain("1 placement");
  });

  it("retries the same failed page and preserves loaded rows", async () => {
    mock.request.mockResolvedValueOnce(page([utcItem()], "page-two"));
    mock.request.mockRejectedValueOnce(new Error("network"));
    mock.request.mockResolvedValueOnce(
      page([utcItem({ placementId: "10000000-0000-4000-8000-000000000002" })]),
    );
    render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(screen.getAllByText("07:30:00 +00:00 · scheduled")).toHaveLength(2);
    expect(
      new URL(
        `https://local${mock.request.mock.calls[1][0].replace(":workspaceId", "workspace-a")}`,
      ).searchParams.get("cursor"),
    ).toBe("page-two");
    expect(
      new URL(
        `https://local${mock.request.mock.calls[2][0].replace(":workspaceId", "workspace-a")}`,
      ).searchParams.get("cursor"),
    ).toBe("page-two");
  });

  it("does not fetch while signed out or when no workspace is selected", async () => {
    mock.workspace = {
      status: "signed_out",
      actor: null,
      selectedWorkspace: null,
      generation: 2,
      preferenceVersion: 1,
    };
    const { rerender } = render(<CalendarClient />);
    await act(async () => {});
    expect(mock.request).not.toHaveBeenCalled();
    mock.workspace = {
      status: "ready",
      actor: { id: "actor-a" },
      selectedWorkspace: null,
      generation: 3,
      preferenceVersion: 1,
    };
    rerender(<CalendarClient />);
    await act(async () => {});
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("discards delayed success and rejection after workspace generation changes", async () => {
    const pending = deferred<PublishingCalendarPage>();
    mock.request.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CalendarClient />);
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
    mock.workspace = { ...mock.workspace, generation: 2 };
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path, [utcItem({ reason: "new scope" })])),
    );
    rerender(<CalendarClient />);
    await screen.findByRole("button", { name: /2026-03-08/ });
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    await screen.findByText(/new scope/);
    await act(async () =>
      pending.resolve(page([utcItem({ reason: "stale success" })])),
    );
    expect(screen.queryByText(/stale success/)).toBeNull();
  });

  it.each(["actor", "workspace", "status", "month", "timezone"] as const)(
    "discards a delayed rejection after %s changes",
    async (dimension) => {
      const pending = deferred<PublishingCalendarPage>();
      mock.request.mockReturnValueOnce(pending.promise);
      mock.request.mockImplementation((path: string) =>
        Promise.resolve(pageForRequest(path)),
      );
      const { rerender } = render(<CalendarClient />);
      await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
      if (dimension === "actor")
        mock.workspace = {
          ...mock.workspace,
          actor: { id: "actor-b" },
          generation: 2,
        };
      if (dimension === "workspace")
        mock.workspace = {
          ...mock.workspace,
          selectedWorkspace: { id: "workspace-b" },
          generation: 2,
        };
      if (dimension === "status")
        mock.workspace = {
          ...mock.workspace,
          status: "loading",
          generation: 2,
        };
      if (dimension === "month")
        fireEvent.click(screen.getByTitle("Next month"));
      if (dimension === "timezone")
        fireEvent.change(screen.getByLabelText("Display timezone"), {
          target: { value: "Asia/Tokyo" },
        });
      if (["actor", "workspace", "status"].includes(dimension))
        rerender(<CalendarClient />);
      if (dimension !== "status") {
        await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
      }
      await act(async () => pending.reject(new Error("stale scope failure")));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each([
    "actor",
    "workspace",
    "generation",
    "status",
    "month",
    "timezone",
  ] as const)(
    "aborts and ignores delayed success after %s changes",
    async (dimension) => {
      const pending = deferred<PublishingCalendarPage>();
      mock.request.mockReturnValueOnce(pending.promise);
      mock.request.mockImplementation((path: string) =>
        Promise.resolve(pageForRequest(path)),
      );
      const { container, rerender } = render(<CalendarClient />);
      await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
      const obsoleteSignal = mock.request.mock.calls[0]?.[1]
        ?.signal as AbortSignal;
      if (dimension === "actor")
        mock.workspace = {
          ...mock.workspace,
          actor: { id: "actor-b" },
          generation: 2,
        };
      if (dimension === "workspace")
        mock.workspace = {
          ...mock.workspace,
          selectedWorkspace: { id: "workspace-b" },
          generation: 2,
        };
      if (dimension === "generation")
        mock.workspace = { ...mock.workspace, generation: 2 };
      if (dimension === "status")
        mock.workspace = {
          ...mock.workspace,
          status: "loading",
          generation: 2,
        };
      if (dimension === "month")
        fireEvent.click(screen.getByTitle("Next month"));
      if (dimension === "timezone")
        fireEvent.change(screen.getByLabelText("Display timezone"), {
          target: { value: "Asia/Tokyo" },
        });
      if (["actor", "workspace", "generation", "status"].includes(dimension))
        rerender(<CalendarClient />);
      expect(obsoleteSignal.aborted).toBe(true);
      if (dimension !== "status") {
        await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
      }
      await act(async () =>
        pending.resolve(page([utcItem({ reason: "stale success" })])),
      );
      expect(container.querySelectorAll("small")).toHaveLength(0);
    },
  );

  it("hides verified old rows synchronously and fences a pending page on a scope change", async () => {
    const stalePage = deferred<PublishingCalendarPage>();
    mock.request.mockResolvedValueOnce(
      page([utcItem({ reason: "verified old row" })], "next"),
    );
    mock.request.mockReturnValueOnce(stalePage.promise);
    const { rerender } = render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    const oldSignal = mock.request.mock.calls[1]?.[1]?.signal as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    await screen.findByText(/verified old row/);
    mock.workspace = { ...mock.workspace, generation: 2 };
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path)),
    );
    rerender(<CalendarClient />);
    expect(oldSignal.aborted).toBe(true);
    expect(screen.queryByText(/verified old row/)).toBeNull();
    await waitFor(() =>
      expect(
        mock.request.mock.calls.filter(([path]) => path.includes("/calendar?")),
      ).toHaveLength(3),
    );
    await act(async () =>
      stalePage.resolve(page([utcItem({ reason: "obsolete page" })])),
    );
    expect(screen.queryByText(/obsolete page/)).toBeNull();
  });

  it("uses request ordinals to ignore obsolete same-scope setup attempts", async () => {
    const obsolete = deferred<PublishingCalendarPage>();
    const current = deferred<PublishingCalendarPage>();
    mock.request
      .mockReturnValueOnce(obsolete.promise)
      .mockReturnValueOnce(current.promise);
    render(
      <StrictMode>
        <CalendarClient />
      </StrictMode>,
    );
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    const obsoleteSignal = mock.request.mock.calls[0]?.[1]
      ?.signal as AbortSignal;
    expect(obsoleteSignal.aborted).toBe(true);
    await act(async () =>
      current.resolve(page([utcItem({ reason: "current attempt" })])),
    );
    fireEvent.click(await screen.findByRole("button", { name: /2026-03-08/ }));
    await screen.findByText(/current attempt/);
    await act(async () =>
      obsolete.resolve(page([utcItem({ reason: "obsolete attempt" })])),
    );
    expect(screen.queryByText(/obsolete attempt/)).toBeNull();
    expect(screen.getByText(/current attempt/)).toBeTruthy();
  });

  it("does not issue duplicate requests while one page is in flight", async () => {
    const pending = deferred<PublishingCalendarPage>();
    mock.request.mockReturnValueOnce(pending.promise);
    render(<CalendarClient />);
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Load more placements")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(async () => pending.resolve(page([])));
    expect(mock.request).toHaveBeenCalledTimes(1);
  });
  it("starts and returns Today in the saved actor zone, with a reversible display override", async () => {
    vi.setSystemTime(new Date("2026-02-01T00:30:00Z"));
    mock.workspace.actor = { id: "actor-a", timezone: "America/Los_Angeles" };
    mock.workspace.preferenceVersion = 7;
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path)),
    );
    render(<CalendarClient />);
    await screen.findByText(/Nothing scheduled in January 2026/);
    expect(
      screen.getByRole("button", { name: "2026-01-31, Today" }),
    ).toBeTruthy();
    const preferred = new URL(`https://local${mock.request.mock.calls[0][0]}`)
      .searchParams;
    expect(preferred.get("timezone")).toBe("America/Los_Angeles");
    expect(preferred.get("preferenceVersion")).toBe("7");
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "UTC" },
    });
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    expect(
      new URL(`https://local${mock.request.mock.calls[1][0]}`).searchParams.has(
        "preferenceVersion",
      ),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { name: "February 2026" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "preferred" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { name: "January 2026" })).toBeTruthy();
  });

  it("keeps an invalid stored zone unavailable while the independent undated queue remains usable", async () => {
    mock.workspace.actor = { id: "actor-a", timezone: "invalid/zone" };
    mock.queueRequest.mockResolvedValue({
      items: [
        {
          id: "brief-a",
          campaignId: "campaign-a",
          revision: 2,
          title: "Review without a date",
        },
      ],
      nextCursor: null,
    });
    const { container } = render(<CalendarClient />);
    expect(
      await screen.findByRole("link", { name: "Review without a date" }),
    ).toHaveProperty("pathname", "/strategy/campaign/campaign-a");
    expect(screen.getByText(/Your saved timezone is unavailable/)).toBeTruthy();
    expect(mock.request).not.toHaveBeenCalled();
    expect(container.querySelector(".calendar-grid")).toBeNull();
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "discards a late preference-version %s even when Identity generation is unchanged",
    async (outcome) => {
      const old = deferred<PublishingCalendarPage>();
      mock.request.mockReturnValueOnce(old.promise);
      const { rerender } = render(<CalendarClient />);
      const signal = mock.request.mock.calls[0][1].signal as AbortSignal;
      mock.workspace = {
        ...mock.workspace,
        preferenceVersion: 2,
        actor: { id: "actor-a", timezone: "Asia/Tokyo" },
      };
      mock.request.mockImplementation((path: string) =>
        Promise.resolve(pageForRequest(path)),
      );
      rerender(<CalendarClient />);
      expect(signal.aborted).toBe(true);
      await screen.findByText(/Nothing scheduled/);
      expect(
        new URL(
          `https://local${mock.request.mock.calls[1][0]}`,
        ).searchParams.get("preferenceVersion"),
      ).toBe("2");
      await act(async () =>
        outcome === "resolve"
          ? old.resolve(page([utcItem({ reason: "obsolete preference" })]))
          : old.reject(new Error("obsolete preference")),
      );
      expect(screen.queryByText(/obsolete preference/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("rejects a current response carrying another persisted preference version", async () => {
    mock.request.mockResolvedValue({
      ...page([utcItem()]),
      preferenceVersion: 0,
    });
    render(<CalendarClient />);
    await screen.findByText(/Calendar could not load/);
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
    expect(screen.queryByText("1 placement")).toBeNull();
    expect(screen.getByText("No campaigns need review.")).toBeTruthy();
  });

  it("loads undated review pages independently of dated failure, deduplicates IDs and retries the same cursor", async () => {
    mock.request.mockRejectedValue(new Error("Publishing unavailable"));
    const first = {
      id: "brief-a",
      campaignId: "campaign-a",
      revision: 1,
      title: "First review",
    };
    const second = {
      id: "brief-b",
      campaignId: "campaign-b",
      revision: 2,
      title: "Second review",
    };
    mock.queueRequest
      .mockResolvedValueOnce({
        items: [first],
        nextCursor: "opaque review +/=",
      })
      .mockRejectedValueOnce(new Error("page failed"))
      .mockResolvedValueOnce({ items: [first, second], nextCursor: null });
    const { container } = render(<CalendarClient />);
    await screen.findByText(/Calendar could not load/);
    fireEvent.click(await screen.findByText("Load more review campaigns"));
    expect(
      await screen.findByRole("link", { name: "First review" }),
    ).toBeTruthy();
    fireEvent.click(await screen.findByText("Retry review queue"));
    await screen.findByRole("link", { name: "Second review" });
    expect(screen.getAllByRole("link", { name: "First review" })).toHaveLength(
      1,
    );
    const query = new URL(`https://local${mock.queueRequest.mock.calls[0][0]}`)
      .searchParams;
    expect(query.get("view")).toBe("calendar");
    expect(query.get("pageSize")).toBe("25");
    for (const index of [1, 2])
      expect(
        new URL(
          `https://local${mock.queueRequest.mock.calls[index][0]}`,
        ).searchParams.get("cursor"),
      ).toBe("opaque review +/=");
    expect(container.querySelectorAll(".calendar-day small")).toHaveLength(0);
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "hides prior undated rows and ignores a late queue page %s after workspace switch",
    async (outcome) => {
      const pending = deferred<{
        items: {
          id: string;
          campaignId: string;
          revision: number;
          title: string;
        }[];
        nextCursor: string | null;
      }>();
      mock.queueRequest
        .mockResolvedValueOnce({
          items: [
            {
              id: "old",
              campaignId: "old",
              revision: 1,
              title: "Old workspace review",
            },
          ],
          nextCursor: "next",
        })
        .mockReturnValueOnce(pending.promise);
      const { rerender } = render(<CalendarClient />);
      fireEvent.click(await screen.findByText("Load more review campaigns"));
      const signal = mock.queueRequest.mock.calls[1][1].signal as AbortSignal;
      mock.workspace = {
        ...mock.workspace,
        selectedWorkspace: { id: "workspace-b" },
        generation: 2,
      };
      mock.queueRequest.mockResolvedValue({ items: [], nextCursor: null });
      mock.request.mockImplementation((path: string) =>
        Promise.resolve(pageForRequest(path)),
      );
      rerender(<CalendarClient />);
      expect(screen.queryByText("Old workspace review")).toBeNull();
      expect(signal.aborted).toBe(true);
      await screen.findByText("No campaigns need review.");
      await act(async () =>
        outcome === "resolve"
          ? pending.resolve({
              items: [
                {
                  id: "stale",
                  campaignId: "old",
                  revision: 1,
                  title: "Stale queue",
                },
              ],
              nextCursor: null,
            })
          : pending.reject(new Error("Stale queue")),
      );
      expect(screen.queryByText("Stale queue")).toBeNull();
      expect(screen.queryByText(/Review queue is unavailable/)).toBeNull();
    },
  );
  it("retains dated placements when the independent review queue fails, then retries to an honest empty queue", async () => {
    mock.request.mockResolvedValue(page([utcItem()]));
    mock.queueRequest
      .mockRejectedValueOnce(new Error("Planning unavailable"))
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    render(<CalendarClient />);
    expect(await screen.findByText("1 placement")).toBeTruthy();
    fireEvent.click(await screen.findByText("Retry review queue"));
    await screen.findByText("No campaigns need review.");
    expect(screen.getByText("1 placement")).toBeTruthy();
    expect(screen.queryByText(/Calendar could not load/)).toBeNull();
    expect(mock.request).toHaveBeenCalledTimes(1);
  });
  it("clears loaded dates when a later page proves the saved preference has changed", async () => {
    mock.request
      .mockResolvedValueOnce(page([utcItem()], "next"))
      .mockRejectedValueOnce({
        code: "CONFLICT",
        fields: { preferenceVersion: "stale" },
      });
    render(<CalendarClient />);
    expect(await screen.findByText("1 placement")).toBeTruthy();
    fireEvent.click(await screen.findByText("Load more placements"));
    await screen.findByText(/Calendar could not load/);
    expect(screen.queryByText("1 placement")).toBeNull();
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
    expect(screen.getByText("No campaigns need review.")).toBeTruthy();
  });
  it("saves only an explicitly selected supported timezone with the current actor version and reloads persisted defaults", async () => {
    mock.workspace.preferenceVersion = 4;
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/api/identity/me/preferences"
          ? { preferences: { version: 5, timezone: "America/New_York" } }
          : pageForRequest(path),
      ),
    );
    const { rerender } = render(<CalendarClient />);
    expect(
      screen.queryByRole("button", { name: "Save as default timezone" }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "America/New_York" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save as default timezone" }),
    );
    await waitFor(() => expect(mock.refresh).toHaveBeenCalledTimes(1));
    const writes = mock.request.mock.calls.filter(
      ([path]) => path === "/api/identity/me/preferences",
    );
    expect(writes).toHaveLength(1);
    expect(writes[0][1].method).toBe("PATCH");
    expect(JSON.parse(writes[0][1].body)).toEqual({
      version: 4,
      timezone: "America/New_York",
    });
    mock.workspace = {
      ...mock.workspace,
      preferenceVersion: 5,
      actor: { id: "actor-a", timezone: "America/New_York" },
      generation: 2,
    };
    rerender(<CalendarClient />);
    expect(
      (screen.getByLabelText("Display timezone") as HTMLSelectElement).value,
    ).toBe("preferred");
    await waitFor(() =>
      expect(
        mock.request.mock.calls.some(([path]) =>
          path.includes("preferenceVersion=5"),
        ),
      ).toBe(true),
    );
    expect(
      screen.queryByRole("button", { name: "Save as default timezone" }),
    ).toBeNull();
  });

  it("keeps temporary-only display zones available without offering an unsupported preference write", async () => {
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path)),
    );
    render(<CalendarClient />);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "Asia/Tokyo" },
    });
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("button", { name: "Save as default timezone" }),
    ).toBeNull();
    expect(screen.getByText(/temporary display only/)).toBeTruthy();
    expect(
      mock.request.mock.calls.some(
        ([path]) => path === "/api/identity/me/preferences",
      ),
    ).toBe(false);
  });

  it("retains the display choice after an explicit save conflict and offers a persisted preference refresh", async () => {
    mock.request.mockImplementation((path: string) =>
      path === "/api/identity/me/preferences"
        ? Promise.reject(
            new Error("Preferences changed. Refresh and try again."),
          )
        : Promise.resolve(pageForRequest(path)),
    );
    render(<CalendarClient />);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "Australia/Sydney" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save as default timezone" }),
    );
    await screen.findByText(/Preferences changed/);
    expect(
      (screen.getByLabelText("Display timezone") as HTMLSelectElement).value,
    ).toBe("Australia/Sydney");
    expect(mock.refresh).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh saved timezone" }),
    );
    expect(mock.refresh).toHaveBeenCalledTimes(1);
  });

  it.each(["actor", "workspace", "preference", "unmount"] as const)(
    "ignores a late preference save after %s changes",
    async (dimension) => {
      const save = deferred<unknown>();
      mock.request.mockImplementation((path: string) =>
        path === "/api/identity/me/preferences"
          ? save.promise
          : Promise.resolve(pageForRequest(path)),
      );
      const { rerender, unmount } = render(<CalendarClient />);
      fireEvent.change(screen.getByLabelText("Display timezone"), {
        target: { value: "Australia/Sydney" },
      });
      const button = screen.getByRole("button", {
        name: "Save as default timezone",
      });
      fireEvent.click(button);
      fireEvent.click(button);
      const writes = mock.request.mock.calls.filter(
        ([path]) => path === "/api/identity/me/preferences",
      );
      expect(writes).toHaveLength(1);
      const signal = writes[0][1].signal as AbortSignal;
      if (dimension === "actor")
        mock.workspace = {
          ...mock.workspace,
          actor: { id: "actor-b" },
          generation: 2,
        };
      if (dimension === "workspace")
        mock.workspace = {
          ...mock.workspace,
          selectedWorkspace: { id: "workspace-b" },
          generation: 2,
        };
      if (dimension === "preference")
        mock.workspace = { ...mock.workspace, preferenceVersion: 2 };
      if (dimension === "unmount") unmount();
      else rerender(<CalendarClient />);
      expect(signal.aborted).toBe(true);
      await act(async () =>
        save.resolve({
          preferences: { version: 2, timezone: "Australia/Sydney" },
        }),
      );
      expect(mock.refresh).not.toHaveBeenCalled();
      expect(screen.queryByText(/could not be saved/)).toBeNull();
    },
  );

  it("allows repairing an invalid saved timezone explicitly without guessing calendar dates beforehand", async () => {
    mock.workspace.actor = { id: "actor-a", timezone: "invalid/zone" };
    mock.request.mockResolvedValue({
      preferences: { version: 2, timezone: "UTC" },
    });
    render(<CalendarClient />);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "UTC" },
    });
    expect(screen.queryByRole("button", { name: "2026-03-08" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Save as default timezone" }),
    );
    await waitFor(() => expect(mock.refresh).toHaveBeenCalledTimes(1));
    expect(JSON.parse(mock.request.mock.calls[0][1].body)).toEqual({
      version: 1,
      timezone: "UTC",
    });
  });
  it("refreshes a known stale saved timezone before fetching with the new actor preference version", async () => {
    mock.request
      .mockResolvedValueOnce(page([utcItem()], "next"))
      .mockRejectedValueOnce({
        code: "CONFLICT",
        fields: { preferenceVersion: "stale" },
      })
      .mockImplementation((path: string) =>
        Promise.resolve(pageForRequest(path)),
      );
    mock.refresh.mockImplementation(async () => {
      mock.workspace = {
        ...mock.workspace,
        actor: { id: "actor-a", timezone: "America/Los_Angeles" },
        preferenceVersion: 2,
        generation: 2,
      };
    });
    const { rerender } = render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    await screen.findByText(/saved timezone changed/);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("No campaigns need review.")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh saved timezone" }),
    );
    await waitFor(() => expect(mock.refresh).toHaveBeenCalledTimes(1));
    rerender(<CalendarClient />);
    await screen.findByText(/Nothing scheduled/);
    const latest = new URL(
      `https://local${mock.request.mock.calls.at(-1)?.[0]}`,
    ).searchParams;
    expect(latest.get("timezone")).toBe("America/Los_Angeles");
    expect(latest.get("preferenceVersion")).toBe("2");
    expect(latest.has("cursor")).toBe(false);
    expect(screen.queryByText(/saved timezone changed/)).toBeNull();
    expect(screen.getByText("No campaigns need review.")).toBeTruthy();
  });
  it("opens only the exact linked placement on its authorized server date in the requested month", async () => {
    const placementId = "00000000-0000-4000-8000-000000000001";
    mock.search = `month=2026-10&placementId=${placementId}`;
    const target = utcItem({
      placementId,
      scheduledAt: "2026-10-04T07:30:00.000000Z",
      displayDate: "2026-10-04",
      reason: "linked placement",
    });
    const other = utcItem({
      placementId: "00000000-0000-4000-8000-000000000002",
      scheduledAt: "2026-10-04T08:30:00.000000Z",
      displayDate: "2026-10-04",
      reason: "other same day",
    });
    mock.request.mockImplementation((path: string) =>
      Promise.resolve(pageForRequest(path, [target, other])),
    );
    render(<CalendarClient />);
    expect(screen.getByRole("heading", { name: "October 2026" })).toBeTruthy();
    await screen.findByText(/07:30:00.*linked placement/);
    expect(screen.queryByText(/other same day/)).toBeNull();
    expect(screen.getByRole("heading", { name: "2026-10-04" })).toBeTruthy();
    const query = new URL(`https://local${mock.request.mock.calls[0][0]}`)
      .searchParams;
    expect(query.get("from")).toBe("2026-10-01T00:00:00Z");
    fireEvent.click(screen.getByRole("button", { name: "2026-10-04" }));
    await screen.findByText(/other same day/);
  });

  it("waits for the linked item's cursor page without opening another placement", async () => {
    const placementId = "00000000-0000-4000-8000-000000000001";
    mock.search = `month=2026-10&placementId=${placementId}`;
    const next = deferred<PublishingCalendarPage>();
    mock.request.mockImplementation((path: string) => {
      const query = new URL(`https://local${path}`).searchParams;
      if (query.has("cursor")) return next.promise;
      return Promise.resolve(pageForRequest(path, [], "next-page"));
    });
    render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    const cursorPath = mock.request.mock.calls.find(([path]) =>
      path.includes("cursor="),
    )?.[0];
    await act(async () =>
      next.resolve(
        pageForRequest(cursorPath, [
          utcItem({
            placementId,
            scheduledAt: "2026-10-04T07:30:00.000000Z",
            displayDate: "2026-10-04",
            reason: "later linked page",
          }),
        ]),
      ),
    );
    await screen.findByText(/later linked page/);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(/later linked page/)).toBeNull();
  });

  it("keeps an explicit day selection when a delayed deep-link target page arrives", async () => {
    const placementId = "00000000-0000-4000-8000-000000000001";
    mock.search = `month=2026-10&placementId=${placementId}`;
    const next = deferred<PublishingCalendarPage>();
    mock.request.mockImplementation((path: string) =>
      new URL(`https://local${path}`).searchParams.has("cursor")
        ? next.promise
        : Promise.resolve(pageForRequest(path, [], "next-page")),
    );
    render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    const cursorPath = mock.request.mock.calls.find(([path]) =>
      path.includes("cursor="),
    )?.[0];
    fireEvent.click(screen.getByRole("button", { name: "2026-10-05" }));
    await act(async () =>
      next.resolve(
        pageForRequest(cursorPath, [
          utcItem({
            placementId,
            scheduledAt: "2026-10-04T07:30:00.000000Z",
            displayDate: "2026-10-04",
            reason: "late linked item",
          }),
        ]),
      ),
    );
    expect(screen.getByRole("heading", { name: "2026-10-05" })).toBeTruthy();
    expect(screen.queryByText(/late linked item/)).toBeNull();
  });
  const get = (name: string) =>
    screen.queryByRole("button", { name }) as HTMLButtonElement | null;
  const fire = (name: string | RegExp) =>
    fireEvent.click(screen.getByRole("button", { name }));
  it.each([
    "success",
    "lost",
    "503",
    "409",
    "lost-before-expiry",
    "real-later-expiry",
    "session",
    "actor",
    "workspace",
    "generation",
    "no-expiry",
  ])(
    "Calendar creator expiry after submitted confirmation %s",
    async (mode) => {
      installRealWorkspaceTransport();
      mock.workspace.selectedWorkspace = {
        id: "78e172d1-d40a-462e-a817-f328960d2bc2",
      };
      const pending = deferred<unknown>();
      const scheduledAt = "2026-03-08T09:30:00.000Z";
      const receipt = {
        placementId,
        revision: 2,
        state: "scheduled",
        scheduledAt,
        jobId: "d7abc106-2a79-410d-bc25-d9756aa7224c",
      };
      let confirmed = false,
        reads = 0;
      const bodies: string[] = [];
      mock.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.includes("/calendar?")) {
            reads++;
            return pageForRequest(path, [
              utcItem({
                placementId,
                ...(confirmed
                  ? {
                      revision: 2,
                      state: "scheduled",
                      scheduledAt: "2026-03-08T09:30:00.000000Z",
                      displayTime: "09:30:00",
                    }
                  : {}),
              }),
            ]);
          }
          if (path.endsWith("/delivery"))
            return { operationId: "test", version: "1", state: "scheduled" };
          if (path.endsWith("/editor"))
            return { ...context(), scheduledAt: utcItem().scheduledAt };
          if (path.endsWith("/tiktok-creator-review")) return creator();
          if (path.endsWith("/reschedule/review"))
            return {
              placementId,
              revision: 2,
              state: "draft",
              digest: "c".repeat(64),
              expiresAt: new Date(
                Date.now() + (mode === "real-later-expiry" ? 900000 : 300000),
              ).toISOString(),
              accountLabel: "Original creator",
              snapshot: { ...context(), scheduledAt },
            };
          if (path.endsWith("/confirm")) {
            bodies.push(String(init?.body));
            if (bodies.length === 1) return pending.promise;
            confirmed = true;
            return receipt;
          }
          throw Error(`unexpected request ${path}`);
        },
      );
      const view = render(<CalendarClient />);
      await screen.findByText("1 placement");
      fire(/2026-03-08/);
      fire("Manage schedule");
      const read = await screen.findByRole("button", {
        name: "Read latest TikTok creator details",
      });
      vi.useFakeTimers();
      try {
        await act(async () => fireEvent.click(read));
        fireEvent.change(screen.getByLabelText("TikTok privacy"), {
          target: { value: "PUBLIC_TO_EVERYONE" },
        });
        fireEvent.click(screen.getByLabelText(/By posting, I agree/));
        fireEvent.change(screen.getByLabelText("New local publishing time"), {
          target: { value: "2026-03-08T09:30" },
        });
        await act(async () => fire("Review new publishing time"));
        await act(async () => vi.advanceTimersByTimeAsync(299900));
        fire("Confirm new publishing time");
        expect(bodies).toHaveLength(1);
        expect(JSON.parse(bodies[0])).toMatchObject({
          placementId,
          expectedRevision: 2,
          reviewDigest: "c".repeat(64),
        });
        const lost = () =>
          act(async () =>
            pending.reject(
              Object.assign(Error("reply lost"), {
                status: parseInt(mode, 10) || 0,
              }),
            ),
          );
        if (mode === "lost-before-expiry") await lost();
        if (mode === "session") mock.sessionId = "session-b";
        if (mode === "actor") mock.workspace.actor = { id: "b" };
        if (mode === "workspace")
          mock.workspace.selectedWorkspace = { id: "b" };
        if (mode === "generation") mock.workspace.generation++;
        if (["session", "actor", "workspace", "generation"].includes(mode)) {
          await act(async () => view.rerender(<CalendarClient />));
          const old = reads;
          await lost();
          expect(get("Retry saved confirmation")).toBeNull();
          expect(screen.queryByText("Private original caption")).toBeNull();
          expect(reads).toBe(old);
          return;
        }
        if (mode !== "no-expiry")
          await act(async () => vi.advanceTimersByTimeAsync(101));
        expect(!!get("Manage schedule")?.disabled).toBe(
          mode !== "lost-before-expiry",
        );
        if (
          mode === "success" ||
          mode === "real-later-expiry" ||
          mode === "no-expiry"
        ) {
          confirmed = true;
          await act(async () => pending.resolve(receipt));
        } else if (mode !== "lost-before-expiry") await lost();
        const retry = !!get("Retry saved confirmation");
        if (retry) await act(async () => fire("Retry saved confirmation"));
        if (mode === "409") {
          expect(screen.getByText("reply lost")).toBeTruthy();
          expect(retry).toBe(false);
          return;
        }
        if (
          mode === "lost" ||
          mode === "503" ||
          mode === "lost-before-expiry"
        ) {
          expect(retry).toBe(true);
          expect(bodies[0]).toBe(bodies[1]);
        }
        expect(reads).toBe(3);
        expect(screen.queryByText(/09:30:00 .* · scheduled/)).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it("requests a selected publication state from the server and resets the unfiltered continuation", async () => {
    mock.request.mockImplementation(async (path: string) => {
      const selected = new URL(path, "https://local").searchParams.get("state");
      return {
        ...pageForRequest(
          path,
          [utcItem({ state: selected ?? "scheduled" })],
          selected ? null : "unfiltered-next",
        ),
        ...(selected ? { state: selected } : {}),
      };
    });
    render(<CalendarClient />);
    await screen.findByRole("button", { name: "Load more placements" });
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    await waitFor(() =>
      expect(
        new URL(
          mock.request.mock.calls.at(-1)?.[0],
          "https://local",
        ).searchParams.get("state"),
      ).toBe("failed"),
    );
    expect(
      new URL(
        mock.request.mock.calls.at(-1)?.[0],
        "https://local",
      ).searchParams.has("cursor"),
    ).toBe(false);
    expect(
      screen.getByRole("region", { name: "Undated review queue" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Load more placements" }),
    ).toBeNull();
    expect(mock.request.mock.calls.every(([, init]) => !init?.method)).toBe(
      true,
    );
  });
  it.each([
    "initial success",
    "initial failure",
    "continuation success",
    "continuation failure",
  ])("fences an older %s after a publication filter read", async (scenario) => {
    const old = deferred<PublishingCalendarPage>();
    let initial = true;
    mock.request.mockImplementation(async (path: string) => {
      const query = new URL(path, "https://local").searchParams;
      if (query.get("state") === "failed")
        return pageForRequest(path, [utcItem({ state: "failed" })]);
      if (scenario.startsWith("initial") || query.has("cursor"))
        return old.promise;
      initial = false;
      return pageForRequest(path, [], "old-continuation");
    });
    render(<CalendarClient />);
    if (scenario.startsWith("continuation")) {
      await screen.findByRole("button", { name: "Load more placements" });
      fireEvent.click(
        screen.getByRole("button", { name: "Load more placements" }),
      );
      expect(initial).toBe(false);
    }
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    await screen.findByText(/Showing failed dated placements/);
    await waitFor(() =>
      expect(
        within(screen.getByRole("button", { name: /2026-03-08/ })).getByText(
          "1 placement",
        ),
      ).toBeTruthy(),
    );
    await act(async () =>
      scenario.endsWith("failure")
        ? old.reject(Error("Obsolete calendar failure"))
        : old.resolve(
            page(
              [
                utcItem({
                  placementId: "10000000-0000-4000-8000-000000000009",
                  displayDate: "2026-03-09",
                  scheduledAt: "2026-03-09T07:30:00Z",
                }),
              ],
              "obsolete-cursor",
            ),
          ),
    );
    expect(
      within(screen.getByRole("button", { name: /2026-03-09/ })).queryByText(
        /placement/,
      ),
    ).toBeNull();
    expect(screen.queryByText(/Calendar could not load/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more placements" }),
    ).toBeNull();
    expect(screen.getByLabelText("Publication state")).toHaveProperty(
      "value",
      "failed",
    );
  });
  it("resets a filtered cursor on All and leaves the undated queue untouched", async () => {
    mock.queueRequest.mockResolvedValue({
      items: [
        {
          id: "review",
          campaignId: "campaign",
          revision: 2,
          title: "Unfiltered campaign review",
        },
      ],
      nextCursor: null,
    });
    mock.request.mockImplementation(async (path: string) =>
      pageForRequest(
        path,
        [],
        new URL(path, "https://local").searchParams.has("state")
          ? "failed-cursor"
          : null,
      ),
    );
    render(<CalendarClient />);
    await screen.findByText("Unfiltered campaign review");
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    await screen.findByRole("button", { name: "Load more placements" });
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "all" },
    });
    await waitFor(() =>
      expect(
        new URL(
          mock.request.mock.calls.at(-1)?.[0],
          "https://local",
        ).searchParams.has("state"),
      ).toBe(false),
    );
    const current = new URL(
      mock.request.mock.calls.at(-1)?.[0],
      "https://local",
    ).searchParams;
    expect(current.has("cursor")).toBe(false);
    expect(screen.getByText("Unfiltered campaign review")).toBeTruthy();
    expect(mock.queueRequest).toHaveBeenCalledTimes(1);
    expect(mock.queueRequest.mock.calls[0][0]).not.toContain("state=");
  });
  it.each(["missing echo", "wrong echo", "wrong item"])(
    "refuses a filtered response with %s without claiming observed empty",
    async (kind) => {
      mock.request.mockImplementation(async (path: string) => {
        const query = new URL(path, "https://local").searchParams;
        if (!query.has("state")) return pageForRequest(path, []);
        const value = pageForRequest(path, [
          utcItem({ state: kind === "wrong item" ? "scheduled" : "failed" }),
        ]);
        if (kind === "missing echo") return { ...value, state: undefined };
        if (kind === "wrong echo") return { ...value, state: "scheduled" };
        return value;
      });
      render(<CalendarClient />);
      await screen.findByText(/Nothing scheduled/);
      fireEvent.change(screen.getByLabelText("Publication state"), {
        target: { value: "failed" },
      });
      await screen.findByText(/Calendar could not load/);
      expect(screen.queryByText(/No dated placements match/)).toBeNull();
      expect(screen.queryByText(/saved timezone changed/)).toBeNull();
      fireEvent.change(screen.getByLabelText("Publication state"), {
        target: { value: "all" },
      });
      await screen.findByText(/Nothing scheduled/);
      expect(mock.request.mock.calls.every(([, init]) => !init?.method)).toBe(
        true,
      );
    },
  );
  it("clears a filter and its held page on workspace replacement", async () => {
    const old = deferred<PublishingCalendarPage>();
    let captured!: PublishingCalendarPage;
    mock.request.mockImplementation(async (path: string) => {
      if (new URL(path, "https://local").searchParams.has("state")) {
        captured = pageForRequest(path, [utcItem({ state: "failed" })]);
        return old.promise;
      }
      return pageForRequest(path, []);
    });
    const view = render(<CalendarClient />);
    await screen.findByText(/Nothing scheduled/);
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    mock.workspace = {
      ...mock.workspace,
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    };
    view.rerender(<CalendarClient />);
    await screen.findByText(/Nothing scheduled/);
    await act(async () => old.resolve(captured));
    expect(screen.getByLabelText("Publication state")).toHaveProperty(
      "value",
      "all",
    );
    expect(
      new URL(
        mock.request.mock.calls.at(-1)?.[0],
        "https://local",
      ).searchParams.has("state"),
    ).toBe(false);
    expect(
      within(screen.getByRole("button", { name: /2026-03-08/ })).queryByText(
        /placement/,
      ),
    ).toBeNull();
  });
  it("preserves the selected publication state across explicit zone and month reads", async () => {
    mock.request.mockImplementation(async (path: string) =>
      pageForRequest(path, []),
    );
    render(<CalendarClient />);
    await screen.findByText(/Nothing scheduled/);
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "published" },
    });
    await screen.findByText(/No dated placements match/);
    fireEvent.change(screen.getByLabelText("Display timezone"), {
      target: { value: "Australia/Sydney" },
    });
    await waitFor(() =>
      expect(
        new URL(
          mock.request.mock.calls.at(-1)?.[0],
          "https://local",
        ).searchParams.get("timezone"),
      ).toBe("Australia/Sydney"),
    );
    let query = new URL(mock.request.mock.calls.at(-1)?.[0], "https://local")
      .searchParams;
    expect(query.get("state")).toBe("published");
    expect(query.has("preferenceVersion")).toBe(false);
    fireEvent.click(screen.getByTitle("Next month"));
    await screen.findByRole("heading", { name: "April 2026" });
    query = new URL(mock.request.mock.calls.at(-1)?.[0], "https://local")
      .searchParams;
    expect(query.get("state")).toBe("published");
    expect(query.has("cursor")).toBe(false);
    expect(query.get("from")).toContain("2026-03-31T13:00");
  });
  it.each([undefined, "scheduled"] as const)(
    "does not let a publication filter replace pending or uncertain editor ownership under %s",
    async (selectedState) => {
      const h = await mountSiblingCommands(selectedState);
      expect(screen.getByLabelText("Publication state")).toHaveProperty(
        "disabled",
        true,
      );
      fireEvent.change(screen.getByLabelText("Publication state"), {
        target: { value: "failed" },
      });
      expect(screen.getByLabelText("Publication state")).toHaveProperty(
        "value",
        selectedState ?? "all",
      );
      await h.complete(placementId);
      const second = h.commands.get(h.otherId);
      if (!second) throw Error("Expected sibling command");
      await act(async () => second.reject(Error("Lost cancellation reply")));
      await screen.findByRole("button", { name: "Retry saved cancellation" });
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.getByLabelText("Publication state")).toHaveProperty(
        "disabled",
        true,
      );
      expect(h.signals.get(h.otherId)?.aborted).toBe(false);
      expect(
        screen.getByRole("button", { name: "Retry saved cancellation" }),
      ).toBeTruthy();
      expect(
        mock.request.mock.calls.filter(([path]) => path.endsWith("/cancel")),
      ).toHaveLength(2);
    },
  );
  it("coalesces duplicate filter choices and keeps linked-placement recovery explicit", async () => {
    mock.search =
      "?month=2026-03&placementId=10000000-0000-4000-8000-000000000001";
    const held = deferred<PublishingCalendarPage>();
    let captured!: PublishingCalendarPage;
    mock.request.mockImplementation(async (path: string) => {
      if (new URL(path, "https://local").searchParams.has("state")) {
        captured = pageForRequest(path, []);
        return held.promise;
      }
      return pageForRequest(path, []);
    });
    render(<CalendarClient />);
    await screen.findByText(/Nothing scheduled/);
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "failed" },
    });
    expect(
      mock.request.mock.calls.filter(
        ([path]) =>
          new URL(path, "https://local").searchParams.get("state") === "failed",
      ),
    ).toHaveLength(1);
    await act(async () => held.resolve(captured));
    await screen.findByText(/No dated placements match/);
    expect(screen.getByText(/look for a linked placement/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Publication state"), {
      target: { value: "all" },
    });
    await screen.findByText(/Nothing scheduled/);
    expect(
      new URL(
        mock.request.mock.calls.at(-1)?.[0],
        "https://local",
      ).searchParams.has("cursor"),
    ).toBe(false);
    expect(mock.request.mock.calls.every(([, init]) => !init?.method)).toBe(
      true,
    );
  });
});
