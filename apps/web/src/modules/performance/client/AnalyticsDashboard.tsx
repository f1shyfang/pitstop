"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import type { PerformancePlanningDestination } from "../domain/contracts";
import { AnalyticsSync } from "./analytics-sync";
import type { SyncRange } from "./analytics-sync-recovery";
import {
  type AnalyticsSummary,
  defaultRange,
  usePerformanceRequest,
} from "./api";

type Conversion = {
  source_event_id: string;
  conversion_type: "signup" | "purchase";
  occurred_at: string;
  amount_minor: string | null;
  currency: string | null;
  adjustment_minor: string | null;
  net_amount_minor: string | null;
  attribution_state:
    | "attributed"
    | "unattributed"
    | "unknown_history"
    | "disabled";
};
type Learning = {
  id: string;
  status: string;
  canonical_query: {
    platform?: string;
    dimension?: string;
    candidates?: { id: string; impressions: string; engagements: string }[];
    winner?: string | null;
    label?: string;
  };
  numerator: string | null;
  denominator: string | null;
};
type Decision = PerformancePlanningDestination & {
  id: string;
  state: "proposed" | "accepted" | "dismissed" | "handed_off" | "blocked";
  version: number;
  learning_id: string;
  learning_query: Learning["canonical_query"];
  learning_status: string;
  handoff_status?: "queued" | "running" | "acknowledged" | "blocked" | null;
  sanitized_error?: string | null;
  acknowledgment_id?: string | null;
  handoffRecovery?: { review: string; objectiveText: string } | null;
  numerator: string | null;
  denominator: string | null;
};
function handoffMessage(decision: Decision): string | null {
  if (decision.state === "handed_off")
    return decision.planningCampaignId
      ? null
      : "The recommendation was acknowledged, but its Planning draft destination is unavailable. Refresh status to check current readback.";
  if (decision.state !== "accepted" && decision.state !== "blocked")
    return null;
  if (decision.sanitized_error === "source_configuration_changed")
    return "Planning handoff is blocked because the metric source configuration changed. Review current evidence before proceeding.";
  if (decision.learning_status !== "ready")
    return "Planning handoff is blocked because the learning evidence is no longer ready. No new Planning draft has been confirmed.";
  if (decision.state === "blocked" || decision.handoff_status === "blocked")
    return "Planning handoff is blocked. Current evidence or workspace access needs review; no new Planning draft has been confirmed.";
  if (decision.handoff_status === "queued")
    return "Planning handoff is queued.";
  if (decision.handoff_status === "running")
    return "Planning handoff is in progress.";
  return "The accepted recommendation is awaiting verified Planning handoff status. No draft destination has been confirmed.";
}

const platforms = [
  "all",
  "meta",
  "youtube",
  "instagram",
  "tiktok",
  "linkedin",
] as const;

function HandoffRecovery({
  decision,
  confirm,
  disabled,
}: {
  decision: Decision;
  confirm: (review: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const recovery = decision.handoffRecovery;
  if (
    decision.state !== "accepted" ||
    decision.learning_status !== "ready" ||
    (decision.handoff_status !== "queued" &&
      decision.handoff_status !== "running") ||
    decision.acknowledgment_id != null ||
    decision.planningCampaignId ||
    !recovery ||
    typeof recovery.review !== "string" ||
    !/^[a-f0-9]{64}$/u.test(recovery.review) ||
    typeof recovery.objectiveText !== "string" ||
    !recovery.objectiveText.trim()
  )
    return null;
  if (!open)
    return (
      <button
        className="button"
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Review pending draft
      </button>
    );
  return (
    <section aria-label="Review pending Planning draft">
      <p>{recovery.objectiveText}</p>
      <p>
        Confirm the original recommendation for this workspace. A new draft uses
        one Planning campaign slot. An existing matching draft will be reused.
      </p>
      <button
        className="button dark"
        type="button"
        disabled={disabled}
        onClick={() => confirm(recovery.review)}
      >
        Confirm Planning handoff
      </button>
      <button
        className="button"
        type="button"
        disabled={disabled}
        onClick={() => setOpen(false)}
      >
        Cancel review
      </button>
    </section>
  );
}

const workspaceScope = (workspace: ReturnType<typeof useWorkspace>) =>
  [
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.status,
    workspace.generation,
  ].join("\u0000");

type ReportFilters = { days: number; platform: (typeof platforms)[number] };

function readReportFilters(key: string): ReportFilters {
  if (!key) return { days: 28, platform: "all" };
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      [7, 28, 90, 366].includes(saved?.days) &&
      platforms.includes(saved?.platform)
    )
      return { days: saved.days, platform: saved.platform };
  } catch {
    // A blocked or malformed preference must not prevent fresh report reads.
  }
  return { days: 28, platform: "all" };
}

export function AnalyticsDashboard() {
  const workspace = useWorkspace();
  const actor = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const preferenceKey =
    actor && workspaceId ? `analytics.filters.v1:${actor}:${workspaceId}` : "";
  return (
    <Report key={workspaceScope(workspace)} preferenceKey={preferenceKey} />
  );
}

function Report({ preferenceKey }: { preferenceKey: string }) {
  const request = usePerformanceRequest("resource-denied");
  const command = usePerformanceRequest();
  const workspace = useWorkspace();
  const requestRef = useRef(request);
  requestRef.current = request;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const mounted = useRef(false);
  const decisionReadSequence = useRef(0);
  const analyticsReadSequence = useRef(0);
  const handoffFlight = useRef<{ scope: string; ticket: number } | null>(null);
  const scopeKey = workspaceScope(workspace);
  const confirming = useRef<string | null>(null);
  const [uncertain, setUncertain] = useState<string | null>(null);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const [{ days, platform: rollingPlatform }, setFilters] =
    useState<ReportFilters>(() => readReportFilters(preferenceKey));
  function selectFilters(next: ReportFilters) {
    setFilters(next);
    if (!preferenceKey) return;
    try {
      sessionStorage.setItem(preferenceKey, JSON.stringify(next));
    } catch {
      // Keep the selected filters in memory when storage is unavailable.
    }
  }
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [conversions, setConversions] = useState<Conversion[] | null>(null);
  const [learnings, setLearnings] = useState<Learning[] | null>(null);
  const [decisions, setDecisions] = useState<Decision[] | null>(null);
  const [decisionScope, setDecisionScope] = useState("");
  const [handoffRead, setHandoffRead] = useState({
    scope: "",
    loading: false,
    error: false,
  });
  const handoffLoading = handoffRead.scope === scopeKey && handoffRead.loading;
  const handoffError = handoffRead.scope === scopeKey && handoffRead.error;
  const visibleDecisions =
    decisionScope === scopeKey && workspace.status === "ready"
      ? decisions
      : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState("");
  const [actionBusy, setBusy] = useState(false);
  const [syncPending, setSyncPending] = useState(false);
  const busy = actionBusy || syncPending;
  const [fixedRange, setFixedRange] = useState<SyncRange | null>(null);
  const [syncPlatform, setSyncPlatform] =
    useState<ReportFilters["platform"]>("all");
  const platform = fixedRange ? syncPlatform : rollingPlatform;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      decisionReadSequence.current++;
    };
  }, []);

  const current = () => {
    const snapshot = workspaceRef.current.current?.() ?? workspaceRef.current;
    return (
      mounted.current &&
      scopeRef.current === scopeKey &&
      snapshot.status === "ready" &&
      workspaceScope(snapshot) === scopeKey
    );
  };

  const invalidateDecisionReads = () => {
    decisionReadSequence.current++;
    handoffFlight.current = null;
    setHandoffRead({ scope: scopeKey, loading: false, error: false });
  };
  const refreshHandoffStatus = async (afterWrite = false) => {
    const requestedScope = scopeKey;
    if (
      !current() ||
      (!afterWrite &&
        (confirming.current === requestedScope ||
          handoffFlight.current?.scope === requestedScope))
    )
      return;
    const ticket = ++decisionReadSequence.current;
    handoffFlight.current = { scope: requestedScope, ticket };
    setHandoffRead({ scope: requestedScope, loading: true, error: false });
    try {
      const next = await requestRef.current<Decision[]>(
        "/api/workspaces/:workspaceId/performance/decisions",
      );
      if (!current() || ticket !== decisionReadSequence.current) return;
      if (!Array.isArray(next)) throw new Error("Invalid decision list");
      setDecisions(next);
      setDecisionScope(requestedScope);
      setUncertain(null);
    } catch {
      if (current() && ticket === decisionReadSequence.current)
        setHandoffRead({ scope: requestedScope, loading: false, error: true });
    } finally {
      if (handoffFlight.current?.ticket === ticket)
        handoffFlight.current = null;
      if (current() && ticket === decisionReadSequence.current)
        setHandoffRead((previous) => ({ ...previous, loading: false }));
    }
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const analyticsTicket = ++analyticsReadSequence.current;
      const stillCurrent = () => {
        const snapshot =
          workspaceRef.current.current?.() ?? workspaceRef.current;
        return (
          mounted.current &&
          !signal?.aborted &&
          analyticsTicket === analyticsReadSequence.current &&
          scopeRef.current === scopeKey &&
          workspaceScope(snapshot) === scopeKey
        );
      };
      const decisionTicket = ++decisionReadSequence.current;
      handoffFlight.current = null;
      setHandoffRead({ scope: scopeKey, loading: false, error: false });
      setLoading(true);
      setSummary(null);
      setConversions(null);
      setLearnings(null);
      setDecisions(null);
      setError(null);
      const range = fixedRange ?? defaultRange(days);
      const search = new URLSearchParams(range);
      if (platform !== "all") search.set("platform", platform);
      const conversionSearch = new URLSearchParams(range);
      try {
        const [nextSummary, nextConversions, nextLearnings, nextDecisions] =
          await Promise.all([
            requestRef.current<AnalyticsSummary>(
              `/api/workspaces/:workspaceId/performance/analytics?${search}`,
              { signal },
            ),
            requestRef.current<Conversion[]>(
              `/api/workspaces/:workspaceId/performance/conversions?${conversionSearch}`,
              { signal },
            ),
            requestRef.current<Learning[]>(
              "/api/workspaces/:workspaceId/performance/learnings",
              { signal },
            ),
            requestRef.current<Decision[]>(
              "/api/workspaces/:workspaceId/performance/decisions",
              { signal },
            ),
          ]);
        if (!stillCurrent()) return;
        if (
          Date.parse(nextSummary.range.from) !== Date.parse(range.from) ||
          Date.parse(nextSummary.range.to) !== Date.parse(range.to)
        )
          throw Error("Measurement range changed");
        setSummary(nextSummary);
        setConversions(nextConversions);
        setLearnings(nextLearnings);
        if (decisionTicket === decisionReadSequence.current) {
          setDecisions(nextDecisions);
          setDecisionScope(scopeKey);
          setUncertain(null);
        }
      } catch {
        if (!stillCurrent()) return;
        setError("Analytics could not be loaded. Try refreshing.");
      } finally {
        if (stillCurrent()) setLoading(false);
      }
    },
    [days, platform, scopeKey, fixedRange],
  );

  useEffect(() => {
    const controller = new AbortController();
    setSummary(null);
    setConversions(null);
    setLearnings(null);
    setDecisions(null);
    setError(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (confirming.current !== scopeKey) confirming.current = null;
    setBusy(false);
    setSyncPending(false);
    setFixedRange(null);
    setActionMessage("");
    setUncertain((previous) => (previous === scopeKey ? previous : null));
  }, [scopeKey]);

  function formatMinorUnits(amount: string, currency: string): string {
    const formatter = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    });
    const places = formatter.resolvedOptions().maximumFractionDigits ?? 0;
    const minor = BigInt(amount);
    const scale = BigInt(10) ** BigInt(places);
    const negative = minor < BigInt(0);
    const absolute = negative ? -minor : minor;
    const whole = absolute / scale;
    const fraction =
      places === 0 ? "" : (absolute % scale).toString().padStart(places, "0");
    const grouped = new Intl.NumberFormat(undefined, {
      useGrouping: true,
      maximumFractionDigits: 0,
    }).format(whole);
    let integerWritten = false;
    return formatter
      .formatToParts(negative ? BigInt(-1) : BigInt(1))
      .map((part) => {
        if (part.type === "integer") {
          if (integerWritten) return "";
          integerWritten = true;
          return grouped;
        }
        if (part.type === "group") return "";
        if (part.type === "fraction") return fraction;
        return part.value;
      })
      .join("");
  }

  async function recomputeLearning() {
    if (!current() || platform === "all") return;
    setBusy(true);
    setActionMessage("");
    try {
      const range = fixedRange ?? defaultRange(days);
      await command("/api/workspaces/:workspaceId/performance/learnings", {
        method: "POST",
        body: JSON.stringify({ ...range, platform, dimension: "campaignId" }),
      });
      if (current()) {
        setActionMessage("Learning evidence refreshed.");
        await load();
      }
    } catch (reason) {
      if (current())
        setActionMessage(
          reason instanceof Error ? reason.message : "Learning refresh failed",
        );
    } finally {
      if (current()) setBusy(false);
    }
  }

  async function propose(learningId: string) {
    if (
      !current() ||
      busy ||
      confirming.current === scopeKey ||
      uncertain === scopeKey
    )
      return;
    confirming.current = scopeKey;
    invalidateDecisionReads();
    setBusy(true);
    setActionMessage("");
    try {
      await command("/api/workspaces/:workspaceId/performance/decisions", {
        method: "POST",
        body: JSON.stringify({ learningId }),
      });
      if (current()) {
        setActionMessage("Decision proposal created.");
        await load();
      }
    } catch (reason) {
      if (current()) {
        invalidateDecisionReads();
        setUncertain(scopeKey);
        setActionMessage(
          reason instanceof Error ? reason.message : "Proposal failed",
        );
      }
    } finally {
      if (confirming.current === scopeKey) confirming.current = null;
      if (current()) setBusy(false);
    }
  }

  async function resume(decision: Decision, review: string) {
    if (
      !current() ||
      busy ||
      handoffLoading ||
      handoffError ||
      uncertain === scopeKey ||
      confirming.current === scopeKey ||
      workspace.selectedWorkspace?.role !== "owner" ||
      decision.handoffRecovery?.review !== review ||
      !visibleDecisions?.includes(decision)
    )
      return;
    confirming.current = scopeKey;
    invalidateDecisionReads();
    setBusy(true);
    setActionMessage("");
    try {
      const result = await command<Decision>(
        `/api/workspaces/:workspaceId/performance/decisions/${decision.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            state: "resume",
            expectedVersion: decision.version,
            review,
          }),
        },
      );
      if (!current()) return;
      if (
        result.id !== decision.id ||
        result.state !== "handed_off" ||
        !result.planningCampaignId
      )
        throw Error("Unexpected Planning receipt");
      await refreshHandoffStatus(true);
    } catch {
      if (current()) {
        invalidateDecisionReads();
        setUncertain(scopeKey);
      }
    } finally {
      if (confirming.current === scopeKey) confirming.current = null;
      if (current()) setBusy(false);
    }
  }

  async function decide(decision: Decision, state: "accepted" | "dismissed") {
    if (
      !current() ||
      busy ||
      confirming.current === scopeKey ||
      uncertain === scopeKey ||
      handoffLoading ||
      handoffError ||
      !visibleDecisions?.includes(decision)
    )
      return;
    confirming.current = scopeKey;
    invalidateDecisionReads();
    setBusy(true);
    setActionMessage("");
    try {
      await command(
        `/api/workspaces/:workspaceId/performance/decisions/${decision.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ state, expectedVersion: decision.version }),
        },
      );
      if (current()) {
        setActionMessage(
          state === "accepted"
            ? "Recommendation acknowledged."
            : "Proposal dismissed.",
        );
        await refreshHandoffStatus(true);
      }
    } catch (reason) {
      if (current()) {
        invalidateDecisionReads();
        setUncertain(scopeKey);
        setActionMessage(
          reason instanceof Error ? reason.message : "Decision update failed",
        );
      }
    } finally {
      if (confirming.current === scopeKey) confirming.current = null;
      if (current()) setBusy(false);
    }
  }

  return (
    <div className="section-space">
      <section
        className="surface"
        aria-labelledby="performance-analytics-title"
      >
        <div className="split-heading">
          <div>
            <h2 id="performance-analytics-title">Observed performance</h2>
            <p className="muted">
              Provider evidence only. Incomplete coverage stays unknown.
            </p>
          </div>
          <div className="inline">
            <label>
              Range{" "}
              <select
                value={fixedRange ? "sync" : days}
                disabled={busy}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (
                    !busy &&
                    confirming.current !== scopeKey &&
                    [7, 28, 90, 366].includes(next)
                  ) {
                    setFixedRange(null);
                    selectFilters({ days: next, platform: rollingPlatform });
                  }
                }}
              >
                {fixedRange && (
                  <option value="sync">Selected sync range</option>
                )}
                <option value={7}>7 days</option>
                <option value={28}>28 days</option>
                <option value={90}>90 days</option>
                <option value={366}>366 days</option>
              </select>
            </label>
            <label>
              Platform{" "}
              <select
                value={platform}
                disabled={busy}
                onChange={(event) => {
                  if (busy || confirming.current === scopeKey) return;
                  const next = event.target.value as ReportFilters["platform"];
                  if (fixedRange) setSyncPlatform(next);
                  else selectFilters({ days, platform: next });
                }}
              >
                {platforms.map((item) => (
                  <option key={item} value={item}>
                    {item === "all" ? "All platforms" : item}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button"
              type="button"
              disabled={loading || busy}
              onClick={() => {
                if (!busy && confirming.current !== scopeKey) void load();
              }}
            >
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        {error ? (
          <p role="status">{error}</p>
        ) : !summary ? (
          <p role="status">
            {loading ? "Loading verified observations…" : "No analytics data."}
          </p>
        ) : (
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
              Range {new Date(summary.range.from).toLocaleDateString()}–
              {new Date(summary.range.to).toLocaleDateString()} ·{" "}
              {summary.completeness} · {summary.freshness}
            </p>
            <p className="muted">
              Coverage:{" "}
              {summary.coverage
                .map((item) => `${item.metric}: ${item.state}`)
                .join(" · ") || "No source coverage"}
            </p>
            <div className="inline">
              {(summary.capabilities ?? []).map((item) => (
                <span key={item.provider}>
                  {item.provider}:{" "}
                  {item.configured ? "connected" : "unavailable"}
                  {item.reason ? ` (${item.reason})` : ""}
                </span>
              ))}
            </div>
          </>
        )}
        <AnalyticsSync
          key={scopeKey}
          sources={summary?.sources ?? null}
          range={summary?.range ?? fixedRange ?? defaultRange(days)}
          disabled={busy}
          onPending={setSyncPending}
          onMeasurements={(range) => {
            if (!busy && current()) {
              setSyncPlatform("all");
              setFixedRange({ ...range });
            }
          }}
        />
      </section>
      <section
        className="surface section-space"
        aria-labelledby="performance-conversions-title"
      >
        <div className="split-heading">
          <h2 id="performance-conversions-title">Conversions and revenue</h2>
          <span>{conversions?.length ?? 0} records</span>
        </div>
        {conversions === null ? (
          <p className="muted">
            {loading ? "Loading conversions…" : "Conversion data unavailable."}
          </p>
        ) : conversions.length === 0 ? (
          <p className="muted">No conversions were observed in this range.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Occurred</th>
                  <th>Attribution</th>
                  <th>Gross</th>
                  <th>Adjustments</th>
                  <th>Net</th>
                </tr>
              </thead>
              <tbody>
                {conversions.map((item) => (
                  <tr key={item.source_event_id}>
                    <td>{item.conversion_type}</td>
                    <td>{new Date(item.occurred_at).toLocaleString()}</td>
                    <td>{item.attribution_state.replaceAll("_", " ")}</td>
                    <td>
                      {item.amount_minor === null || !item.currency
                        ? "Unknown"
                        : formatMinorUnits(item.amount_minor, item.currency)}
                    </td>
                    <td>
                      {item.adjustment_minor === "0"
                        ? "—"
                        : item.adjustment_minor === null || !item.currency
                          ? "Unknown"
                          : formatMinorUnits(
                              item.adjustment_minor,
                              item.currency,
                            )}
                    </td>
                    <td>
                      {item.net_amount_minor === null || !item.currency
                        ? "Unknown"
                        : formatMinorUnits(
                            item.net_amount_minor,
                            item.currency,
                          )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section
        className="surface section-space"
        aria-labelledby="performance-learning-title"
      >
        <div className="split-heading">
          <h2 id="performance-learning-title">Heuristic learning</h2>
          <button
            className="button"
            type="button"
            disabled={busy || platform === "all"}
            onClick={() => void recomputeLearning()}
          >
            Refresh evidence
          </button>
        </div>
        {platform === "all" && (
          <p className="muted">
            Choose a platform to calculate comparable learning evidence.
          </p>
        )}
        {learnings?.length ? (
          learnings.map((item) => (
            <div className="section-space" key={item.id}>
              <div className="split-heading">
                <p>
                  {item.canonical_query.platform} ·{" "}
                  {item.canonical_query.dimension} · {item.status}
                </p>
                {item.status === "ready" && (
                  <button
                    className="button"
                    type="button"
                    disabled={busy || uncertain === scopeKey}
                    onClick={() => void propose(item.id)}
                  >
                    Propose to Planning
                  </button>
                )}
              </div>
              <p className="muted">
                Heuristic evidence: {item.denominator ?? "unknown"} impressions
                and {item.numerator ?? "unknown"} engagements. Winner{" "}
                {item.status === "ready"
                  ? (item.canonical_query.winner ?? "none")
                  : "none"}
                . {item.canonical_query.label ?? ""}
              </p>
            </div>
          ))
        ) : learnings !== null ? (
          <p className="muted">No ready learning evidence.</p>
        ) : (
          <p className="muted">Loading learning evidence…</p>
        )}
      </section>
      <section
        className="surface section-space"
        aria-labelledby="performance-decisions-title"
      >
        <div className="split-heading">
          <h2 id="performance-decisions-title">Planning proposals</h2>
          <button
            className="button"
            type="button"
            disabled={busy || handoffLoading || workspace.status !== "ready"}
            onClick={() => void refreshHandoffStatus()}
          >
            {handoffLoading
              ? "Refreshing handoff status…"
              : "Refresh handoff status"}
          </button>
        </div>
        {handoffError && (
          <p role="alert">
            Planning handoff status could not be refreshed. Try again.
          </p>
        )}
        {handoffLoading && (
          <p role="status">Checking current Planning handoff status…</p>
        )}
        {uncertain === scopeKey && (
          <p role="alert">
            The decision update could not be confirmed. Refresh handoff status
            before trying another Planning action.
          </p>
        )}
        {visibleDecisions?.length ? (
          visibleDecisions.map((decision) => (
            <div className="split-heading" key={decision.id}>
              <div>
                <p>
                  {decision.state.replaceAll("_", " ")} ·{" "}
                  {decision.learning_status} learning
                </p>
                <p className="muted">
                  {decision.learning_query.platform} ·{" "}
                  {decision.learning_query.dimension} ·{" "}
                  {decision.learning_query.label} · evidence{" "}
                  {decision.numerator ?? "unknown"}/
                  {decision.denominator ?? "unknown"}
                </p>
                {handoffMessage(decision) && (
                  <p role="status">{handoffMessage(decision)}</p>
                )}
                {workspace.selectedWorkspace?.role === "owner" &&
                  decision.state === "accepted" &&
                  (decision.handoff_status === "queued" ||
                    decision.handoff_status === "running") &&
                  decision.handoffRecovery === null && (
                    <p role="status">
                      This pending handoff cannot be reviewed by the current
                      owner. Refresh status to check for a confirmed draft.
                    </p>
                  )}
              </div>
              {decision.state === "handed_off" &&
                decision.planningCampaignId && (
                  <a
                    className="button"
                    href={`/strategy/campaign/${encodeURIComponent(decision.planningCampaignId)}`}
                  >
                    Open draft
                  </a>
                )}
              {workspace.selectedWorkspace?.role === "owner" &&
                !handoffLoading &&
                !handoffError &&
                uncertain !== scopeKey &&
                !loading && (
                  <HandoffRecovery
                    key={JSON.stringify([
                      scopeKey,
                      decision.id,
                      decision.version,
                      decision.handoffRecovery,
                    ])}
                    decision={decision}
                    disabled={busy}
                    confirm={(review) => void resume(decision, review)}
                  />
                )}
              {decision.state === "proposed" && (
                <span className="inline">
                  {decision.learning_status === "ready" && (
                    <button
                      className="button dark"
                      type="button"
                      disabled={
                        busy ||
                        uncertain === scopeKey ||
                        handoffLoading ||
                        handoffError
                      }
                      onClick={() => void decide(decision, "accepted")}
                    >
                      Accept
                    </button>
                  )}
                  <button
                    className="button"
                    type="button"
                    disabled={
                      busy ||
                      uncertain === scopeKey ||
                      handoffLoading ||
                      handoffError
                    }
                    onClick={() => void decide(decision, "dismissed")}
                  >
                    Dismiss
                  </button>
                </span>
              )}
            </div>
          ))
        ) : visibleDecisions !== null ? (
          <p className="muted">No proposals.</p>
        ) : (
          <p className="muted">Loading proposals…</p>
        )}
        {actionMessage && <p role="status">{actionMessage}</p>}
      </section>
    </div>
  );
}
