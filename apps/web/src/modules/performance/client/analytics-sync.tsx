"use client";
import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import {
  readSyncMarker,
  removeSyncMarker,
  type SyncMarker,
  type SyncRange,
  syncContextHash,
  syncMarkerSchema,
  syncRecoveryTtl,
  writeSyncMarker,
} from "./analytics-sync-recovery";
import { type AnalyticsSummary, usePerformanceRequest } from "./api";

const statuses = z.enum([
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "unavailable",
]);
const ackSchema = z.object({
  id: z.uuid(),
  status: z.enum(["queued", "running"]),
});
const statusSchema = z.object({
  id: z.uuid(),
  source_id: z.uuid(),
  status: statuses,
  range_start: z.iso.datetime({ offset: true }),
  range_end: z.iso.datetime({ offset: true }),
  attempt: z.number().int().nonnegative(),
  next_attempt_at: z.iso.datetime({ offset: true }).nullable(),
  sanitized_error: z.string().max(80).nullable(),
});
type Run = z.infer<typeof statusSchema>;
const path = "/api/workspaces/:workspaceId/performance/sync";
const scope = (workspace: ReturnType<typeof useWorkspace>) =>
  JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
  ]);
const labels: Record<Run["status"], string> = {
  queued: "Sync queued. Provider work is asynchronous.",
  running: "Sync is running.",
  succeeded: "Sync completed. Refresh measurements to read its range.",
  partial:
    "Sync finished with partial coverage. Review measurements and source coverage.",
  failed: "Sync failed. Review the metric source controls before another sync.",
  unavailable:
    "Sync unavailable. Review the metric source controls before another sync.",
};
export function AnalyticsSync({
  sources,
  range,
  disabled,
  onPending,
  onMeasurements,
}: {
  sources: AnalyticsSummary["sources"] | null;
  range: SyncRange;
  disabled: boolean;
  onPending: (pending: boolean) => void;
  onMeasurements: (range: SyncRange) => void;
}) {
  const workspace = useWorkspace(),
    auth = useAuth(),
    request = usePerformanceRequest();
  const binding = JSON.stringify([
    auth.isLoaded,
    auth.isSignedIn,
    auth.sessionId,
    auth.userId,
    scope(workspace),
  ]);
  const latest = useRef({ workspace, auth, binding });
  latest.current = { workspace, auth, binding };
  const [sourceId, setSourceId] = useState("");
  const [marker, setMarker] = useState<SyncMarker | null>(null),
    markerRef = useRef<SyncMarker | null>(null);
  const acknowledgment = useRef<{ nonce: string; id: string } | null>(null);
  const [receiptVerified, setReceiptVerified] = useState(false);
  const [run, setRun] = useState<Run | null>(null),
    [message, setMessage] = useState("");
  const [warning, setWarning] = useState(""),
    [ready, setReady] = useState(false),
    [working, setWorking] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const live = useRef(false),
    flight = useRef(false),
    ticket = useRef(0),
    controller = useRef<AbortController | null>(null),
    context = useRef<string | null>(null),
    raw = useRef<string | null>(null),
    persist = useRef(false);
  const current = useCallback(() => {
    const next = latest.current;
    const actual = next.workspace.current?.() ?? next.workspace;
    return (
      live.current &&
      next.binding === binding &&
      next.auth.isLoaded &&
      next.auth.isSignedIn &&
      Boolean(next.auth.sessionId) &&
      scope(actual) === scope(next.workspace) &&
      actual.status === "ready"
    );
  }, [binding]);
  const writeLocal = (value: SyncMarker) => {
    markerRef.current = value;
    setMarker(value);
    if (!persist.current) return;
    try {
      if (!writeSyncMarker(raw.current, value)) {
        persist.current = false;
        setWarning(
          "Saved sync recovery changed in another view. This request remains in memory here.",
        );
        return;
      }
      raw.current = JSON.stringify(value);
    } catch {
      persist.current = false;
      setWarning(
        "Browser recovery storage is unavailable. Keep this view open for exact retry.",
      );
    }
  };
  useEffect(() => {
    const { workspace, auth } = latest.current;
    live.current = true;
    const sequence = ++ticket.current;
    setReady(false);
    acknowledgment.current = null;
    setReceiptVerified(false);
    setRun(null);
    markerRef.current = null;
    setMarker(null);
    setMessage("");
    setUncertain(false);
    setWarning("");
    persist.current = false;
    raw.current = null;
    context.current = null;
    if (
      !auth.isLoaded ||
      !auth.isSignedIn ||
      !auth.sessionId ||
      workspace.status !== "ready" ||
      !workspace.actor ||
      !workspace.selectedWorkspace
    ) {
      setReady(true);
      return () => {
        live.current = false;
      };
    }
    void syncContextHash([
      auth.sessionId,
      auth.userId ?? "",
      workspace.actor.id,
      workspace.selectedWorkspace.id,
      workspace.selectedWorkspace.role,
    ])
      .then((hash) => {
        if (!current() || sequence !== ticket.current) return;
        context.current = hash;
        try {
          const saved = readSyncMarker(hash);
          raw.current = saved.marker
            ? saved.raw
            : saved.warning && saved.raw !== null
              ? null
              : saved.raw;
          persist.current =
            Boolean(saved.marker) || !saved.warning || saved.raw === null;
          setWarning(saved.warning);
          if (saved.marker) {
            markerRef.current = saved.marker;
            setMarker(saved.marker);
            setSourceId(saved.marker.sourceId);
            setUncertain(!saved.marker.runId);
            setMessage(
              "Saved sync selection restored. Review its source and range before checking status or retrying.",
            );
          }
        } catch {
          setWarning(
            "Browser recovery storage is unavailable. Keep this view open for exact retry.",
          );
        }
        setReady(true);
      })
      .catch(() => {
        if (current() && sequence === ticket.current) {
          setWarning(
            "Browser recovery storage is unavailable. Keep this view open for exact retry.",
          );
          setReady(true);
        }
      });
    return () => {
      live.current = false;
      ticket.current++;
      controller.current?.abort();
      flight.current = false;
      onPending(false);
      const actual = workspace.current?.() ?? workspace;
      if (
        actual.status === "signed_out" ||
        (actual.status === "ready" &&
          (actual.actor?.id !== workspace.actor?.id ||
            actual.selectedWorkspace?.id !== workspace.selectedWorkspace?.id ||
            actual.selectedWorkspace?.role !==
              workspace.selectedWorkspace?.role))
      ) {
        try {
          removeSyncMarker(raw.current);
        } catch {}
      }
    };
  }, [current, onPending]);
  useEffect(() => {
    if (!markerRef.current && !sourceId && sources)
      setSourceId(
        sources.find((source) => source.state === "active")?.id ?? "",
      );
  }, [sources, sourceId]);
  const validCommand = (command: SyncMarker, write = false) => {
    if (!current() || markerRef.current?.nonce !== command.nonce) return false;
    if (
      (Date.now() - command.createdAt >= syncRecoveryTtl &&
        (write || !command.runId)) ||
      command.createdAt > Date.now() + 5000
    ) {
      if (command.runId && command.createdAt <= Date.now() + 5000) {
        setMessage(
          "The sync replay window expired. Check the selected run's current status. A new sync is a separate action.",
        );
        return false;
      }
      try {
        removeSyncMarker(raw.current);
      } catch {}
      raw.current = null;
      markerRef.current = null;
      acknowledgment.current = null;
      setReceiptVerified(false);
      setMarker(null);
      setRun(null);
      setUncertain(false);
      setMessage(
        "Sync recovery expired. The previous outcome remains unconfirmed. Review the source before a new sync.",
      );
      return false;
    }
    return true;
  };
  const readExact = async (
    command: SyncMarker,
    signal: AbortSignal,
    sequence: number,
  ) => {
    if (!command.runId) throw Error("No exact run");
    const data = statusSchema.parse(
      await request<unknown>(`${path}/${encodeURIComponent(command.runId)}`, {
        signal,
      }),
    );
    if (!validCommand(command) || sequence !== ticket.current || signal.aborted)
      return;
    if (
      data.id !== command.runId ||
      data.source_id !== command.sourceId ||
      Date.parse(data.range_start) !== Date.parse(command.from) ||
      Date.parse(data.range_end) !== Date.parse(command.to)
    )
      throw Error("Unbound status");
    const verified =
      acknowledgment.current?.nonce === command.nonce &&
      acknowledgment.current.id === data.id;
    setReceiptVerified(verified);
    setRun(data);
    setUncertain(false);
    setMessage(
      verified
        ? labels[data.status]
        : `Selected run is ${data.status}. Its original request receipt remains unverified. Verify the original sync receipt before treating it as your request outcome.`,
    );
  };
  const perform = async (command: SyncMarker, write: boolean) => {
    if (
      flight.current ||
      !validCommand(command, write) ||
      (write && workspace.selectedWorkspace?.role !== "owner")
    )
      return;
    flight.current = true;
    setWorking(true);
    onPending(true);
    setMessage("");
    setRun(null);
    const sequence = ++ticket.current;
    const abort = new AbortController();
    controller.current = abort;
    let acknowledged = Boolean(command.runId);
    let selected = command;
    try {
      if (write) {
        const ack = ackSchema.parse(
          await request<unknown>(path, {
            method: "POST",
            headers: { "Idempotency-Key": command.key },
            body: JSON.stringify({
              sourceId: command.sourceId,
              from: command.from,
              to: command.to,
            }),
            signal: abort.signal,
          }),
        );
        if (
          !validCommand({ ...command, runId: ack.id }) ||
          sequence !== ticket.current ||
          abort.signal.aborted
        )
          return;
        acknowledgment.current = { nonce: command.nonce, id: ack.id };
        selected = { ...command, runId: ack.id };
        writeLocal(selected);
        acknowledged = true;
        setUncertain(false);
      }
      await readExact(selected, abort.signal, sequence);
    } catch (error) {
      if (
        !current() ||
        markerRef.current?.nonce !== command.nonce ||
        sequence !== ticket.current ||
        abort.signal.aborted
      )
        return;
      if (
        !acknowledged &&
        error instanceof ApiError &&
        error.code === "VALIDATION_ERROR" &&
        error.status === 400
      ) {
        try {
          removeSyncMarker(raw.current);
        } catch {}
        raw.current = null;
        markerRef.current = null;
        setMarker(null);
        setMessage(
          "Sync request was refused. Review the source and range before a new request.",
        );
        setUncertain(false);
      } else {
        setUncertain(!acknowledged);
        setMessage(
          acknowledged
            ? "The selected sync status could not be verified. Check its exact status again. Measurements have not been refreshed."
            : Date.now() - command.createdAt >= syncRecoveryTtl
              ? "The sync request outcome is unknown and its replay window expired. Stop recovery before deliberately starting another request."
              : "The sync request outcome is unknown. Retry the exact source and range with the original key, or stop recovery before a new request.",
        );
      }
    } finally {
      if (current() && sequence === ticket.current) {
        flight.current = false;
        setWorking(false);
        onPending(false);
      }
      if (controller.current === abort) controller.current = null;
    }
  };
  const owner = workspace.selectedWorkspace?.role === "owner";
  const authorized = Boolean(
    auth.isLoaded &&
      auth.isSignedIn &&
      auth.sessionId &&
      workspace.status === "ready" &&
      workspace.actor &&
      workspace.selectedWorkspace,
  );
  const selected = sources?.find(
    (source) => source.id === sourceId && source.state === "active",
  );
  return (
    <section className="section-space" aria-label="Source sync">
      <div className="inline">
        <label>
          Source{" "}
          <select
            value={marker?.sourceId ?? sourceId}
            disabled={!authorized || disabled || working || Boolean(marker)}
            onChange={(event) => setSourceId(event.target.value)}
          >
            {!sources?.some(
              (source) =>
                source.id === (marker?.sourceId ?? sourceId) &&
                source.state === "active",
            ) && (
              <option value={marker?.sourceId ?? sourceId}>
                {marker
                  ? `Saved source ${marker.sourceId}`
                  : "Choose an active source"}
              </option>
            )}
            {(sources ?? [])
              .filter((source) => source.state === "active")
              .map((source) => (
                <option key={source.id} value={source.id}>
                  {source.provider} · {source.id}
                </option>
              ))}
          </select>
        </label>
        <button
          className="button"
          type="button"
          disabled={
            !authorized ||
            !owner ||
            disabled ||
            working ||
            !ready ||
            Boolean(marker) ||
            !selected ||
            !z.uuid().safeParse(sourceId).success
          }
          onClick={() => {
            if (
              !current() ||
              flight.current ||
              markerRef.current ||
              !selected ||
              !owner
            )
              return;
            const key = crypto.randomUUID();
            const command: SyncMarker = {
              v: 1,
              context: context.current ?? "0".repeat(64),
              nonce: crypto.randomUUID(),
              key,
              sourceId,
              from: range.from,
              to: range.to,
              createdAt: Date.now(),
            };
            if (!syncMarkerSchema.safeParse(command).success) {
              setMessage(
                "The current measurement range is unavailable. Refresh measurements before queuing sync.",
              );
              return;
            }
            writeLocal(command);
            setUncertain(false);
            void perform(command, true);
          }}
        >
          Queue sync
        </button>
      </div>
      {!owner && (
        <p>Only a current workspace owner can queue or replay sync work.</p>
      )}
      {!ready && <p role="status">Checking saved sync recovery…</p>}
      {warning && <p role="status">{warning}</p>}
      {message && <p role="status">{message}</p>}
      {marker && (
        <section aria-label="Selected sync">
          <p>
            Source {marker.sourceId} · range {marker.from}–{marker.to}
            {marker.runId ? ` · run ${marker.runId}` : ""}
          </p>
          {working && <p role="status">Checking sync request…</p>}
          {(uncertain || !marker.runId) && (
            <button
              className="button"
              type="button"
              disabled={
                !authorized ||
                disabled ||
                working ||
                !owner ||
                Date.now() - marker.createdAt >= syncRecoveryTtl
              }
              onClick={() => void perform(marker, true)}
            >
              Retry exact sync request
            </button>
          )}
          {marker.runId && !receiptVerified && (
            <button
              className="button"
              type="button"
              disabled={
                !authorized ||
                disabled ||
                working ||
                !owner ||
                Date.now() - marker.createdAt >= syncRecoveryTtl
              }
              onClick={() => void perform(marker, true)}
            >
              Verify original sync receipt
            </button>
          )}
          {marker.runId && (
            <button
              className="button"
              type="button"
              disabled={!authorized || disabled || working}
              onClick={() => void perform(marker, false)}
            >
              Check sync status
            </button>
          )}
          {run &&
            ["succeeded", "partial", "failed", "unavailable"].includes(
              run.status,
            ) && (
              <button
                className="button"
                type="button"
                disabled={!authorized || disabled || working}
                onClick={() => {
                  if (validCommand(marker))
                    onMeasurements({ from: marker.from, to: marker.to });
                }}
              >
                Refresh measurements for this sync
              </button>
            )}
          <button
            className="button"
            type="button"
            disabled={!authorized || disabled || working}
            onClick={() => {
              if (!current() || flight.current) return;
              try {
                removeSyncMarker(raw.current);
              } catch {}
              raw.current = null;
              markerRef.current = null;
              acknowledgment.current = null;
              setReceiptVerified(false);
              setMarker(null);
              setRun(null);
              setUncertain(false);
              setMessage(
                "Selected sync recovery cleared. Existing work may still run. Starting a new request is a separate action.",
              );
            }}
          >
            Stop sync recovery
          </button>
        </section>
      )}
      <p className="muted">
        Sync queues background provider work. Status checks read the selected
        run. Measurements refresh only when you choose its exact range,
        including all currently readable sources.
      </p>
    </section>
  );
}
