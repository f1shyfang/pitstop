"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type {
  PilotOAuthRecoveryItem,
  PilotOAuthRecoveryPage,
} from "../application/pilot-oauth-recovery-contract";

import {
  type OAuthWriteGuard,
  oauthDeadline,
  oauthDeadlineCurrent,
} from "./oauth-selection-recovery";

const messages: Record<
  NonNullable<PilotOAuthRecoveryItem["blockedReason"]>,
  string
> = {
  original_session_required:
    "Continue in the original owner session. Known expired work can be closed by maintenance.",
  retained_key_unavailable:
    "The original authorization key is unavailable. The existing slot remains counted.",
  expired:
    "This authorization has expired and is awaiting known-outcome cleanup.",
  original_allocation_unavailable:
    "The original connection allocation changed. Known local work can still be cancelled.",
  outcome_unknown:
    "The provider outcome is uncertain. This authorization will not be retried automatically.",
};
const origins: Record<PilotOAuthRecoveryItem["provider"], string> = {
  tiktok: "https://www.tiktok.com",
  instagram: "https://www.facebook.com",
  youtube: "https://accounts.google.com",
  linkedin: "https://www.linkedin.com",
};
/** Standalone child component. Parent mounting awaits the binding lease. No
 * authorization response, OAuth state or session proof is persisted in a store. */
export function ConnectionRecoveryList({
  notify,
  onChanged,
  refreshKey = 0,
  lockedFlowId,
  locked = false,
  allowLockedCancellation = false,
  writeGuard,
  acquireWrite,
  releaseWrite,
  onCancel,
  onInventory,
}: {
  notify: (message: string) => void;
  onChanged?: (closedFlowId: string) => void | Promise<void>;
  refreshKey?: number;
  lockedFlowId?: string;
  locked?: boolean;
  allowLockedCancellation?: boolean;
  writeGuard?: OAuthWriteGuard;
  acquireWrite?: () => boolean;
  releaseWrite?: () => void;
  onCancel?: (item: PilotOAuthRecoveryItem) => Promise<void>;
  onInventory?: (
    items: readonly PilotOAuthRecoveryItem[],
    complete: boolean,
  ) => void;
}) {
  const workspace = useWorkspace(),
    { request } = useWorkspaceApi();
  const owner = workspace.selectedWorkspace?.role === "owner",
    scope = `${workspace.actor?.id}:${workspace.selectedWorkspace?.id}:${workspace.generation}:${workspace.selectedWorkspace?.role}`;
  const latestScope = useRef(scope);
  latestScope.current = scope;
  const live = useRef(true);
  const actionBusy = useRef<string | null>(null);
  const readVersion = useRef(0);
  const rows = useRef<readonly PilotOAuthRecoveryItem[]>([]);
  const inventoryCallback = useRef(onInventory);
  inventoryCallback.current = onInventory;
  const current = useCallback(() => {
    const actual = workspace.current();
    return (
      live.current &&
      actual.status === "ready" &&
      `${actual.actor?.id}:${actual.selectedWorkspace?.id}:${actual.generation}:${actual.selectedWorkspace?.role}` ===
        scope
    );
  }, [workspace, scope]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [items, setItems] = useState<readonly PilotOAuthRecoveryItem[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [status, setStatus] = useState<"loading" | "ready" | "error">("loading"),
    [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    async (after: string | null = null) => {
      if (!owner || !current()) return;
      const captured = scope;
      const version = ++readVersion.current;
      const epoch = writeGuard?.current.epoch;
      setStatus("loading");
      try {
        const page = await request<PilotOAuthRecoveryPage>(
          `/api/publishing/workspaces/:workspaceId/connection-flows${after ? `?cursor=${encodeURIComponent(after)}` : ""}`,
        );
        if (
          !current() ||
          latestScope.current !== captured ||
          version !== readVersion.current ||
          epoch !== writeGuard?.current.epoch
        )
          return;
        const merged = after
          ? [
              ...new Map(
                [...rows.current, ...page.items].map((item) => [
                  item.flowId,
                  item,
                ]),
              ).values(),
            ]
          : page.items;
        rows.current = merged;
        setItems(merged);
        inventoryCallback.current?.(merged, page.nextCursor === null);
        setCursor(page.nextCursor);
        setStatus("ready");
      } catch (error) {
        if (
          version !== readVersion.current ||
          epoch !== writeGuard?.current.epoch ||
          !current() ||
          latestScope.current !== captured ||
          (error instanceof Error && error.name === "AbortError")
        )
          return;
        setStatus("error");
      }
    },
    [owner, request, scope, current, writeGuard],
  );
  useEffect(() => {
    void scope;
    void refreshKey;
    ++readVersion.current;
    rows.current = [];
    setItems([]);
    setCursor(null);
    setBusy(null);
    if (owner) void load();
  }, [scope, owner, load, refreshKey]);
  async function action(
    item: PilotOAuthRecoveryItem,
    kind: "resume" | "choose" | "cancel",
  ) {
    if (kind === "resume" && !oauthDeadlineCurrent(item.expiresAt)) {
      if (current())
        notify(
          "The authorization expired or its deadline is unavailable. Refresh authorizations before continuing.",
        );
      return;
    }
    const knownCancellation =
      kind === "cancel" &&
      allowLockedCancellation &&
      lockedFlowId === item.flowId;
    if (
      !owner ||
      !current() ||
      actionBusy.current === scope ||
      (locked && !knownCancellation) ||
      (lockedFlowId === item.flowId && !knownCancellation)
    )
      return;
    if (kind === "cancel" && onCancel) {
      await onCancel(item);
      return;
    }
    if (acquireWrite && !acquireWrite()) return;
    ++readVersion.current;
    actionBusy.current = scope;
    const captured = scope;
    setBusy(item.flowId);
    try {
      if (kind === "choose") {
        const url = new URL(window.location.href);
        url.searchParams.delete("publishingConnection");
        url.searchParams.set("publishingFlow", item.flowId);
        if (current() && latestScope.current === captured)
          window.location.assign(url.toString());
        return;
      }
      const result = await request<{
        authorizationUrl?: string;
        flowId?: unknown;
        expiresAt?: unknown;
      }>(
        `/api/publishing/oauth/:workspaceId/${encodeURIComponent(item.flowId)}/${kind}`,
        {
          method: "POST",
          body: JSON.stringify({ expectedFlowRevision: item.revision }),
        },
      );
      if (!current() || latestScope.current !== captured) return;
      if (kind === "resume") {
        const url = new URL(result.authorizationUrl ?? "");
        if (
          url.origin !== origins[item.provider] ||
          url.username ||
          url.password ||
          url.hash
        )
          throw new Error("invalid_authorization_destination");
        if (
          (result.flowId !== undefined &&
            (typeof result.flowId !== "string" ||
              result.flowId.toLowerCase() !== item.flowId.toLowerCase())) ||
          (result.expiresAt !== undefined &&
            oauthDeadline(result.expiresAt) !== oauthDeadline(item.expiresAt))
        ) {
          notify(
            "The authorization response could not be verified. Refresh authorizations before continuing.",
          );
          return;
        }
        if (
          !oauthDeadlineCurrent(item.expiresAt) ||
          (result.expiresAt !== undefined &&
            !oauthDeadlineCurrent(result.expiresAt))
        ) {
          notify(
            "This authorization expired before it could be opened. Refresh authorizations before continuing.",
          );
          return;
        }
        window.location.assign(url.toString());
        return;
      }
      notify("Connection authorization cancelled.");
      await load();
      if (current() && latestScope.current === captured)
        await onChanged?.(item.flowId);
    } catch (error) {
      if (
        !current() ||
        latestScope.current !== captured ||
        (error instanceof Error && error.name === "AbortError")
      )
        return;
      notify(
        "This authorization changed or is unavailable. Reload its current status.",
      );
      await load();
    } finally {
      releaseWrite?.();
      if (actionBusy.current === captured) actionBusy.current = null;
      if (current() && latestScope.current === captured) setBusy(null);
    }
  }
  if (!owner) return null;
  return (
    <section
      aria-label="Unfinished connection authorizations"
      className="section-space"
    >
      <h3>Unfinished authorizations</h3>
      {status === "ready" && (
        <button type="button" onClick={() => void load()}>
          Refresh authorizations
        </button>
      )}
      {status === "loading" && (
        <p role="status">Loading unfinished authorizations…</p>
      )}
      {status === "error" && (
        <p role="alert">
          Unfinished authorizations could not load.{" "}
          <button type="button" onClick={() => void load()}>
            Retry authorizations
          </button>
        </p>
      )}
      {status === "ready" && items.length === 0 && (
        <p className="muted">No unfinished authorizations.</p>
      )}
      {items.map((item) => (
        <div className="info-row" key={item.flowId}>
          <div>
            <strong>{item.provider}</strong>
            <p>
              {item.mode === "connect"
                ? "New account"
                : item.mode === "restore"
                  ? "Reconnect account"
                  : "Refresh connection"}{" "}
              · {item.phase.replaceAll("_", " ")}
            </p>
            <p className="muted">
              Expires {new Date(item.expiresAt).toLocaleString()}
            </p>
            {item.blockedReason && <p>{messages[item.blockedReason]}</p>}
          </div>
          <div>
            {item.actions.resumeAuthorization && (
              <button
                type="button"
                disabled={
                  busy !== null ||
                  locked ||
                  lockedFlowId === item.flowId ||
                  !oauthDeadlineCurrent(item.expiresAt)
                }
                onClick={() => void action(item, "resume")}
              >
                Resume authorization
              </button>
            )}
            {item.actions.chooseAccount && (
              <button
                type="button"
                disabled={
                  busy !== null || locked || lockedFlowId === item.flowId
                }
                onClick={() => void action(item, "choose")}
              >
                Choose account
              </button>
            )}
            {item.actions.cancelKnown && (
              <button
                type="button"
                disabled={
                  busy !== null ||
                  (locked &&
                    !(
                      allowLockedCancellation && lockedFlowId === item.flowId
                    )) ||
                  (lockedFlowId === item.flowId && !allowLockedCancellation)
                }
                onClick={() => void action(item, "cancel")}
              >
                {busy === item.flowId ? "Updating…" : "Cancel authorization"}
              </button>
            )}
          </div>
        </div>
      ))}
      {cursor && (
        <button
          type="button"
          disabled={status === "loading" || busy !== null}
          onClick={() => void load(cursor)}
        >
          Load more authorizations
        </button>
      )}
    </section>
  );
}
