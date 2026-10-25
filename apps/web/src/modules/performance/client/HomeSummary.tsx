"use client";
import { useEffect, useState } from "react";
import {
  type AnalyticsSummary,
  defaultRange,
  usePerformanceRequest,
} from "./api";

export function HomeSummary() {
  const request = usePerformanceRequest();
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const range = defaultRange(7);
    request<AnalyticsSummary>(
      `/api/workspaces/:workspaceId/performance/summary?${new URLSearchParams(range)}`,
      { signal: controller.signal },
    )
      .then(setSummary)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Performance summary is unavailable",
          );
      });
    return () => controller.abort();
  }, [request]);
  return (
    <section
      className="surface section-space"
      aria-labelledby="performance-home-title"
    >
      <div className="split-heading">
        <h2 id="performance-home-title">Performance · last 7 days</h2>
        <span>
          {summary?.completeness ?? (error ? "unavailable" : "loading")}
        </span>
      </div>
      {error ? (
        <p role="status">{error}</p>
      ) : summary ? (
        <>
          <div className="referral-totals">
            {summary.totals.map((item) => (
              <div key={item.metric}>
                <h3>{item.metric}</h3>
                <strong>{item.value ?? "—"}</strong>
                <p>
                  {item.value === null
                    ? (item.reason ?? "Coverage is incomplete")
                    : "Verified total"}
                </p>
              </div>
            ))}
          </div>
          <p className="muted">
            Coverage:{" "}
            {summary.coverage
              .map((item) => `${item.metric} ${item.state}`)
              .join(" · ")}
            . Unsupported metrics remain unavailable.
          </p>
        </>
      ) : (
        <p role="status">Loading performance summary…</p>
      )}
    </section>
  );
}
