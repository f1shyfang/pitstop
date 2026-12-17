"use client";

import { Temporal } from "@js-temporal/polyfill";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { ACTOR_TIME_ZONES } from "@/modules/identity/domain/prefs";
import {
  type PublicationState,
  type PublishingCalendarItem,
  type PublishingCalendarPage,
  publicationStates,
} from "../contracts";
import {
  actorCalendarTimeZone,
  calendarCurrentMonth,
  calendarMonthBounds,
  calendarMonthLabel,
  calendarPlacementDeepLink,
  calendarToday,
  calendarWeekStart,
  instantIsInRange,
  mergeCalendarItems,
} from "./calendar-model";
import { CalendarReviewQueue } from "./calendar-review-queue";
import { PlacementEditor } from "./placement-editor";
import { PublicationDelivery } from "./publication-delivery";

const publicationStateLabels: Record<PublicationState, string> = {
  draft: "Planned draft",
  scheduled: "Scheduled",
  dispatching: "Dispatching",
  processing: "Processing",
  awaiting_user_action: "Awaiting user action",
  published: "Published",
  blocked: "Blocked",
  failed: "Failed",
  outcome_unknown: "Outcome unknown",
  cancelled: "Cancelled",
};

type Snapshot = Readonly<{
  key: string;
  items: readonly PublishingCalendarItem[];
  cursor: string | null;
  exhausted: boolean;
  plannedDraftsUnavailable: boolean;
  phase: "loading" | "ready" | "error";
  preferenceStale?: boolean;
}>;

// Only a reschedule increments the revision. Confirmation and cancellation
// can supersede a draft at the same revision.
function newerPlacement(
  previous: PublishingCalendarItem,
  next: PublishingCalendarItem,
) {
  if (previous.revision !== next.revision)
    return previous.revision > next.revision ? previous : next;
  if (previous.state !== "draft" && next.state === "draft") return previous;
  if (
    previous.state !== "draft" &&
    previous.state !== "scheduled" &&
    next.state === "scheduled"
  )
    return previous;
  return next;
}

export function CalendarClient() {
  return (
    <Suspense fallback={<p role="status">Loading your publishing calendar…</p>}>
      <CalendarContent />
    </Suspense>
  );
}

function CalendarContent() {
  const deepLink = calendarPlacementDeepLink(useSearchParams());
  const linkKey = deepLink
    ? `${deepLink.year}-${deepLink.month}:${deepLink.placementId}`
    : "";
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const actorId = workspace.actor?.id ?? "";
  const workspaceId = workspace.selectedWorkspace?.id ?? "";
  const actorZone = actorCalendarTimeZone(workspace.actor?.timezone);
  const preferenceVersion = workspace.preferenceVersion;
  const generation = workspace.generation;
  const preferenceKey = [
    actorId,
    workspaceId,
    workspace.generation,
    preferenceVersion,
    actorZone,
  ].join("\u0000");
  const [navigation, setNavigation] = useState<{
    scope: string;
    linkKey: string;
    year: number;
    month: number;
  } | null>(null);
  const [override, setOverride] = useState<{
    scope: string;
    zone: string;
  } | null>(null);
  const explicitZone = override?.scope === preferenceKey ? override.zone : null;
  const canonicalZone = actorZone ? (explicitZone ?? actorZone) : null;
  const monthDate =
    navigation?.scope === preferenceKey && navigation.linkKey === linkKey
      ? navigation
      : canonicalZone
        ? (deepLink ?? calendarCurrentMonth(canonicalZone))
        : { year: 2000, month: 1 };
  const deepLinkScope = `${preferenceKey}\u0000${linkKey}`;
  const handledDeepLink = useRef("");
  const setMonthDate = (date: { year: number; month: number }) => {
    handledDeepLink.current = deepLinkScope;
    setNavigation({ scope: preferenceKey, linkKey, ...date });
  };
  const livePreferenceKey = useRef(preferenceKey);
  livePreferenceKey.current = preferenceKey;
  const [preferenceSave, setPreferenceSave] = useState<{
    scope: string;
    phase: "saving" | "error";
    message?: string;
  } | null>(null);
  const activeSave = useRef<{
    scope: string;
    controller: AbortController;
  } | null>(null);
  useEffect(
    () => () => {
      if (activeSave.current?.scope === preferenceKey) {
        activeSave.current.controller.abort();
        activeSave.current = null;
      }
    },
    [preferenceKey],
  );
  const saveBusy =
    preferenceSave?.scope === preferenceKey &&
    preferenceSave.phase === "saving";
  const saveError =
    preferenceSave?.scope === preferenceKey && preferenceSave.phase === "error"
      ? preferenceSave.message
      : null;
  const eligibleDefault =
    explicitZone !== null &&
    ACTOR_TIME_ZONES.some((zone) => zone === explicitZone) &&
    explicitZone !== actorZone;
  const refreshSavedTimeZone = async () => {
    const live = workspace.current();
    if (
      livePreferenceKey.current !== preferenceKey ||
      live.status !== "ready" ||
      live.actor?.id !== actorId ||
      live.selectedWorkspace?.id !== workspaceId ||
      live.generation !== workspace.generation ||
      live.preferenceVersion !== preferenceVersion
    )
      return;
    await workspace.refresh();
  };
  const saveDefaultTimeZone = async () => {
    if (
      !eligibleDefault ||
      !explicitZone ||
      activeSave.current ||
      workspace.status !== "ready"
    )
      return;
    const scope = preferenceKey;
    const controller = new AbortController();
    activeSave.current = { scope, controller };
    const current = () => {
      const live = workspace.current();
      return (
        !controller.signal.aborted &&
        livePreferenceKey.current === scope &&
        live.status === "ready" &&
        live.actor?.id === actorId &&
        live.generation === workspace.generation &&
        live.selectedWorkspace?.id === workspaceId &&
        live.preferenceVersion === preferenceVersion
      );
    };
    setPreferenceSave({ scope, phase: "saving" });
    try {
      await request("/api/identity/me/preferences", {
        method: "PATCH",
        signal: controller.signal,
        body: JSON.stringify({
          version: preferenceVersion,
          timezone: explicitZone,
        }),
      });
      if (!current()) return;
      // Bootstrap owns the persisted actor zone/version; no optimistic local preference.
      await workspace.refresh();
      if (current()) setPreferenceSave(null);
    } catch (error) {
      if (current())
        setPreferenceSave({
          scope,
          phase: "error",
          message:
            error instanceof Error
              ? error.message
              : "Default timezone could not be saved.",
        });
    } finally {
      if (activeSave.current?.controller === controller)
        activeSave.current = null;
    }
  };
  const filterScope = [
    actorId,
    workspaceId,
    workspace.generation,
    workspace.status,
  ].join("\u0000");
  const [stateFilter, setStateFilter] = useState<{
    scope: string;
    state: PublicationState;
  } | null>(null);
  const publicationState =
    stateFilter?.scope === filterScope ? stateFilter.state : undefined;
  const [selectedDay, setSelectedDay] = useState<{
    key: string;
    date: string;
    placementId?: string;
  } | null>(null);
  const key = [
    actorId,
    workspaceId,
    workspace.generation,
    workspace.status,
    monthDate.year,
    monthDate.month,
    canonicalZone,
    preferenceVersion,
    explicitZone === null ? "preferred" : "override",
    publicationState ?? "all",
  ].join("\u0000");
  const bounds = useMemo(
    () =>
      canonicalZone
        ? calendarMonthBounds(monthDate.year, monthDate.month, canonicalZone)
        : null,
    [monthDate.year, monthDate.month, canonicalZone],
  );
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  // Retain evidence for submitted reviews only. Pagination and closing the
  // editor must not reinstate a superseded placement from a late response.
  const reviews = useMemo(
    () => ({ key, rows: new Map<string, PublishingCalendarItem>() }),
    [key],
  );
  const reconcilePage = useCallback(
    (items: readonly PublishingCalendarItem[]) => {
      if (!bounds) return [];
      return mergeCalendarItems(
        [],
        items.map((row) => reviews.rows.get(row.placementId) ?? row),
      ).filter(
        (row) =>
          instantIsInRange(row.scheduledAt, bounds.start, bounds.end) &&
          (publicationState === undefined || row.state === publicationState),
      );
    },
    [bounds, reviews, publicationState],
  );
  const liveKey = useRef(key);
  liveKey.current = key;
  const ordinal = useRef(0);
  const active = useRef<{ key: string; controller: AbortController } | null>(
    null,
  );
  const busy = useRef(false);
  const commandOwners = useRef(
    new Map<
      object,
      {
        key: string;
        item: PublishingCalendarItem;
        pending: boolean;
        recoverable?: boolean;
      }
    >(),
  );
  const [, setCommandRevision] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestedReload.current = null;
    };
  }, []);
  const requestedReload = useRef<string | null>(null);
  const [reloadScope, setReloadScope] = useState<string | null>(null);
  const flushReload = useRef<() => void>(() => {});

  const loadPage = useCallback(
    async (
      scopeKey: string,
      cursor: string | null,
      existing: readonly PublishingCalendarItem[],
      supersede = false,
    ) => {
      if (
        !mounted.current ||
        scopeKey !== liveKey.current ||
        (busy.current && !supersede) ||
        (supersede && (cursor !== null || existing.length !== 0)) ||
        !bounds ||
        !canonicalZone
      )
        return;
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
        mounted.current &&
        scopeKey === liveKey.current &&
        scopeOrdinal === ordinal.current;
      let rejectedScope = false;
      try {
        const query = new URLSearchParams({
          timezone: canonicalZone,
          from: bounds.start,
          to: bounds.end,
          limit: "50",
        });
        if (explicitZone === null)
          query.set("preferenceVersion", String(preferenceVersion));
        if (publicationState !== undefined)
          query.set("state", publicationState);
        if (cursor !== null) query.set("cursor", cursor);
        const page = await request<
          PublishingCalendarPage & { preferenceVersion?: number }
        >(
          `/api/publishing/workspaces/:workspaceId/calendar?${query.toString()}`,
          { signal: controller.signal },
        );
        if (!valid()) return;
        if (
          page.state !== publicationState ||
          (publicationState !== undefined &&
            page.items.some((row) => row.state !== publicationState))
        )
          throw Error("calendar_publication_state_changed");
        if (
          page.workspaceId !== workspaceId ||
          page.displayTimeZone !== canonicalZone ||
          Date.parse(page.from) !== Date.parse(bounds.start) ||
          Date.parse(page.to) !== Date.parse(bounds.end) ||
          (explicitZone === null &&
            page.preferenceVersion !== preferenceVersion)
        ) {
          rejectedScope = true;
          throw Error("calendar_scope_changed");
        }
        for (const row of page.items) {
          const prior = reviews.rows.get(row.placementId);
          if (prior)
            reviews.rows.set(row.placementId, newerPlacement(prior, row));
        }
        setSnapshot({
          key: scopeKey,
          items: reconcilePage(mergeCalendarItems(existing, page.items)),
          cursor: page.nextCursor,
          exhausted: page.nextCursor === null,
          plannedDraftsUnavailable:
            page.coverage.plannedDrafts === "unavailable",
          phase: "ready",
        });
      } catch (error) {
        if (!valid()) return;
        const stalePreference =
          rejectedScope ||
          (error as { fields?: Record<string, string> } | null)?.fields
            ?.preferenceVersion === "stale";
        setSnapshot({
          key: scopeKey,
          items: stalePreference ? [] : existing,
          cursor: stalePreference ? null : cursor,
          exhausted: false,
          plannedDraftsUnavailable:
            snapshot?.key === scopeKey
              ? snapshot.plannedDraftsUnavailable
              : false,
          phase: "error",
          preferenceStale: stalePreference,
        });
      } finally {
        if (valid()) {
          busy.current = false;
          if (active.current?.controller === controller) active.current = null;
        }
      }
    },
    [
      bounds,
      canonicalZone,
      explicitZone,
      preferenceVersion,
      publicationState,
      workspaceId,
      request,
      snapshot,
      reviews,
      reconcilePage,
    ],
  );
  const loadPageLatest = useRef(loadPage);
  loadPageLatest.current = loadPage;
  const scopeCanLoad = useRef(false);
  scopeCanLoad.current =
    workspace.status === "ready" &&
    Boolean(actorId) &&
    Boolean(workspaceId) &&
    Boolean(canonicalZone);

  flushReload.current = () => {
    const current = workspace.current();
    if (
      !mounted.current ||
      requestedReload.current !== key ||
      key !== liveKey.current ||
      [...commandOwners.current.values()].some(
        (owner) => owner.key === key && owner.pending,
      ) ||
      current.status !== "ready" ||
      current.actor?.id !== actorId ||
      current.selectedWorkspace?.id !== workspaceId ||
      current.generation !== generation ||
      current.preferenceVersion !== preferenceVersion ||
      actorCalendarTimeZone(current.actor?.timezone) !== actorZone
    )
      return;
    requestedReload.current = null;
    setReloadScope(null);
    void loadPageLatest.current(key, null, [], true);
  };

  useEffect(() => {
    ordinal.current += 1;
    active.current?.controller.abort();
    active.current = null;
    busy.current = false;
    requestedReload.current = null;
    setReloadScope(null);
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

  const retireReadyEditors = useCallback(() => {
    for (const [token, owner] of commandOwners.current) {
      if (owner.key === key && !owner.pending && !owner.recoverable)
        commandOwners.current.delete(token);
    }
    if (mounted.current) setCommandRevision((value) => value + 1);
  }, [key]);
  const previousLinkScope = useRef(deepLinkScope);
  useEffect(() => {
    if (previousLinkScope.current === deepLinkScope) return;
    previousLinkScope.current = deepLinkScope;
    handledDeepLink.current = "";
    retireReadyEditors();
    setSelectedDay(null);
  }, [deepLinkScope, retireReadyEditors]);
  const visible = snapshot?.key === key ? snapshot : null;
  useEffect(() => {
    if (
      !deepLink ||
      handledDeepLink.current === deepLinkScope ||
      !visible ||
      visible.phase !== "ready" ||
      monthDate.year !== deepLink.year ||
      monthDate.month !== deepLink.month
    )
      return;
    const item = visible.items.find(
      (item) => item.placementId === deepLink.placementId,
    );
    if (!item) return;
    handledDeepLink.current = deepLinkScope;
    setSelectedDay({
      key,
      date: item.displayDate,
      placementId: item.placementId,
    });
  }, [deepLink, deepLinkScope, visible, monthDate.year, monthDate.month, key]);
  const today = canonicalZone ? calendarToday(canonicalZone) : null;
  const label = canonicalZone
    ? calendarMonthLabel(monthDate.year, monthDate.month, canonicalZone)
    : "Calendar timezone unavailable";
  const firstDay = calendarWeekStart(monthDate.year, monthDate.month);
  const totalDays = new Date(
    Date.UTC(monthDate.year, monthDate.month, 0),
  ).getUTCDate();
  const dayItems =
    visible?.items.filter(
      (item) =>
        selectedDay?.key === key &&
        item.displayDate === selectedDay.date &&
        (!selectedDay.placementId ||
          item.placementId === selectedDay.placementId),
    ) ?? [];
  const retainedItems = [...commandOwners.current.values()]
    .filter((owner) => owner.key === key)
    .map((owner) => reviews.rows.get(owner.item.placementId) ?? owner.item);
  const editorItems = mergeCalendarItems(retainedItems, dayItems);
  function observeReview(
    placementId: string,
    value: {
      revision: number;
      state: string;
      scheduledAt: string;
      timeZone: string;
      chosenOffset: string;
    },
  ) {
    const prior = reviews.rows.get(placementId);
    if (
      !mounted.current ||
      liveKey.current !== reviews.key ||
      !canonicalZone ||
      !prior
    )
      return;
    if (prior.revision === value.revision && prior.state === value.state)
      return;
    const local = Temporal.Instant.from(value.scheduledAt).toZonedDateTimeISO(
      canonicalZone,
    );
    const current = newerPlacement(prior, {
      placementId,
      revision: value.revision,
      state: value.state,
      reason: value.state === "draft" ? "reschedule_requires_approval" : null,
      scheduledAt: value.scheduledAt,
      sourceTimeZone: value.timeZone,
      chosenOffset: value.chosenOffset,
      displayDate: local.toPlainDate().toString(),
      displayTime: local
        .toPlainTime()
        .toString({ fractionalSecondDigits: "auto" }),
      displayOffset: local.offset,
    });
    if (current === prior) return;
    reviews.rows.set(placementId, current);
    setSnapshot((previous) =>
      previous?.key === reviews.key
        ? { ...previous, items: reconcilePage(previous.items) }
        : previous,
    );
    setCommandRevision((value) => value + 1);
  }
  const days = new Map<string, { placements: number; plannedDrafts: number }>();
  for (const item of visible?.items ?? []) {
    const counts = days.get(item.displayDate) ?? {
      placements: 0,
      plannedDrafts: 0,
    };
    if (item.state === "draft") counts.plannedDrafts++;
    else counts.placements++;
    days.set(item.displayDate, counts);
  }
  const changeMonth = (delta: number) => {
    const next = new Date(
      Date.UTC(monthDate.year, monthDate.month - 1 + delta, 1),
    );
    setMonthDate({
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
    });
  };
  const retryOrNext = () => {
    if (!visible || busy.current) return;
    void loadPage(key, visible.cursor, visible.items);
  };
  const filterLocked =
    selectedDay?.key === key ||
    [...commandOwners.current.values()].some((owner) => owner.key === key);
  const zones = [
    ...new Set([
      ...ACTOR_TIME_ZONES,
      ...(canonicalZone ? [canonicalZone] : []),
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
      <CalendarReviewQueue
        key={[
          actorId,
          workspaceId,
          workspace.generation,
          workspace.status,
        ].join(":")}
      />
      <label className="inline">
        Display timezone{" "}
        <select
          value={explicitZone ?? "preferred"}
          disabled={saveBusy}
          onChange={(event) => {
            handledDeepLink.current = deepLinkScope;
            setOverride(
              event.target.value === "preferred"
                ? null
                : { scope: preferenceKey, zone: event.target.value },
            );
          }}
        >
          <option value="preferred">
            Saved timezone ({actorZone ?? "unavailable"})
          </option>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </label>

      {eligibleDefault && (
        <Button disabled={saveBusy} onClick={() => void saveDefaultTimeZone()}>
          {saveBusy ? "Saving default timezone…" : "Save as default timezone"}
        </Button>
      )}
      {saveError && (
        <p role="alert">
          {saveError}{" "}
          <Button onClick={() => void refreshSavedTimeZone()}>
            Refresh saved timezone
          </Button>
        </p>
      )}
      {explicitZone &&
        !ACTOR_TIME_ZONES.some((zone) => zone === explicitZone) && (
          <p className="muted">
            This timezone is available for temporary display only.
          </p>
        )}
      {!canonicalZone && (
        <p role="alert">
          Your saved timezone is unavailable. Select a supported timezone and
          save it as your default to view calendar dates.
        </p>
      )}
      {canonicalZone && (
        <>
          <label className="inline">
            Publication state{" "}
            <select
              value={publicationState ?? "all"}
              disabled={
                filterLocked || saveBusy || workspace.status !== "ready"
              }
              onChange={(event) => {
                const value = event.target.value;
                const live = workspace.current();
                if (
                  live.status !== "ready" ||
                  live.actor?.id !== actorId ||
                  live.selectedWorkspace?.id !== workspaceId ||
                  live.generation !== generation
                )
                  return;
                if (
                  filterLocked ||
                  saveBusy ||
                  !scopeCanLoad.current ||
                  key !== liveKey.current
                )
                  return;
                if (value === "all") setStateFilter(null);
                else if (publicationStates.includes(value as PublicationState))
                  setStateFilter({
                    scope: filterScope,
                    state: value as PublicationState,
                  });
              }}
            >
              <option value="all">All publication states</option>
              {publicationStates.map((state) => (
                <option key={state} value={state}>
                  {publicationStateLabels[state]}
                </option>
              ))}
            </select>
          </label>
          {filterLocked && (
            <p className="muted">
              Close this day and finish pending placement changes before
              changing the filter.
            </p>
          )}
          {deepLink && publicationState !== undefined && (
            <p className="muted">
              Choose All publication states to look for a linked placement
              outside this filter.
            </p>
          )}
          {publicationState !== undefined && (
            <p className="muted">
              Showing {publicationStateLabels[publicationState].toLowerCase()}{" "}
              dated placements. The undated review queue is unchanged.
            </p>
          )}
          <div className="calendar-toolbar">
            <h2>{label}</h2>
            <div className="inline">
              <Button onClick={() => changeMonth(-1)} title="Previous month">
                ‹
              </Button>
              <Button
                onClick={() => {
                  setMonthDate(calendarCurrentMonth(canonicalZone));
                }}
              >
                Today
              </Button>
              <Button onClick={() => changeMonth(1)} title="Next month">
                ›
              </Button>
            </div>
          </div>
          <p className="muted">
            Calendar days and times follow {canonicalZone}. Items show the
            server supplied local time and UTC offset.
          </p>
          {reloadScope === key && (
            <p role="status">
              Saved placement changes are awaiting calendar readback. Previous
              states remain visible while other placement commands finish or are
              resolved.
            </p>
          )}
          {visible?.phase === "loading" && (
            <p className="muted" role="status">
              Loading your publishing calendar…
            </p>
          )}
          {visible?.phase === "error" && (
            <div className="inline-notice" role="alert">
              {visible.preferenceStale ? (
                <>
                  Calendar could not load because your saved timezone changed.{" "}
                  <Button onClick={() => void refreshSavedTimeZone()}>
                    Refresh saved timezone
                  </Button>
                </>
              ) : (
                <>
                  {visible.items.length
                    ? "This calendar page could not load. Your loaded placements are still shown. "
                    : "Calendar could not load. "}
                  <Button onClick={retryOrNext}>Retry</Button>
                </>
              )}
            </div>
          )}
          <div className="calendar-grid">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(
              (weekday) => (
                <div className="calendar-weekday" key={weekday}>
                  {weekday}
                </div>
              ),
            )}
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
                const counts = days.get(day);
                return (
                  <button
                    type="button"
                    className={`calendar-day ${day === today ? "today" : ""}`}
                    key={day}
                    onClick={() => {
                      handledDeepLink.current = deepLinkScope;
                      if (selectedDay?.key !== key || selectedDay.date !== day)
                        retireReadyEditors();
                      setSelectedDay({ key, date: day });
                    }}
                    aria-label={`${day}${day === today ? ", Today" : ""}`}
                  >
                    <span>{dayNumber}</span>
                    {day === today && <strong>Today</strong>}
                    {Boolean(counts?.placements) && (
                      <small>
                        {counts?.placements} placement
                        {counts?.placements === 1 ? "" : "s"}
                      </small>
                    )}
                    {Boolean(counts?.plannedDrafts) && (
                      <small>
                        {counts?.plannedDrafts} planned draft
                        {counts?.plannedDrafts === 1 ? "" : "s"}
                      </small>
                    )}
                  </button>
                );
              },
            )}
          </div>
          {(selectedDay?.key === key || retainedItems.length > 0) && (
            <section className="surface section-space">
              <div className="inline">
                <h3>
                  {selectedDay?.key === key
                    ? selectedDay.date
                    : "Saved placement editors"}
                </h3>
                {selectedDay?.key === key && (
                  <Button
                    onClick={() => {
                      handledDeepLink.current = deepLinkScope;
                      retireReadyEditors();
                      setSelectedDay(null);
                    }}
                  >
                    Close
                  </Button>
                )}
              </div>
              {editorItems.length ? (
                editorItems.map((item) => (
                  <div key={item.placementId}>
                    {!dayItems.some(
                      (row) => row.placementId === item.placementId,
                    ) && <p>Saved placement editor for {item.displayDate}.</p>}
                    <p>
                      {item.displayTime} {item.displayOffset} ·{" "}
                      {item.state === "draft"
                        ? "Planned draft"
                        : item.state.replaceAll("_", " ")}
                      {item.reason ? ` · ${item.reason}` : ""}
                    </p>
                    {item.state === "draft" && (
                      <p className="muted">
                        This planned draft is not approved for publishing.
                      </p>
                    )}
                    <PlacementEditor
                      key={item.placementId}
                      placementId={item.placementId}
                      observedPlacement={
                        reviews.rows.get(item.placementId) ??
                        (visible?.phase === "ready"
                          ? (visible.items.find(
                              (row) => row.placementId === item.placementId,
                            ) ?? null)
                          : null)
                      }
                      onRead={(value) => observeReview(item.placementId, value)}
                      onCommandStart={(kind) => {
                        if (
                          kind === "review" &&
                          !reviews.rows.has(item.placementId)
                        )
                          reviews.rows.set(item.placementId, item);
                        const token = {};
                        commandOwners.current.set(token, {
                          key,
                          item,
                          pending: true,
                        });
                        if (mounted.current)
                          setCommandRevision((value) => value + 1);
                        return (keepEditor = false, recoverable = false) => {
                          const owner = commandOwners.current.get(token);
                          if (!owner) return;
                          if (keepEditor)
                            commandOwners.current.set(token, {
                              ...owner,
                              pending: false,
                              recoverable,
                            });
                          else commandOwners.current.delete(token);
                          if (mounted.current)
                            setCommandRevision((value) => value + 1);
                          flushReload.current();
                        };
                      }}
                      onChanged={(draft) => {
                        const current = workspace.current();
                        if (
                          key === liveKey.current &&
                          current.status === "ready" &&
                          current.actor?.id === actorId &&
                          current.selectedWorkspace?.id === workspaceId &&
                          current.generation === generation &&
                          current.preferenceVersion === preferenceVersion &&
                          actorCalendarTimeZone(current.actor?.timezone) ===
                            actorZone
                        ) {
                          if (draft)
                            observeReview(item.placementId, {
                              ...draft,
                              state: "draft",
                            });
                          requestedReload.current = key;
                          setReloadScope(key);
                          // Replacing rows would abort other editors' scoped hooks.
                          // Read once their submitted commands have settled.
                          flushReload.current();
                        }
                      }}
                    />
                    <PublicationDelivery
                      placementId={item.placementId}
                      refreshKey={`${item.revision}:${item.state}`}
                    />
                  </div>
                ))
              ) : visible?.phase === "ready" && visible.exhausted ? (
                <p className="muted">
                  {publicationState === undefined
                    ? "No placements on this day."
                    : "No placements match this publication state on this day."}
                </p>
              ) : null}
            </section>
          )}
          {visible && !visible.exhausted && visible.phase === "ready" && (
            <p>
              <Button onClick={retryOrNext}>Load more placements</Button>
            </p>
          )}
          {visible?.exhausted && visible.items.length === 0 && (
            <p className="muted">
              {publicationState === undefined
                ? `Nothing scheduled in ${label}.`
                : `No dated placements match this publication state in ${label}.`}
            </p>
          )}
          {visible &&
            (visible.plannedDraftsUnavailable || visible.phase === "ready") && (
              <p className="muted">
                {visible.plannedDraftsUnavailable && (
                  <>Planned drafts are unavailable in this calendar. </>
                )}
                Unscheduled drafts remain in the{" "}
                <a href="/studio/library">Library</a>.
              </p>
            )}
        </>
      )}
    </>
  );
}

function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="button compact" {...props} />;
}
