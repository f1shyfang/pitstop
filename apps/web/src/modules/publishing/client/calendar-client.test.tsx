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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PublishingCalendarItem,
  PublishingCalendarPage,
} from "../contracts";
import { CalendarClient } from "./calendar-client";
import {
  calendarMonthBounds,
  calendarToday,
  instantIsInRange,
  mergeCalendarItems,
  normalizeCalendarTimeZone,
} from "./calendar-model";

const mock = vi.hoisted(() => ({
  workspace: {
    status: "ready" as string,
    actor: { id: "actor-a" } as { id: string } | null,
    selectedWorkspace: { id: "workspace-a" } as { id: string } | null,
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => mock.workspace,
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: mock.request }),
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
): PublishingCalendarPage {
  return {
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
  return page(
    items,
    nextCursor,
    query.get("timezone") ?? "UTC",
    query.get("from") ?? "2026-03-01T00:00:00Z",
    query.get("to") ?? "2026-04-01T00:00:00Z",
    mock.workspace.selectedWorkspace?.id ?? "workspace-a",
  );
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
    };
    mock.request.mockReset();
    mock.request.mockResolvedValue(page([]));
    vi.setSystemTime(new Date("2026-03-08T01:30:00Z"));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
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
    fireEvent.click(screen.getByText("Today"));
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
    };
    const { rerender } = render(<CalendarClient />);
    await act(async () => {});
    expect(mock.request).not.toHaveBeenCalled();
    mock.workspace = {
      status: "ready",
      actor: { id: "actor-a" },
      selectedWorkspace: null,
      generation: 3,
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
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(3));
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
});
