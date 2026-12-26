"use client";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type AnalyticsSummary,
  defaultRange,
  usePerformanceRequest,
} from "./api";
import { PerformanceTotals, platforms } from "./PerformanceTotals";

function scopeOf(workspace: ReturnType<typeof useWorkspace>) {
  return JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
  ]);
}

function failure(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 402)
      return "Your current plan does not include Analytics.";
    if ([401, 403, 404].includes(error.status))
      return "You do not have access to this workspace’s performance data.";
    if (error.status === 503)
      return "Performance data is temporarily unavailable.";
  }
  return "Could not load performance data. Try again.";
}

export function HomeSummary() {
  const workspace = useWorkspace();
  if (
    workspace.status !== "ready" ||
    !workspace.selectedWorkspace ||
    !workspace.actor
  )
    return null;
  const scope = scopeOf(workspace);
  return <WorkspaceSummary key={scope} scope={scope} />;
}

function WorkspaceSummary({ scope }: { scope: string }) {
  const workspace = useWorkspace();
  const request = usePerformanceRequest("resource-denied");
  const latest = useRef({ request, workspace });
  latest.current = { request, workspace };
  const [days, setDays] = useState(7);
  const [platform, setPlatform] = useState("all");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    summary?: AnalyticsSummary;
    error?: string;
  }>();
  const key = JSON.stringify([days, platform, refresh]);
  const summary = result?.key === key ? result.summary : undefined;
  const error = result?.key === key ? result.error : undefined;
  const loading = !summary && !error;
  useEffect(() => {
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      scopeOf(latest.current.workspace.current()) === scope;
    const range = defaultRange(days);
    const search = new URLSearchParams(range);
    if (platform !== "all") search.set("platform", platform);
    async function load() {
      try {
        const next = await latest.current.request<AnalyticsSummary>(
          `/api/workspaces/:workspaceId/performance/summary?${search}`,
          { signal: controller.signal },
        );
        if (!current()) return;
        if (
          Date.parse(next.range.from) !== Date.parse(range.from) ||
          Date.parse(next.range.to) !== Date.parse(range.to)
        )
          throw new Error("Measurement range changed");
        setResult({ key, summary: next });
      } catch (reason) {
        if (current()) setResult({ key, error: failure(reason) });
      }
    }
    void load();
    return () => controller.abort();
  }, [days, platform, key, scope]);
  return (
    <section
      className="surface section-space"
      aria-labelledby="performance-home-title"
      aria-busy={loading}
    >
      <div className="split-heading">
        <h2 id="performance-home-title">Performance</h2>
        <div className="inline">
          <label>
            Range{" "}
            <select
              value={days}
              onChange={(event) => {
                setResult(undefined);
                setDays(Number(event.target.value));
              }}
            >
              {[7, 28, 90, 366].map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </label>
          <label>
            Platform{" "}
            <select
              value={platform}
              onChange={(event) => {
                setResult(undefined);
                setPlatform(event.target.value);
              }}
            >
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {p === "all" ? "All platforms" : p}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button"
            type="button"
            disabled={loading}
            onClick={() => setRefresh((n) => n + 1)}
          >
            {error ? "Retry" : "Refresh"}
          </button>
        </div>
      </div>
      {error ? (
        <p role="status">{error}</p>
      ) : summary ? (
        <>
          <p className="muted">
            {summary.completeness} · {summary.freshness} · {days} days including
            today (UTC)
          </p>
          <PerformanceTotals summary={summary} />
          <p className="muted">
            {summary.coverage
              .map((item) => `${item.metric} ${item.state}`)
              .join(" · ") || "No source coverage"}
          </p>
        </>
      ) : (
        <p role="status">Loading performance summary…</p>
      )}
    </section>
  );
}
