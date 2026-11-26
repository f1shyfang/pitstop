"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { usePerformanceRequest } from "./api";

type Source = {
  source_id: string;
  provider: string;
  upstream_account_id?: string | null;
  state: string;
  configuration_revision: string | number;
  configured: boolean;
};
type SourcePage = { items: Source[]; nextCursor: string | null };
type Option = {
  accountId: string;
  provider: "youtube" | "meta";
  label: string;
  state: "connected" | "unavailable";
};
export function MetricsSources() {
  const workspace = useWorkspace();
  return <MetricsSourceControl key={workspace.generation} />;
}
function MetricsSourceControl() {
  const workspace = useWorkspace(),
    request = usePerformanceRequest();
  const requestRef = useRef(request);
  requestRef.current = request;
  const generationRef = useRef(workspace.generation);
  generationRef.current = workspace.generation;
  const [sources, setSources] = useState<Source[]>([]),
    [sourceCursor, setSourceCursor] = useState<string | null>(null),
    [options, setOptions] = useState<Option[]>([]),
    [provider, setProvider] = useState<"youtube" | "meta">("youtube"),
    [account, setAccount] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  useEffect(() => {
    const controller = new AbortController();
    requestRef
      .current<SourcePage>("/api/workspaces/:workspaceId/performance/sources", {
        signal: controller.signal,
      })
      .then((value) => {
        if (!controller.signal.aborted) {
          setSources(value.items);
          setSourceCursor(value.nextCursor);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setMessage(
            error instanceof Error
              ? error.message
              : "Source settings unavailable",
          );
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    setOptions([]);
    setAccount("");
    setCursor(null);
    if (!canManage) return;
    const controller = new AbortController();
    requestRef
      .current<{ items: Option[]; nextCursor: string | null }>(
        `/api/workspaces/:workspaceId/performance/source-options?provider=${provider}`,
        { signal: controller.signal },
      )
      .then((result) => {
        if (!controller.signal.aborted) {
          setOptions(result.items);
          setCursor(result.nextCursor);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setMessage(
            error instanceof Error
              ? error.message
              : "Account choices unavailable",
          );
      });
    return () => controller.abort();
  }, [provider, canManage]);
  async function loadMoreSources() {
    if (!sourceCursor || busy) return;
    const generation = workspace.generation;
    setBusy(true);
    try {
      const result = await requestRef.current<SourcePage>(
        `/api/workspaces/:workspaceId/performance/sources?cursor=${encodeURIComponent(sourceCursor)}`,
      );
      if (generationRef.current !== generation) return;
      setSources((old) => [...old, ...result.items]);
      setSourceCursor(result.nextCursor);
    } catch (error) {
      if (generationRef.current === generation)
        setMessage(
          error instanceof Error ? error.message : "Sources unavailable",
        );
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }
  async function loadMore() {
    if (!cursor || busy) return;
    const generation = workspace.generation;
    setBusy(true);
    try {
      const result = await requestRef.current<{
        items: Option[];
        nextCursor: string | null;
      }>(
        `/api/workspaces/:workspaceId/performance/source-options?provider=${provider}&cursor=${encodeURIComponent(cursor)}`,
      );
      if (generationRef.current !== generation) return;
      setOptions((old) => [...old, ...result.items]);
      setCursor(result.nextCursor);
    } catch (error) {
      if (generationRef.current === generation)
        setMessage(
          error instanceof Error
            ? error.message
            : "Account choices unavailable",
        );
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }
  async function refreshMeta() {
    if (!canManage || busy || provider !== "meta" || !account) return;
    const generation = workspace.generation;
    setBusy(true);
    setMessage("");
    try {
      await requestRef.current(
        `/api/advertising/:workspaceId/accounts/${account}/metrics-metadata`,
        { method: "POST", body: "{}" },
      );
      if (generationRef.current === generation)
        setMessage(
          "Account metadata verified. Configure Analytics to use this account.",
        );
    } catch (error) {
      if (generationRef.current === generation)
        setMessage(
          error instanceof Error
            ? error.message
            : "Account metadata refresh failed",
        );
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }
  async function mutate(
    source?: Source,
    state: "active" | "disabled" = "active",
  ) {
    if (!canManage || busy || (!source && !account)) return;
    const generation = workspace.generation;
    setBusy(true);
    setMessage("");
    try {
      await requestRef.current(
        source
          ? `/api/workspaces/:workspaceId/performance/sources/${source.source_id}/configuration`
          : "/api/workspaces/:workspaceId/performance/sources",
        {
          method: source ? "PUT" : "POST",
          headers: { "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify(
            source
              ? {
                  state,
                  expectedCurrentRevision: Number(
                    source.configuration_revision,
                  ),
                }
              : { provider, upstreamAccountId: account },
          ),
        },
      );
      const next = await requestRef.current<SourcePage>(
        "/api/workspaces/:workspaceId/performance/sources",
      );
      if (generationRef.current !== generation) return;
      setSources(next.items);
      setSourceCursor(next.nextCursor);
      setMessage(
        state === "disabled"
          ? "Source disabled. Current metrics and coverage retired."
          : "Account configuration verified. Request a refresh below to fetch metrics.",
      );
    } catch (error) {
      if (generationRef.current === generation)
        setMessage(
          error instanceof Error ? error.message : "Source update failed",
        );
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }
  return (
    <section
      className="surface section-space"
      aria-labelledby="metrics-source-title"
    >
      <h2 id="metrics-source-title">Analytics sources</h2>
      <p>
        Configure a connected account before fetching metrics. YouTube requires
        read-only Analytics permission; reconnect in{" "}
        <Link href="/settings/integrations">Connections</Link> to approve
        additional access. Meta also requires current verified account metadata
        and the configured provider policy.
      </p>
      {canManage && (
        <div className="form-row">
          <label>
            Provider
            <select
              value={provider}
              disabled={busy}
              onChange={(event) =>
                setProvider(event.target.value as "youtube" | "meta")
              }
            >
              <option value="youtube">YouTube</option>
              <option value="meta">Meta Ads</option>
            </select>
          </label>
          <label>
            Connected account
            <select
              value={account}
              disabled={busy}
              onChange={(event) => setAccount(event.target.value)}
            >
              <option value="">Choose account</option>
              {options.map((option) => (
                <option
                  key={option.accountId}
                  value={option.accountId}
                  disabled={
                    option.provider === "youtube" &&
                    option.state !== "connected"
                  }
                >
                  {option.label} · {option.state}
                </option>
              ))}
            </select>
          </label>
          {provider === "meta" && (
            <button
              type="button"
              disabled={busy || !account}
              onClick={() => void refreshMeta()}
            >
              Refresh Meta account metadata
            </button>
          )}
          <button
            type="button"
            disabled={busy || !account}
            onClick={() => void mutate()}
          >
            Configure Analytics
          </button>
          {cursor && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadMore()}
            >
              More accounts
            </button>
          )}
        </div>
      )}
      {sources.length === 0 ? (
        <p>
          No Analytics source is configured. Metrics remain unavailable until a
          source is verified and fetched.
        </p>
      ) : (
        <ul>
          {sources.map((source) => (
            <li key={source.source_id}>
              {source.provider} ·{" "}
              {options.find(
                (option) => option.accountId === source.upstream_account_id,
              )?.label ??
                source.upstream_account_id?.slice(0, 8) ??
                source.source_id.slice(0, 8)}{" "}
              · {source.configured ? source.state : "unconfigured"} · revision{" "}
              {source.configuration_revision}
              {canManage && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void mutate(source, "active")}
                  >
                    Verify configuration
                  </button>
                  <button
                    type="button"
                    disabled={busy || source.state === "disabled"}
                    onClick={() => void mutate(source, "disabled")}
                  >
                    Disable source
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {sourceCursor && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void loadMoreSources()}
        >
          More sources
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
