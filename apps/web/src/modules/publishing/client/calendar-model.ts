import { Temporal } from "@js-temporal/polyfill";
import type {
  PublishingCalendarItem,
  PublishingCalendarPage,
} from "../contracts";
import { calendarRange } from "../domain/time";

export function normalizeCalendarTimeZone(value: string): string {
  return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
    .timeZone;
}

/** Missing Identity preference defaults to UTC; an invalid stored value stays unavailable. */
export function actorCalendarTimeZone(
  value: string | null | undefined,
): string | null {
  try {
    return normalizeCalendarTimeZone(value ?? "UTC");
  } catch {
    return null;
  }
}

export function calendarCurrentMonth(timeZone: string, now = new Date()) {
  const [year, month] = calendarToday(timeZone, now).split("-").map(Number);
  return { year, month };
}

export function calendarMonthBounds(
  year: number,
  month: number,
  timeZone: string,
) {
  return calendarRange(year, month, normalizeCalendarTimeZone(timeZone));
}

export function instantIsInRange(
  value: string,
  from: string,
  to: string,
): boolean {
  const instant = Temporal.Instant.from(value);
  return (
    Temporal.Instant.compare(instant, Temporal.Instant.from(from)) >= 0 &&
    Temporal.Instant.compare(instant, Temporal.Instant.from(to)) < 0
  );
}

export function mergeCalendarItems(
  current: readonly PublishingCalendarItem[],
  incoming: readonly PublishingCalendarItem[],
): PublishingCalendarItem[] {
  const latest = new Map<string, PublishingCalendarItem>();
  for (const item of [...current, ...incoming]) {
    const prior = latest.get(item.placementId);
    if (!prior || item.revision >= prior.revision)
      latest.set(item.placementId, item);
  }
  return [...latest.values()].sort((a, b) => {
    const byTime = Temporal.Instant.compare(
      Temporal.Instant.from(a.scheduledAt),
      Temporal.Instant.from(b.scheduledAt),
    );
    return byTime || a.placementId.localeCompare(b.placementId);
  });
}

export function calendarToday(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function calendarMonthLabel(
  year: number,
  month: number,
  timeZone: string,
): string {
  const date = new Date(Date.UTC(year, month - 1, 1, 12));
  return new Intl.DateTimeFormat("en-AU", {
    month: "long",
    year: "numeric",
    timeZone,
  }).format(date);
}

export function calendarWeekStart(year: number, month: number): number {
  const day = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return (day + 6) % 7;
}

export type CalendarPage = PublishingCalendarPage;

/** Only a concrete owner placement and bounded month can select a calendar destination. */
export function calendarPlacementDeepLink(
  parameters: Pick<URLSearchParams, "getAll"> | null,
) {
  const months = parameters?.getAll("month") ?? [];
  const placements = parameters?.getAll("placementId") ?? [];
  if (
    months.length !== 1 ||
    placements.length !== 1 ||
    !/^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(months[0]) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      placements[0],
    )
  )
    return null;
  const [year, month] = months[0].split("-").map(Number);
  return { year, month, placementId: placements[0].toLowerCase() };
}
