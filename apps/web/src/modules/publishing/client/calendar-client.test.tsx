// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
function page(
  items: PublishingCalendarItem[],
  nextCursor: string | null = null,
): PublishingCalendarPage {
  return {
    workspaceId: "workspace-a",
    from: "2026-03-01T05:00:00Z",
    to: "2026-04-01T04:00:00Z",
    displayTimeZone: "America/New_York",
    coverage: {
      dateBasis: "current_snapshot_scheduled_at",
      plannedDrafts: "unavailable",
    },
    items,
    nextCursor,
  };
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
    const newer = item({ revision: 2, state: "outcome_unknown" });
    expect(mergeCalendarItems([old], [newer])).toEqual([newer]);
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
    mock.request.mockResolvedValue(
      page([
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
          displayDate: "2026-03-10",
        }),
        item({
          placementId: "10000000-0000-4000-8000-000000000004",
          state: "awaiting_user_action",
          displayDate: "2026-03-11",
        }),
        item({
          placementId: "10000000-0000-4000-8000-000000000005",
          state: "failed",
          displayDate: "2026-03-12",
        }),
      ]),
    );
    render(<CalendarClient />);
    await screen.findByText(/Planned drafts are unavailable/);
    expect(mock.request.mock.calls[0]?.[0]).toContain(
      "/api/publishing/workspaces/:workspaceId/calendar?",
    );
    expect(mock.request.mock.calls[0]?.[0]).toContain("timezone=");
    expect(mock.request.mock.calls[0]?.[0]).not.toContain("/drafts");
    expect(screen.getByText(/Planned drafts are unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(await screen.findByText("03:30:00 -04:00 · scheduled")).toBeTruthy();
    expect(screen.getByText("21:00:00 -04:00 · processing")).toBeTruthy();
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
    mock.request.mockResolvedValueOnce(page([item()], "opaque-token===z"));
    mock.request.mockResolvedValueOnce(
      page([
        item({
          placementId: "10000000-0000-4000-8000-000000000002",
          displayDate: "2026-03-09",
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

  it("retries the same failed page and preserves loaded rows", async () => {
    mock.request.mockResolvedValueOnce(page([item()], "page-two"));
    mock.request.mockRejectedValueOnce(new Error("network"));
    mock.request.mockResolvedValueOnce(
      page([item({ placementId: "10000000-0000-4000-8000-000000000002" })]),
    );
    render(<CalendarClient />);
    fireEvent.click(await screen.findByText("Load more placements"));
    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    expect(screen.getAllByText("03:30:00 -04:00 · scheduled")).toHaveLength(2);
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
    mock.request.mockResolvedValue(page([item({ reason: "new scope" })]));
    rerender(<CalendarClient />);
    await screen.findByRole("button", { name: /2026-03-08/ });
    fireEvent.click(screen.getByRole("button", { name: /2026-03-08/ }));
    await screen.findByText(/new scope/);
    await act(async () =>
      pending.resolve(page([item({ reason: "stale success" })])),
    );
    expect(screen.queryByText(/stale success/)).toBeNull();
  });

  it.each(["actor", "workspace", "status", "month", "timezone"] as const)(
    "discards a delayed rejection after %s changes",
    async (dimension) => {
      const pending = deferred<PublishingCalendarPage>();
      mock.request.mockReturnValueOnce(pending.promise);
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
