"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { usePlanningFetch } from "@/modules/planning/client/api";
import { isUuid } from "@/modules/planning/domain/contracts";
import { Button, Icon } from "./ui";

type Chat = { id: string; title: string; createdAt: string };
type Page = { items: Chat[]; nextCursor: string | null };
const empty: Page = { items: [], nextCursor: null };
const pageSize = 8;

function appendPage(previous: Page, page: Page, cursors: Set<string>) {
  if (!page || !Array.isArray(page.items) || page.items.length > pageSize)
    return null;
  const ids = new Set(previous.items.map((row) => row.id));
  for (const row of page.items) {
    if (
      !row ||
      !isUuid(row.id) ||
      ids.has(row.id) ||
      typeof row.title !== "string" ||
      !row.title.trim() ||
      typeof row.createdAt !== "string" ||
      !Number.isFinite(Date.parse(row.createdAt))
    )
      return null;
    ids.add(row.id);
  }
  const next = page.nextCursor;
  if (
    next !== null &&
    (typeof next !== "string" ||
      !next ||
      next.length > 1024 ||
      cursors.has(next) ||
      !page.items.length)
  )
    return null;
  return { items: [...previous.items, ...page.items], nextCursor: next };
}

// Home remounts on an actor, session, role or workspace change.
export function WorkspaceChats() {
  const identity = useWorkspace();
  const request = usePlanningFetch("resource-denied");
  const latest = useRef({ request, identity });
  latest.current = { request, identity };
  const [page, setPage] = useState<Page>(empty);
  const [error, setError] = useState<"first" | "retry" | "reload" | null>(null);
  const [loading, setLoading] = useState(true);
  const inFlight = useRef<AbortController | null>(null);
  const cursors = useRef(new Set<string>());
  const load = useCallback(async (previous: Page) => {
    if (inFlight.current) return;
    const { request, identity } = latest.current;
    const controller = new AbortController();
    const current = () => {
      const now = identity.current();
      return (
        !controller.signal.aborted &&
        now.status === "ready" &&
        now.selectedWorkspace?.id === identity.selectedWorkspace?.id &&
        now.actor?.id === identity.actor?.id &&
        now.selectedWorkspace?.role === identity.selectedWorkspace?.role &&
        now.generation === identity.generation
      );
    };
    if (!current()) return;
    inFlight.current = controller;
    setLoading(true);
    setError(null);
    const cursor = previous.nextCursor;
    try {
      const params = new URLSearchParams({ pageSize: String(pageSize) });
      if (cursor) params.set("cursor", cursor);
      const response = await request<Page>(`/api/planning/threads?${params}`, {
        signal: controller.signal,
      });
      if (!current()) return;
      if (!cursor) cursors.current.clear();
      const next = appendPage(previous, response, cursors.current);
      if (!next) {
        setError("reload");
        return;
      }
      if (next.nextCursor) cursors.current.add(next.nextCursor);
      setPage(next);
    } catch (cause) {
      if (!current()) return;
      const status =
        cause && typeof cause === "object" && "status" in cause
          ? Number(cause.status)
          : 0;
      if ([401, 403, 404].includes(status)) {
        cursors.current.clear();
        setPage(empty);
      }
      setError(!cursor ? "first" : status === 422 ? "reload" : "retry");
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (current()) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(empty);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [load]);
  return (
    <section className="surface section-space">
      <div className="inline">
        <h2 className="label">Recent chats</h2>
        <Button href="/home/new">New chat</Button>
      </div>
      {page.items.map((item) => (
        <Link
          className="info-row"
          href={`/home/planning/${item.id}`}
          key={item.id}
        >
          <strong>{item.title}</strong>
          <time dateTime={item.createdAt}>
            {new Date(item.createdAt).toLocaleString()}
          </time>
          <Icon name="chevron" size={18} />
        </Link>
      ))}
      {loading ? (
        <p role="status">Loading chats…</p>
      ) : error ? (
        <>
          <p role="status">
            {error === "reload"
              ? "This list is out of date. Reload to see the latest chats."
              : "Could not load workspace chats."}
          </p>
          <Button onClick={() => void load(error === "retry" ? page : empty)}>
            {error === "reload" ? "Reload chats" : "Retry loading chats"}
          </Button>
        </>
      ) : page.nextCursor ? (
        <Button onClick={() => void load(page)}>Load older chats</Button>
      ) : !page.items.length ? (
        <p>No workspace chats yet.</p>
      ) : null}
    </section>
  );
}
