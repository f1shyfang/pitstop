"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { useManualExpiry } from "./manual-expiry";

export type ManualCitation = {
  id: string;
  kind: string;
  origin: string;
  sourceClass: string | null;
  excerpt: string;
  current_revision: number;
  version: number;
  expired?: boolean;
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
};
type Page = { items: ManualCitation[]; nextCursor: string | null };
const path = "/api/intelligence/workspaces/:workspaceId/evidence";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function verified(row: ManualCitation, kind: string) {
  return (
    row &&
    uuid.test(row.id) &&
    row.kind === kind &&
    row.origin === "manual" &&
    Number.isSafeInteger(row.version) &&
    row.version > 0 &&
    Number.isSafeInteger(row.current_revision) &&
    row.current_revision > 0 &&
    typeof row.excerpt === "string" &&
    (row.sourceClass === null || typeof row.sourceClass === "string")
  );
}
export function manualTrendCitationReady(
  row: Pick<
    ManualCitation,
    "kind" | "origin" | "windowStart" | "windowEnd" | "limitations"
  >,
): boolean {
  if (row.kind !== "trend_source" || row.origin !== "manual") return true;
  return (
    typeof row.windowStart === "string" &&
    Number.isFinite(Date.parse(row.windowStart)) &&
    typeof row.windowEnd === "string" &&
    Number.isFinite(Date.parse(row.windowEnd)) &&
    Date.parse(row.windowStart) <= Date.parse(row.windowEnd) &&
    typeof row.limitations === "string" &&
    !!row.limitations.trim()
  );
}
function citable(row: ManualCitation) {
  return row.kind === "trend_source"
    ? row.sourceClass === "manual_observation" && manualTrendCitationReady(row)
    : ["manual_observation", "manual_review"].includes(row.sourceClass ?? "");
}
function page(value: Page, kind: string): Page {
  if (
    !value ||
    !Array.isArray(value.items) ||
    value.items.length > 25 ||
    value.items.some((row) => !verified(row, kind)) ||
    new Set(value.items.map((row) => row.id)).size !== value.items.length ||
    (value.nextCursor !== null &&
      (typeof value.nextCursor !== "string" ||
        !value.nextCursor ||
        value.nextCursor.length > 1024))
  )
    throw Error(
      "Manual citation history could not be verified. Reload history.",
    );
  return value;
}

type Props = {
  trends: boolean;
  disabled: boolean;
  invalidation: number;
  current: () => boolean;
  onReading: (token: object, reading: boolean, id: string) => void;
  onUnavailable: (id: string, reason: "expired" | "removed" | "access") => void;
  onVerified?: (row: ManualCitation) => void;
  onSelect: (row: ManualCitation) => void;
  canSelect?: (id: string) => boolean;
  onKeyUnavailable?: () => void;
  onHeads?: (rows: readonly ManualCitation[]) => void;
  minimumRevision?: (id: string) => number;
  isUnavailable?: (id: string) => boolean;
};

// Pages are discovery only. Every selection requires a separate current-head read.
export function ManualCitationHistory(props: Props) {
  const { request } = useWorkspaceApi();
  // A concurrently removed source can be missing for a current member.
  // Keep the editor only across a successful same-membership recheck.
  const { request: readSource } = useWorkspaceApi("resource-missing");
  const expiry = useManualExpiry();
  const live = useRef(props);
  live.current = props;
  const requestRef = useRef(request);
  requestRef.current = request;
  const mounted = useRef(false);
  const epoch = useRef(0);
  const flight = useRef<object | null>(null);
  const unavailableIds = useRef(new Set<string>());
  const isUnavailable = (id: string) =>
    unavailableIds.current.has(id) ||
    !!expiry?.has(id) ||
    !!live.current.isUnavailable?.(id);
  const reviewCurrent = (row: ManualCitation) =>
    !isUnavailable(row.id) &&
    row.current_revision >= (live.current.minimumRevision?.(row.id) ?? 0);
  const reading = useRef<{ token: object; id: string } | null>(null);
  const [kind, setKind] = useState<"manual_customer" | "trend_source">(
    "manual_customer",
  );
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ManualCitation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<{
    row: ManualCitation;
    changed: boolean;
  } | null>(null);
  const valid = (attempt: number) =>
    mounted.current &&
    live.current.current() &&
    epoch.current === attempt &&
    previousInvalidation.current === live.current.invalidation;
  const clear = () => {
    epoch.current++;
    flight.current = null;
    const pending = reading.current;
    reading.current = null;
    if (pending) live.current.onReading(pending.token, false, pending.id);
    setBusy(false);
    setRows([]);
    setCursor(null);
    setReview(null);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
      const pending = reading.current;
      if (pending) live.current.onReading(pending.token, false, pending.id);
    };
  }, []);
  const previousInvalidation = useRef(props.invalidation);
  useEffect(() => {
    if (previousInvalidation.current === props.invalidation) return;
    previousInvalidation.current = props.invalidation;
    clear();
    setError("Evidence changed. Reload history to review current citations.");
  });
  async function load(nextKind = kind, continuation: string | null = null) {
    if (!live.current.current() || live.current.disabled || flight.current)
      return;
    if (!continuation) clear();
    const attempt = epoch.current;
    const token = {};
    flight.current = token;
    setOpen(true);
    setKind(nextKind);
    setBusy(true);
    setError("");
    setReview(null);
    try {
      const result = page(
        await requestRef.current<Page>(
          `${path}?view=${nextKind === "trend_source" ? "manual-trends" : "manual"}&limit=25${continuation ? `&cursor=${encodeURIComponent(continuation)}` : ""}`,
        ),
        nextKind,
      );
      if (!valid(attempt)) return;
      if (continuation && result.nextCursor === continuation)
        throw Error("Manual citation history did not advance. Reload history.");
      const due = result.items.filter(
        (row) => row.expired || expiry?.has(row.id),
      );
      const newlyDue = due.filter((row) => !isUnavailable(row.id));
      for (const row of due) unavailableIds.current.add(row.id);
      const available = result.items.filter((row) => !isUnavailable(row.id));
      // Preserve verified corrections before a sibling expiry clears the page.
      live.current.onHeads?.(available);
      if (newlyDue.length) {
        clear();
        for (const row of newlyDue)
          live.current.onUnavailable(row.id, "expired");
        setError(
          "Some citations expired. Reload history to review available records.",
        );
        return;
      }
      setRows((old) =>
        continuation
          ? [
              ...old.filter(
                (row) => !available.some((item) => item.id === row.id),
              ),
              ...available,
            ]
          : available,
      );
      setCursor(result.nextCursor);
    } catch (cause) {
      if (valid(attempt)) {
        if (
          cause instanceof ApiError &&
          cause.status === 503 &&
          cause.code === "PROVIDER_UNAVAILABLE" &&
          cause.fields?.history === "key_unavailable"
        ) {
          clear();
          live.current.onKeyUnavailable?.();
          setError(
            "Signed manual citation history is unavailable. Refresh insights to recheck it.",
          );
          return;
        }
        if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
          setRows([]);
          setCursor(null);
        }
        setError(
          cause instanceof ApiError && [401, 403].includes(cause.status)
            ? "Manual citation history is unavailable for your current access. Reload history after checking access."
            : "Manual citation history could not be read. Reload history to retry.",
        );
      }
    } finally {
      if (valid(attempt) && flight.current === token) {
        flight.current = null;
        setBusy(false);
      }
    }
  }
  async function inspect(selected: ManualCitation) {
    if (
      !live.current.current() ||
      live.current.disabled ||
      flight.current ||
      isUnavailable(selected.id) ||
      !citable(selected)
    )
      return;
    const attempt = ++epoch.current;
    const token = {};
    flight.current = token;
    reading.current = { token, id: selected.id };
    live.current.onReading(token, true, selected.id);
    setBusy(true);
    setError("");
    setReview(null);
    try {
      const row = await readSource<ManualCitation>(
        `${path}/${encodeURIComponent(selected.id)}`,
      );
      if (!valid(attempt)) return;
      if (!verified(row, kind) || row.id !== selected.id)
        throw Error(
          "Current source could not be verified. Reload history and review it again.",
        );
      if (row.expired || expiry?.has(row.id)) {
        unavailableIds.current.add(row.id);
        clear();
        live.current.onUnavailable(row.id, "expired");
        setError(
          "This citation expired. Its content is unavailable. Reload history.",
        );
        return;
      }
      // A verified newer source can invalidate an older selection even
      // when its new classification makes it ineligible for selection.
      if (
        row.current_revision >= selected.current_revision &&
        row.version >= selected.version
      )
        live.current.onHeads?.([row]);
      if (
        !citable(row) ||
        row.current_revision <
          Math.max(
            selected.current_revision,
            live.current.minimumRevision?.(row.id) ?? 0,
          ) ||
        row.version < selected.version ||
        (row.current_revision === selected.current_revision &&
          (row.excerpt !== selected.excerpt ||
            row.sourceClass !== selected.sourceClass ||
            (row.windowStart ?? null) !== (selected.windowStart ?? null) ||
            (row.windowEnd ?? null) !== (selected.windowEnd ?? null) ||
            (row.limitations ?? null) !== (selected.limitations ?? null)))
      )
        throw Error(
          "Current source could not be verified. Reload history and review it again.",
        );
      if (!reviewCurrent(row)) return;
      live.current.onVerified?.(row);
      setReview({
        row,
        changed:
          row.current_revision !== selected.current_revision ||
          row.version !== selected.version,
      });
    } catch (cause) {
      if (!valid(attempt)) return;
      setRows((old) => old.filter((row) => row.id !== selected.id));
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        setRows([]);
        setCursor(null);
        live.current.onUnavailable(selected.id, "access");
        setError(
          "This source could not be read with your current access. Reload history after checking access.",
        );
      } else if (
        cause instanceof ApiError &&
        [404, 410].includes(cause.status)
      ) {
        unavailableIds.current.add(selected.id);
        live.current.onUnavailable(selected.id, "removed");
        setError(
          "This source is unavailable. Reload history to review other citations.",
        );
      } else
        setError(
          "This source could not be verified. Reload history and review it again.",
        );
    } finally {
      if (reading.current?.token === token) {
        reading.current = null;
        live.current.onReading(token, false, selected.id);
      }
      if (valid(attempt) && flight.current === token) {
        flight.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section aria-label="Manual citation history" className="section-space">
      <Button
        type="button"
        disabled={props.disabled || busy}
        onClick={() => void load("manual_customer")}
      >
        Browse manual customer history
      </Button>
      {props.trends && (
        <Button
          type="button"
          disabled={props.disabled || busy}
          onClick={() => void load("trend_source")}
        >
          Browse manual trend history
        </Button>
      )}
      {open && (
        <>
          <p>
            Unverified manual {kind === "trend_source" ? "trend" : "customer"}{" "}
            evidence. Review a source before selecting its current revision.
          </p>
          <Button
            type="button"
            disabled={props.disabled || busy}
            onClick={() => void load()}
          >
            Reload citation history
          </Button>
          {busy && <p role="status">Reading manual citations…</p>}
          {error && <p role="alert">{error}</p>}
          {!busy && !error && rows.length === 0 && (
            <p>No manual citations on this page.</p>
          )}
          {rows
            .filter((row) => !isUnavailable(row.id))
            .map((row) => (
              <article key={row.id}>
                <p>
                  {row.excerpt} · Revision {row.current_revision} · Unverified
                  manual evidence
                </p>
                <Button
                  type="button"
                  disabled={props.disabled || busy || !citable(row)}
                  onClick={() => void inspect(row)}
                >
                  Review source
                </Button>
                {row.kind === "trend_source" && (
                  <p>
                    Observation window {row.windowStart ?? "unknown"} –{" "}
                    {row.windowEnd ?? "unknown"}. Limitations{" "}
                    {row.limitations ?? "not recorded"}.
                  </p>
                )}
                {!citable(row) && (
                  <p>
                    {row.kind === "trend_source" &&
                    !manualTrendCitationReady(row)
                      ? "Correct the observation window and limitations in Evidence before citing this manual trend."
                      : "This manual source has no supported citation classification."}
                  </p>
                )}
              </article>
            ))}
          {cursor && (
            <Button
              type="button"
              disabled={props.disabled || busy}
              onClick={() => void load(kind, cursor)}
            >
              Load older manual citations
            </Button>
          )}
          {review && reviewCurrent(review.row) && (
            <section aria-label="Reviewed manual citation">
              {review.changed && (
                <p>
                  Source changed. Review its current content before choosing
                  this revision.
                </p>
              )}
              <p>{review.row.excerpt}</p>
              {review.row.kind === "trend_source" && (
                <p>
                  Observation window {review.row.windowStart} –{" "}
                  {review.row.windowEnd}. Limitations {review.row.limitations}.
                </p>
              )}
              <p>
                Revision {review.row.current_revision} · Unverified manual
                evidence
              </p>
              <Button
                type="button"
                disabled={
                  props.disabled ||
                  busy ||
                  props.canSelect?.(review.row.id) === false
                }
                onClick={() => {
                  if (
                    !live.current.current() ||
                    live.current.disabled ||
                    flight.current ||
                    !reviewCurrent(review.row) ||
                    live.current.canSelect?.(review.row.id) === false
                  )
                    return;
                  live.current.onSelect(review.row);
                  setReview(null);
                }}
              >
                Select reviewed revision {review.row.current_revision}
              </Button>
              {props.canSelect?.(review.row.id) === false && (
                <p>
                  Citation limit reached. Remove a citation before selecting
                  another source.
                </p>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
