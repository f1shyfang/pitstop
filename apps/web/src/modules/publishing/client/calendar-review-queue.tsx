"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { usePlanningFetch } from "@/modules/planning/client/api";

type QueueItem = Readonly<{
  id: string;
  campaignId: string;
  revision: number;
  title: string;
}>;
type QueuePage = Readonly<{ items: QueueItem[]; nextCursor: string | null }>;
type QueueState = Readonly<{
  items: QueueItem[];
  cursor: string | null;
  phase: "loading" | "ready" | "error";
}>;

/** Remounted by the Calendar's actor/workspace generation key, independently of dated reads. */
export function CalendarReviewQueue() {
  const workspace = useWorkspace();
  const request = usePlanningFetch();
  const [state, setState] = useState<QueueState>({
    items: [],
    cursor: null,
    phase: "loading",
  });
  const ordinal = useRef(0);
  const active = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const load = useCallback(
    async (cursor: string | null, existing: QueueItem[]) => {
      if (
        busy.current ||
        workspace.status !== "ready" ||
        !workspace.actor ||
        !workspace.selectedWorkspace
      )
        return;
      busy.current = true;
      const attempt = ++ordinal.current;
      const controller = new AbortController();
      active.current = controller;
      const valid = () =>
        attempt === ordinal.current && !controller.signal.aborted;
      setState({ items: existing, cursor, phase: "loading" });
      try {
        const params = new URLSearchParams({
          view: "calendar",
          pageSize: "25",
        });
        if (cursor !== null) params.set("cursor", cursor);
        const page = await request<QueuePage>(
          `/api/planning/review-queue?${params}`,
          { signal: controller.signal },
        );
        if (!valid()) return;
        const items = new Map(existing.map((item) => [item.id, item]));
        for (const item of page.items) {
          const previous = items.get(item.id);
          if (!previous || item.revision >= previous.revision)
            items.set(item.id, item);
        }
        setState({
          items: [...items.values()],
          cursor: page.nextCursor,
          phase: "ready",
        });
      } catch {
        if (valid()) setState({ items: existing, cursor, phase: "error" });
      } finally {
        if (valid()) busy.current = false;
      }
    },
    [request, workspace.status, workspace.actor, workspace.selectedWorkspace],
  );
  const latestLoad = useRef(load);
  latestLoad.current = load;
  useEffect(() => {
    void latestLoad.current(null, []);
    return () => {
      ordinal.current++;
      active.current?.abort();
      busy.current = false;
    };
  }, []);
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace
  )
    return null;
  return (
    <section
      className="surface section-space"
      aria-label="Undated review queue"
    >
      <h3>Undated campaigns needing review</h3>
      {state.items.length > 0 && (
        <ul>
          {state.items.map((item) => (
            <li key={item.id}>
              <a
                href={`/strategy/campaign/${encodeURIComponent(item.campaignId)}`}
              >
                {item.title}
              </a>{" "}
              <span className="muted">Revision {item.revision}</span>
            </li>
          ))}
        </ul>
      )}
      {state.phase === "loading" && <p role="status">Loading review queue…</p>}
      {state.phase === "error" && (
        <p role="alert">
          Review queue is unavailable.{" "}
          <button
            type="button"
            className="button compact"
            onClick={() => void load(state.cursor, state.items)}
          >
            Retry review queue
          </button>
        </p>
      )}
      {state.phase === "ready" &&
        state.items.length === 0 &&
        state.cursor === null && (
          <p className="muted">No campaigns need review.</p>
        )}
      {state.phase === "ready" && state.cursor !== null && (
        <button
          type="button"
          className="button compact"
          onClick={() => void load(state.cursor, state.items)}
        >
          Load more review campaigns
        </button>
      )}
    </section>
  );
}
