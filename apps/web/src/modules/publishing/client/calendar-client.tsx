"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type {
  PublishingCalendarItem,
  PublishingCalendarPage,
} from "../contracts";
import {
  calendarMonthBounds,
  calendarMonthLabel,
  calendarToday,
  calendarWeekStart,
  mergeCalendarItems,
  normalizeCalendarTimeZone,
} from "./calendar-model";
import { PlacementEditor } from "./placement-editor";
import { PublicationDelivery } from "./publication-delivery";

type Snapshot = Readonly<{
  key: string;
  items: readonly PublishingCalendarItem[];
  cursor: string | null;
  exhausted: boolean;
  plannedDraftsUnavailable: boolean;
  phase: "loading" | "ready" | "error";
}>;

export function CalendarClient() {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const [monthDate, setMonthDate] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const deviceZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    [],
  );
  const [timeZone, setTimeZone] = useState(deviceZone);
  const [selectedDay, setSelectedDay] = useState<{
    key: string;
    date: string;
  } | null>(null);
  const actorId = workspace.actor?.id ?? "";
  const workspaceId = workspace.selectedWorkspace?.id ?? "";
  let canonicalZone = "UTC";
  try {
    canonicalZone = normalizeCalendarTimeZone(timeZone);
  } catch {}
  const key = [
    actorId,
    workspaceId,
    workspace.generation,
    workspace.status,
    monthDate.year,
    monthDate.month,
    canonicalZone,
  ].join("\u0000");
  const bounds = useMemo(
    () => calendarMonthBounds(monthDate.year, monthDate.month, canonicalZone),
    [monthDate.year, monthDate.month, canonicalZone],
  );
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const liveKey = useRef(key);
  liveKey.current = key;
  const ordinal = useRef(0);
  const active = useRef<{ key: string; controller: AbortController } | null>(
    null,
  );
  const busy = useRef(false);

  const loadPage = useCallback(
    async (
      scopeKey: string,
      cursor: string | null,
      existing: readonly PublishingCalendarItem[],
    ) => {
      if (scopeKey !== liveKey.current || busy.current) return;
      const scopeOrdinal = ++ordinal.current;
      active.current?.controller.abort();
      const controller = new AbortController();
      active.current = { key: scopeKey, controller };
      busy.current = true;
      const prior = snapshot?.key === scopeKey ? snapshot : null;
      setSnapshot({
        key: scopeKey,
        items: existing,
        cursor,
        exhausted: false,
        plannedDraftsUnavailable: prior?.plannedDraftsUnavailable ?? false,
        phase: existing.length === 0 && cursor === null ? "loading" : "ready",
      });
      const valid = () =>
        scopeKey === liveKey.current && scopeOrdinal === ordinal.current;
      try {
        const query = new URLSearchParams({
          timezone: canonicalZone,
          from: bounds.start,
          to: bounds.end,
          limit: "50",
        });
        if (cursor !== null) query.set("cursor", cursor);
        const page = await request<PublishingCalendarPage>(
          `/api/publishing/workspaces/:workspaceId/calendar?${query.toString()}`,
          { signal: controller.signal },
        );
        if (!valid()) return;
        setSnapshot({
          key: scopeKey,
          items: mergeCalendarItems(existing, page.items),
          cursor: page.nextCursor,
          exhausted: page.nextCursor === null,
          plannedDraftsUnavailable:
            page.coverage.plannedDrafts === "unavailable",
          phase: "ready",
        });
      } catch {
        if (!valid()) return;
        setSnapshot({
          key: scopeKey,
          items: existing,
          cursor,
          exhausted: false,
          plannedDraftsUnavailable:
            snapshot?.key === scopeKey
              ? snapshot.plannedDraftsUnavailable
              : false,
          phase: "error",
        });
      } finally {
        if (valid()) {
          busy.current = false;
          if (active.current?.controller === controller) active.current = null;
        }
      }
    },
    [bounds.end, bounds.start, canonicalZone, request, snapshot],
  );
  const loadPageLatest = useRef(loadPage);
  loadPageLatest.current = loadPage;
  const scopeCanLoad = useRef(false);
  scopeCanLoad.current =
    workspace.status === "ready" && Boolean(actorId) && Boolean(workspaceId);

  useEffect(() => {
    ordinal.current += 1;
    active.current?.controller.abort();
    active.current = null;
    busy.current = false;
    setSelectedDay(null);
    if (scopeCanLoad.current) {
      setSnapshot({
        key,
        items: [],
        cursor: null,
        exhausted: false,
        plannedDraftsUnavailable: false,
        phase: "loading",
      });
      void loadPageLatest.current(key, null, []);
    } else {
      setSnapshot(null);
    }
    return () => {
      ordinal.current += 1;
      active.current?.controller.abort();
      if (active.current?.key === key) active.current = null;
      busy.current = false;
    };
  }, [key]);

  const visible = snapshot?.key === key ? snapshot : null;
  const today = calendarToday(canonicalZone);
  const label = calendarMonthLabel(
    monthDate.year,
    monthDate.month,
    canonicalZone,
  );
  const firstDay = calendarWeekStart(monthDate.year, monthDate.month);
  const totalDays = new Date(
    Date.UTC(monthDate.year, monthDate.month, 0),
  ).getUTCDate();
  const dayItems =
    visible?.items.filter(
      (item) =>
        selectedDay?.key === key && item.displayDate === selectedDay.date,
    ) ?? [];
  const days = new Map<string, number>();
  for (const item of visible?.items ?? [])
    days.set(item.displayDate, (days.get(item.displayDate) ?? 0) + 1);
  const changeMonth = (delta: number) =>
    setMonthDate((current) => {
      const next = new Date(
        Date.UTC(current.year, current.month - 1 + delta, 1),
      );
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 };
    });
  const retryOrNext = () => {
    if (!visible || busy.current) return;
    void loadPage(key, visible.cursor, visible.items);
  };
  const zones = [
    ...new Set([
      deviceZone,
      canonicalZone,
      "UTC",
      "America/Los_Angeles",
      "America/New_York",
      "Europe/London",
      "Europe/Paris",
      "Asia/Kolkata",
      "Asia/Tokyo",
      "Australia/Sydney",
    ]),
  ];

  return (
    <>
      <div className="calendar-toolbar">
        <h2>{label}</h2>
        <div className="inline">
          <Button onClick={() => changeMonth(-1)} title="Previous month">
            ‹
          </Button>
          <Button
            onClick={() => {
              const parts = new Intl.DateTimeFormat("en", {
                timeZone: canonicalZone,
                year: "numeric",
                month: "numeric",
              }).formatToParts(new Date());
              setMonthDate({
                year: Number(parts.find((part) => part.type === "year")?.value),
                month: Number(
                  parts.find((part) => part.type === "month")?.value,
                ),
              });
            }}
          >
            Today
          </Button>
          <Button onClick={() => changeMonth(1)} title="Next month">
            ›
          </Button>
        </div>
      </div>
      <label className="inline">
        Display timezone{" "}
        <select
          value={canonicalZone}
          onChange={(event) => setTimeZone(event.target.value)}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">
        Calendar days and times follow {canonicalZone}. Items show the server
        supplied local time and UTC offset.
      </p>
      {visible?.phase === "loading" && (
        <p className="muted" role="status">
          Loading your publishing calendar…
        </p>
      )}
      {visible?.phase === "error" && (
        <div className="inline-notice" role="alert">
          {visible.items.length
            ? "This calendar page could not load. Your loaded placements are still shown. "
            : "Calendar could not load. "}
          <Button onClick={retryOrNext}>Retry</Button>
        </div>
      )}
      <div className="calendar-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((weekday) => (
          <div className="calendar-weekday" key={weekday}>
            {weekday}
          </div>
        ))}
        {Array.from(
          { length: Math.ceil((firstDay + totalDays) / 7) * 7 },
          (_, index) => {
            const dayNumber = index - firstDay + 1;
            if (dayNumber < 1 || dayNumber > totalDays)
              return (
                <div
                  className="calendar-blank"
                  key={`blank-${monthDate.year}-${monthDate.month}-${dayNumber}`}
                />
              );
            const day = `${monthDate.year.toString().padStart(4, "0")}-${monthDate.month.toString().padStart(2, "0")}-${dayNumber.toString().padStart(2, "0")}`;
            return (
              <button
                type="button"
                className={`calendar-day ${day === today ? "today" : ""}`}
                key={day}
                onClick={() => setSelectedDay({ key, date: day })}
                aria-label={`${day}${day === today ? ", Today" : ""}`}
              >
                <span>{dayNumber}</span>
                {day === today && <strong>Today</strong>}
                {days.has(day) && (
                  <small>
                    {days.get(day)} placement{days.get(day) === 1 ? "" : "s"}
                  </small>
                )}
              </button>
            );
          },
        )}
      </div>
      {selectedDay?.key === key && (
        <section className="surface section-space">
          <div className="inline">
            <h3>{selectedDay.date}</h3>
            <Button onClick={() => setSelectedDay(null)}>Close</Button>
          </div>
          {dayItems.length ? (
            dayItems.map((item) => (
              <div key={item.placementId}>
                <p>
                  {item.displayTime} {item.displayOffset} ·{" "}
                  {item.state.replaceAll("_", " ")}
                  {item.reason ? ` · ${item.reason}` : ""}
                </p>
                <PlacementEditor
                  key={`${item.placementId}:${item.revision}:${item.state}`}
                  placementId={item.placementId}
                  onChanged={() => {
                    if (key === liveKey.current)
                      void loadPageLatest.current(key, null, []);
                  }}
                />
                <PublicationDelivery
                  placementId={item.placementId}
                  refreshKey={`${item.revision}:${item.state}`}
                />
              </div>
            ))
          ) : visible?.phase === "ready" && visible.exhausted ? (
            <p className="muted">No placements on this day.</p>
          ) : null}
        </section>
      )}
      {visible && !visible.exhausted && visible.phase === "ready" && (
        <p>
          <Button onClick={retryOrNext}>Load more placements</Button>
        </p>
      )}
      {visible?.exhausted && visible.items.length === 0 && (
        <p className="muted">Nothing scheduled in {label}.</p>
      )}
      {visible?.plannedDraftsUnavailable && (
        <p className="muted">
          Planned drafts are unavailable in this calendar. Unscheduled drafts
          remain in the Library.
        </p>
      )}
    </>
  );
}

function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="button compact" {...props} />;
}
