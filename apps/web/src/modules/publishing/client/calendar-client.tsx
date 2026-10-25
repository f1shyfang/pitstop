"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";

type CalendarItem = Readonly<{
  id: string;
  state: string;
  reason: string | null;
}>;

export function CalendarClient() {
  const { request } = useWorkspaceApi();
  const [date, setDate] = useState(() => new Date());
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [day, setDay] = useState<number | null>(null);
  const month = useMemo(
    () =>
      new Intl.DateTimeFormat("en-AU", {
        month: "long",
        year: "numeric",
      }).format(date),
    [date],
  );
  const load = useCallback(async () => {
    setStatus("loading");
    try {
      const result = await request<CalendarItem[]>(
        "/api/publishing/workspaces/:workspaceId/drafts",
      );
      setItems(result);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [request]);
  useEffect(() => {
    void load();
  }, [load]);
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const start = (first.getDay() + 6) % 7;
  const total = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const scheduled = items.filter(
    (item) =>
      item.state === "scheduled" ||
      item.state === "processing" ||
      item.state === "awaiting_user_action" ||
      item.state === "outcome_unknown",
  );
  const change = (delta: number) =>
    setDate(
      (current) =>
        new Date(current.getFullYear(), current.getMonth() + delta, 1),
    );
  return (
    <>
      <div className="calendar-toolbar">
        <h2>{month}</h2>
        <div className="inline">
          <Button onClick={() => change(-1)} title="Previous month">
            ‹
          </Button>
          <Button onClick={() => setDate(new Date())}>Today</Button>
          <Button onClick={() => change(1)} title="Next month">
            ›
          </Button>
        </div>
      </div>
      <p className="muted">
        Times follow your device timezone (
        {Intl.DateTimeFormat().resolvedOptions().timeZone}).
      </p>
      {status === "loading" && (
        <p className="muted" role="status">
          Loading your publishing calendar…
        </p>
      )}
      {status === "error" && (
        <div className="inline-notice" role="alert">
          Calendar could not load.{" "}
          <Button onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {status === "ready" && scheduled.length === 0 && (
        <p className="muted">Nothing scheduled in {month}.</p>
      )}
      <div className="calendar-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
          <div className="calendar-weekday" key={label}>
            {label}
          </div>
        ))}
        {Array.from(
          { length: Math.ceil((start + total) / 7) * 7 },
          (_, index) => {
            const number = index - start + 1;
            if (number < 1 || number > total)
              return (
                <div
                  className="calendar-blank"
                  key={`blank-${date.getFullYear()}-${date.getMonth()}-${number}`}
                />
              );
            return (
              <button
                type="button"
                className={`calendar-day ${number === new Date().getDate() && date.getMonth() === new Date().getMonth() && date.getFullYear() === new Date().getFullYear() ? "today" : ""}`}
                key={`${date.getFullYear()}-${date.getMonth()}-${number}`}
                onClick={() => setDay(number)}
                aria-label={`${number} ${month}`}
              >
                <span>{number}</span>
                {number === new Date().getDate() &&
                  date.getMonth() === new Date().getMonth() &&
                  date.getFullYear() === new Date().getFullYear() && (
                    <strong>Today</strong>
                  )}
              </button>
            );
          },
        )}
      </div>
      {day !== null && (
        <section className="surface section-space">
          <div className="inline">
            <h3>
              {day} {month}
            </h3>
            <Button onClick={() => setDay(null)}>Close</Button>
          </div>
          {status === "ready" && scheduled.length === 0 ? (
            <p className="muted">Nothing scheduled for this day.</p>
          ) : (
            scheduled.map((item) => (
              <p key={item.id}>
                {item.state.replaceAll("_", " ")}
                {item.reason ? ` · ${item.reason}` : ""}
              </p>
            ))
          )}
        </section>
      )}
      {status === "ready" && items.length > 0 && (
        <section className="surface section-space">
          <h3>Publishing status</h3>
          {items.map((item) => (
            <p key={item.id}>
              {item.state.replaceAll("_", " ")}
              {item.reason ? ` · ${item.reason}` : ""}
            </p>
          ))}
        </section>
      )}
    </>
  );
}

function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="button compact" {...props} />;
}
