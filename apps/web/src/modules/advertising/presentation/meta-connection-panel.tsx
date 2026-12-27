"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Connection = {
  id: string;
  state: string;
  revision: number;
  verifiedAt: string | null;
  readiness: "credential_ready" | "reconnect_required" | "not_connected";
  reason: string | null;
  accountCount: number;
};
type Account = {
  id: string;
  connectionId: string;
  name: string;
  currency: string;
  timezone: string;
  state: string;
  revision: number;
  verifiedAt: string;
};
type Candidate = {
  id: string;
  selectionId: string;
  connectionId: string;
  name: string;
  currency: string;
  timezone: string;
  accountStatus: number;
  expiresAt: string;
};
type Page<T> = {
  items: T[];
  nextCursor: string | null;
  configuration: "configured" | "unavailable";
};
type Props = {
  onAccountsChange: (accounts: Account[], scopeKey: string) => void;
};
type Scope = {
  actor: string;
  workspace: string;
  generation: number;
  role: string;
  session: string;
  signedIn: boolean;
  ready: boolean;
};
const BASE = "/api/advertising/:workspaceId/connections/meta";
const LIMIT = 25;
const unknownOutcome =
  "The Meta connection outcome is unknown. Check the saved state before trying again.";
const safeMessage = (error: unknown, fallback: string) => {
  if (!(error instanceof ApiError)) return fallback;
  if (error.code === "INTERNAL_ERROR" && error.fields?.outcome === "unknown")
    return unknownOutcome;
  switch (error.code) {
    case "PROVIDER_UNAVAILABLE":
      return "Meta connection is not configured on the server. Offline drafts remain available.";
    case "FORBIDDEN":
      return "An active workspace owner is required for this action.";
    case "NOT_FOUND":
      return "This workspace or connection is no longer available. Refresh to reload access.";
    case "CONFLICT":
      return "The connection changed. Reload its current state before trying again.";
    case "VALIDATION_ERROR": {
      const fields = error.fields;
      return fields
        ? Object.keys(fields)
            .map((key) => `${key}: ${fields[key]}`)
            .join(" · ")
        : "The request was rejected. Review the displayed choices and retry.";
    }
    case "RATE_LIMITED":
      return "Too many requests. Wait briefly, then retry.";
    case "UNAUTHENTICATED":
      return "Your sign-in session is no longer available.";
    default:
      return fallback;
  }
};
const readinessText = (row: Connection) =>
  row.readiness === "credential_ready"
    ? "Connected; credential is available"
    : row.readiness === "reconnect_required"
      ? "Reconnect required"
      : "Not connected";
const reasonText = (reason: string | null) =>
  (
    ({
      connection_error: "connection error",
      reconnect_required: "reconnect required",
      missing: "credential missing",
      expired: "credential expired",
      revoked: "credential revoked",
      unavailable: "credential unavailable",
    }) as Record<string, string>
  )[reason ?? ""] ?? "additional check required";
const accountStatusText = (status: number) =>
  (
    ({
      1: "active",
      2: "disabled",
      3: "unsettled",
      7: "pending review",
      8: "pending settlement",
      9: "in grace period",
      100: "pending closure",
      101: "closed",
    }) as Record<number, string>
  )[status] ?? "status unavailable";
const selectableCandidate = (row: Candidate) =>
  row.accountStatus === 1 && Date.parse(row.expiresAt) > Date.now();
const dedupe = <T extends { id: string }>(old: T[], next: T[]) => [
  ...new Map([...old, ...next].map((row) => [row.id, row])).values(),
];

export function MetaConnectionPanel({ onAccountsChange }: Props) {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const auth = useAuth();
  const scope = useMemo<Scope>(
    () => ({
      actor: workspace.actor?.id ?? "",
      workspace: workspace.selectedWorkspace?.id ?? "",
      generation: workspace.generation,
      role: workspace.selectedWorkspace?.role ?? "",
      session: auth.sessionId ?? "",
      signedIn: Boolean(auth.isLoaded && auth.isSignedIn),
      ready:
        workspace.status === "ready" &&
        Boolean(workspace.actor?.id && workspace.selectedWorkspace?.id) &&
        Boolean(auth.isLoaded && auth.isSignedIn && auth.sessionId),
    }),
    [
      workspace.actor?.id,
      workspace.generation,
      workspace.selectedWorkspace?.id,
      workspace.selectedWorkspace?.role,
      workspace.status,
      auth.isLoaded,
      auth.isSignedIn,
      auth.sessionId,
    ],
  );
  const scopeKey = JSON.stringify(scope);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const mounted = useRef(true);
  const readSequence = useRef(0);
  const mutationSequence = useRef(0);
  const readControllers = useRef(new Set<AbortController>());
  const mutationControllers = useRef(new Set<AbortController>());
  const [connections, setConnections] = useState<Connection[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [connectionCursor, setConnectionCursor] = useState<string | null>(null);
  const [accountCursor, setAccountCursor] = useState<string | null>(null);
  const [candidateCursor, setCandidateCursor] = useState<string | null>(null);
  const accountQueryGeneration = useRef(0);
  const [accountFilterState, setAccountFilterState] = useState({
    scope: "",
    connectionId: "",
    revision: 0,
  });
  const accountFilter =
    accountFilterState.scope === scopeKey
      ? accountFilterState.connectionId
      : "";
  const [status, setStatus] = useState<
    "loading" | "ready" | "error" | "unavailable" | "blocked"
  >("loading");
  const [loadedScope, setLoadedScope] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [selectedCandidate, setSelectedCandidate] = useState("");
  const lastAccountFilterRead = useRef(0);
  const owner = scope.role === "owner" && scope.ready;
  const canRead = scope.ready && Boolean(scope.actor && scope.workspace);
  const safeOnAccountsChange = useRef(onAccountsChange);
  safeOnAccountsChange.current = onAccountsChange;

  const isCurrent = useCallback(
    (key: string, seq?: number) =>
      mounted.current &&
      currentScope.current === key &&
      (seq === undefined || seq === readSequence.current),
    [],
  );
  const publishAccounts = useCallback((rows: Account[], key: string) => {
    if (mounted.current && currentScope.current === key)
      safeOnAccountsChange.current(rows, key);
  }, []);
  const invalidateReads = useCallback(() => {
    readSequence.current++;
    for (const controller of readControllers.current) controller.abort();
    readControllers.current.clear();
  }, []);
  const invalidateMutations = useCallback(() => {
    mutationSequence.current++;
    for (const controller of mutationControllers.current) controller.abort();
    mutationControllers.current.clear();
  }, []);
  const load = useCallback(
    async (
      append = false,
      resource: "all" | "connections" | "accounts" | "pending" = "all",
    ) => {
      const key = scopeKey;
      if (!mounted.current || currentScope.current !== key || !canRead) return;
      invalidateReads();
      const seq = readSequence.current;
      const queryGeneration = accountQueryGeneration.current;
      const valid = () =>
        isCurrent(key, seq) &&
        (!(resource === "all" || resource === "accounts") ||
          queryGeneration === accountQueryGeneration.current);
      const controller = new AbortController();
      readControllers.current.add(controller);
      setStatus("loading");
      setNotice("");
      if (!append) {
        if (resource === "all" || resource === "connections") {
          setConnections([]);
          setConnectionCursor(null);
        }
        if (resource === "all" || resource === "accounts") {
          setAccounts([]);
          setAccountCursor(null);
          publishAccounts([], key);
        }
        if (resource === "all" || resource === "pending") {
          setCandidates([]);
          setCandidateCursor(null);
        }
      }
      const pageUrl = (
        kind: string,
        cursor: string | null,
        connectionId?: string,
      ) => {
        const query = new URLSearchParams({ kind, limit: String(LIMIT) });
        if (connectionId) query.set("connectionId", connectionId);
        if (cursor) query.set("cursor", cursor);
        return `${BASE}?${query}`;
      };
      const pendingUrl = (cursor: string | null) =>
        `${BASE}/pending?${new URLSearchParams({ limit: String(LIMIT), ...(cursor ? { cursor } : {}) })}`;
      try {
        const jobs: Promise<unknown>[] = [];
        if (resource === "all" || resource === "connections")
          jobs.push(
            request<Page<Connection>>(
              pageUrl("connections", append ? connectionCursor : null),
              { signal: controller.signal },
            ),
          );
        if (resource === "all" || resource === "accounts")
          jobs.push(
            request<Page<Account>>(
              pageUrl(
                "accounts",
                append ? accountCursor : null,
                accountFilter || undefined,
              ),
              { signal: controller.signal },
            ),
          );
        if (owner && (resource === "all" || resource === "pending"))
          jobs.push(
            request<Page<Candidate>>(
              pendingUrl(append ? candidateCursor : null),
              { signal: controller.signal },
            ),
          );
        const results = await Promise.all(jobs);
        if (!valid()) return;
        let index = 0;
        if (resource === "all" || resource === "connections") {
          const page = results[index++] as Page<Connection>;
          if (page.configuration === "unavailable") {
            setLoadedScope(key);
            setStatus("unavailable");
            setNotice(
              "Meta connection is unavailable because server configuration or secure credential storage is not available. Offline drafts remain available.",
            );
            return;
          }
          setConnections((old) =>
            append ? dedupe(old, page.items) : dedupe([], page.items),
          );
          setConnectionCursor(page.nextCursor);
        }
        if (resource === "all" || resource === "accounts") {
          const page = results[index++] as Page<Account>;
          if (page.configuration === "unavailable") {
            setLoadedScope(key);
            setStatus("unavailable");
            setNotice(
              "Meta connection is unavailable because server configuration or secure credential storage is not available. Offline drafts remain available.",
            );
            return;
          }
          const next = append
            ? dedupe(accounts, page.items)
            : dedupe([], page.items);
          setAccounts(next);
          setAccountCursor(page.nextCursor);
          publishAccounts(next, key);
        }
        if (owner && (resource === "all" || resource === "pending")) {
          const page = results[index] as Page<Candidate>;
          if (page.configuration === "unavailable") {
            setLoadedScope(key);
            setStatus("unavailable");
            setNotice(
              "Meta connection configuration is unavailable. Offline drafts remain available.",
            );
            return;
          }
          setCandidates((old) =>
            append ? dedupe(old, page.items) : dedupe([], page.items),
          );
          setCandidateCursor(page.nextCursor);
        } else if (!owner) setCandidates([]);
        setLoadedScope(key);
        setStatus("ready");
      } catch (error) {
        if (
          !valid() ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          return;
        if (resource === "all" || resource === "connections")
          setConnections([]);
        if (resource === "all" || resource === "accounts") {
          setAccounts([]);
          publishAccounts([], key);
        }
        if (resource === "all" || resource === "pending") setCandidates([]);
        setLoadedScope(key);
        setStatus(
          error instanceof ApiError && error.code === "PROVIDER_UNAVAILABLE"
            ? "unavailable"
            : "error",
        );
        setNotice(
          safeMessage(error, "Meta connection details could not be loaded."),
        );
      } finally {
        readControllers.current.delete(controller);
        controller.abort();
      }
    },
    [
      canRead,
      scopeKey,
      request,
      isCurrent,
      connectionCursor,
      accountCursor,
      candidateCursor,
      accountFilter,
      owner,
      accounts,
      publishAccounts,
      invalidateReads,
    ],
  );
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      invalidateReads();
      invalidateMutations();
    };
  }, [invalidateReads, invalidateMutations]);
  useEffect(() => {
    invalidateReads();
    invalidateMutations();
    setConnections([]);
    setAccounts([]);
    setCandidates([]);
    setConnectionCursor(null);
    setAccountCursor(null);
    setCandidateCursor(null);
    setLoadedScope("");
    setNotice("");
    setStatus(canRead ? "loading" : "blocked");
    setBusy("");
    setSelectedCandidate("");
    safeOnAccountsChange.current([], scopeKey);
    setAccountFilterState((old) => ({
      scope: scopeKey,
      connectionId: "",
      revision: old.revision,
    }));
  }, [scopeKey, canRead, invalidateReads, invalidateMutations]);
  useEffect(() => {
    if (!canRead || !mounted.current || currentScope.current !== scopeKey)
      return;
    void loadRef.current();
  }, [scopeKey, canRead]);
  useEffect(() => {
    if (
      accountFilterState.revision === 0 ||
      accountFilterState.revision === lastAccountFilterRead.current
    )
      return;
    lastAccountFilterRead.current = accountFilterState.revision;
    if (
      canRead &&
      mounted.current &&
      currentScope.current === scopeKey &&
      accountFilterState.scope === scopeKey
    )
      void loadRef.current(false, "accounts");
  }, [
    accountFilterState.revision,
    accountFilterState.scope,
    scopeKey,
    canRead,
  ]);
  useEffect(() => {
    if (!owner) {
      setCandidates([]);
      setCandidateCursor(null);
      invalidateMutations();
    }
  }, [owner, invalidateMutations]);
  useEffect(() => {
    if (!scope.ready) return;
    const params = new URLSearchParams(window.location.search);
    const statuses = params.getAll("meta_status");
    const workspaceIds = params.getAll("workspaceId");
    if (statuses.length === 0 && workspaceIds.length === 0) return;
    const statusHint = statuses[0];
    const hint =
      statuses.length === 1 &&
      statusHint &&
      ["connected", "denied", "restart_required", "unknown"].includes(
        statusHint,
      )
        ? statusHint
        : "restart_required";
    const hintedWorkspace = workspaceIds.length === 1 ? workspaceIds[0] : null;
    if (hintedWorkspace !== scope.workspace || hint !== "connected")
      void loadRef.current();
    if (hintedWorkspace && hintedWorkspace !== scope.workspace)
      setNotice(
        "Meta returned to a different workspace. Choose that workspace with the existing workspace picker to view its connection state.",
      );
    else if (hint === "unknown") setNotice(unknownOutcome);
    else if (hint === "denied")
      setNotice(
        "Meta did not complete the connection. You can start a new connection when ready.",
      );
    else if (hint === "restart_required")
      setNotice(
        "The Meta connection could not be resumed. Reload current connection state or start a new flow.",
      );
    else
      setNotice(
        "Meta returned to this settings page. Checking the saved connection and available accounts…",
      );
    const clean = new URL(window.location.href);
    clean.searchParams.delete("meta_status");
    clean.searchParams.delete("workspaceId");
    window.history.replaceState(
      {},
      "",
      `${clean.pathname}${clean.search}${clean.hash}`,
    );
  }, [scope.workspace, scope.ready]);

  const mutate = async (
    label: string,
    callback: (signal: AbortSignal, valid: () => boolean) => Promise<void>,
  ) => {
    if (!owner || !mounted.current || currentScope.current !== scopeKey) return;
    invalidateReads();
    invalidateMutations();
    accountQueryGeneration.current++;
    const key = scopeKey;
    const seq = ++mutationSequence.current;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setBusy(label);
    setNotice("");
    const valid = () =>
      mounted.current &&
      currentScope.current === key &&
      mutationSequence.current === seq &&
      owner;
    try {
      await callback(controller.signal, valid);
      if (!valid()) return;
    } catch (error) {
      if (
        !valid() ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      await loadRef.current();
      if (!valid()) return;
      setNotice(
        safeMessage(
          error,
          "Meta connection could not be updated. Reload to check its saved state.",
        ),
      );
    } finally {
      mutationControllers.current.delete(controller);
      if (valid()) setBusy("");
      controller.abort();
    }
  };
  const start = (connection?: Connection) =>
    mutate(
      connection ? `reconnect:${connection.id}` : "connect",
      async (signal, valid) => {
        const body = connection
          ? {
              mode: "reconnect",
              connectionId: connection.id,
              expectedRevision: connection.revision,
            }
          : { mode: "connect" };
        const result = await request<{
          redirectUrl: string;
          expiresAt: string;
        }>(`${BASE}/start`, {
          method: "POST",
          body: JSON.stringify(body),
          signal,
        });
        if (!valid()) return;
        const url = new URL(result.redirectUrl);
        if (
          url.protocol !== "https:" ||
          url.hostname !== "www.facebook.com" ||
          url.port ||
          url.username ||
          url.password ||
          url.pathname !== "/v26.0/dialog/oauth" ||
          url.hash ||
          [...url.searchParams.keys()].some(
            (key) =>
              ![
                "client_id",
                "redirect_uri",
                "response_type",
                "scope",
                "state",
              ].includes(key),
          ) ||
          ["client_id", "redirect_uri", "response_type", "scope", "state"].some(
            (key) => url.searchParams.getAll(key).length !== 1,
          ) ||
          url.searchParams.get("response_type") !== "code" ||
          !valid()
        )
          throw new Error(
            "The server returned an authorization destination that cannot be opened safely.",
          );
        window.location.assign(url.toString());
      },
    );
  const select = () => {
    const candidate = candidates.find(
      (row) => row.selectionId === selectedCandidate,
    );
    if (!candidate || !selectableCandidate(candidate)) return;
    void mutate("select", async (signal, valid) => {
      if (!valid()) return;
      await request(`${BASE}/select`, {
        method: "POST",
        body: JSON.stringify({ selectionId: candidate.selectionId }),
        signal,
      });
      if (!valid()) return;
      setNotice(
        "The account choice was submitted. Reloading saved connections and accounts…",
      );
      await loadRef.current();
      if (!valid()) return;
    });
  };
  const disconnect = (row: Connection) => {
    if (
      !window.confirm(
        "Disconnect this Meta connection from Advertising? This removes local credential access and invalidates related local readiness. It does not revoke Meta permissions, pause remote campaigns, or confirm that remote delivery has stopped.",
      )
    )
      return;
    void mutate(`disconnect:${row.id}`, async (signal, valid) => {
      if (!valid()) return;
      await request(`${BASE}/${encodeURIComponent(row.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ expectedRevision: row.revision }),
        signal,
      });
      if (!valid()) return;
      await loadRef.current();
      if (!valid()) return;
    });
  };
  const visibleStatus =
    loadedScope === scopeKey ? status : canRead ? "loading" : "blocked";
  const visibleConnections = loadedScope === scopeKey ? connections : [];
  const visibleAccounts = loadedScope === scopeKey ? accounts : [];
  const visibleCandidates = loadedScope === scopeKey && owner ? candidates : [];
  const canStart = owner && visibleStatus === "ready";
  return (
    <section
      className="surface section-space"
      aria-labelledby="meta-connection-heading"
    >
      <h3 id="meta-connection-heading">Meta ad account connection</h3>
      {!scope.ready ? (
        <p role="status">
          {auth.isLoaded && !auth.isSignedIn
            ? "Sign in and choose a workspace to view advertising connections."
            : "Loading the current workspace and sign-in session…"}
        </p>
      ) : (
        <>
          {scope.role === "member" && (
            <p>
              Workspace members can view connection status. An owner must
              connect, reconnect, choose accounts, or disconnect.
            </p>
          )}
          {notice && (
            <div
              className={
                status === "error" || status === "unavailable"
                  ? "inline-notice"
                  : "muted"
              }
              role={status === "error" ? "alert" : "status"}
            >
              {notice}
            </div>
          )}
          {visibleStatus === "loading" && (
            <p role="status">Loading saved Meta connections and accounts…</p>
          )}
          {visibleStatus === "blocked" && (
            <p role="status">
              Choose a ready workspace and active sign-in session to view
              connections.
            </p>
          )}
          {visibleStatus === "error" && (
            <button type="button" onClick={() => void load()}>
              Retry loading Meta connections
            </button>
          )}
          {visibleStatus === "unavailable" && (
            <p>
              Offline campaign drafts remain available while Meta connection
              setup is unavailable.
            </p>
          )}
          {visibleStatus === "ready" && visibleConnections.length === 0 && (
            <p>No Meta connections are saved for this workspace.</p>
          )}
          {visibleStatus === "ready" && (
            <ul>
              {visibleConnections.map((row) => (
                <li key={row.id}>
                  <strong>{readinessText(row)}</strong> · {row.accountCount}{" "}
                  saved accounts · revision {row.revision}
                  {row.reason ? ` · ${reasonText(row.reason)}` : ""}
                  {row.verifiedAt ? (
                    <span>
                      {" "}
                      · verified {new Date(row.verifiedAt).toLocaleString()}
                    </span>
                  ) : null}
                  {owner && (
                    <span>
                      {" "}
                      <button
                        type="button"
                        disabled={!canStart || Boolean(busy)}
                        onClick={() => void start(row)}
                      >
                        Reconnect
                      </button>{" "}
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => disconnect(row)}
                      >
                        Disconnect
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {loadedScope === scopeKey && connectionCursor && (
            <button
              type="button"
              disabled={visibleStatus === "loading"}
              onClick={() => void load(true, "connections")}
            >
              Load more connections
            </button>
          )}
          {owner && (
            <button
              type="button"
              disabled={!canStart || Boolean(busy)}
              onClick={() => void start()}
            >
              {busy === "connect" ? "Starting…" : "Connect Meta account"}
            </button>
          )}
          {loadedScope === scopeKey && visibleConnections.length > 0 && (
            <label htmlFor="meta-account-connection-filter">
              Filter saved accounts by connection{" "}
              <select
                id="meta-account-connection-filter"
                value={accountFilter}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  if (mutationControllers.current.size > 0) return;
                  accountQueryGeneration.current++;
                  invalidateReads();
                  setStatus("loading");
                  setAccounts([]);
                  publishAccounts([], scopeKey);
                  setAccountCursor(null);
                  setAccountFilterState({
                    scope: scopeKey,
                    connectionId: event.target.value,
                    revision: accountFilterState.revision + 1,
                  });
                }}
              >
                <option value="">All connections</option>
                {visibleConnections.map((row) => (
                  <option key={row.id} value={row.id}>
                    Connection · {readinessText(row)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {visibleStatus === "ready" && visibleAccounts.length === 0 && (
            <p>
              No persisted Meta ad accounts are available in this workspace yet.
            </p>
          )}
          {visibleAccounts.length > 0 && (
            <>
              <h4>Saved ad accounts</h4>
              <ul>
                {visibleAccounts.map((row) => (
                  <li key={row.id}>
                    {row.name} · {row.currency} · {row.timezone} ·{" "}
                    {row.state.replaceAll("_", " ")}
                  </li>
                ))}
              </ul>
            </>
          )}
          {loadedScope === scopeKey && accountCursor && (
            <button
              type="button"
              disabled={visibleStatus === "loading"}
              onClick={() => void load(true, "accounts")}
            >
              Load more saved accounts
            </button>
          )}
          {owner && visibleCandidates.length > 0 && (
            <fieldset>
              <legend>Choose an account returned by Meta</legend>
              <p>
                Choices expire at the displayed time and are not saved accounts
                until selected.
              </p>
              {visibleCandidates.map((row) => (
                <label key={row.id} style={{ display: "block" }}>
                  <input
                    type="radio"
                    name="meta-account-candidate"
                    value={row.selectionId}
                    checked={selectedCandidate === row.selectionId}
                    disabled={!selectableCandidate(row)}
                    onChange={() => setSelectedCandidate(row.selectionId)}
                  />{" "}
                  {row.name} · {row.currency} · {row.timezone} ·{" "}
                  {accountStatusText(row.accountStatus)} · expires{" "}
                  {new Date(row.expiresAt).toLocaleString()}
                </label>
              ))}
              <button
                type="button"
                disabled={
                  !visibleCandidates.some(
                    (row) =>
                      row.selectionId === selectedCandidate &&
                      selectableCandidate(row),
                  ) || Boolean(busy)
                }
                onClick={select}
              >
                Save selected account
              </button>
            </fieldset>
          )}
          {owner && loadedScope === scopeKey && candidateCursor && (
            <button
              type="button"
              disabled={visibleStatus === "loading"}
              onClick={() => void load(true, "pending")}
            >
              Load more account choices
            </button>
          )}
        </>
      )}
    </section>
  );
}
