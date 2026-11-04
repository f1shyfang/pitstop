"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotCompetitorRecoveryResult } from "@/modules/billing/application/pilot-ports";
import type { PilotSummaryDto } from "@/modules/billing/presentation/pilot-summary";
import {
  getOrCreatePilotCompetitorRecoveryOperationId,
  markPilotCompetitorRecoveryAlreadyExists,
  readPilotCompetitorRecoveryIntent,
  recordPilotCompetitorRecoveryResult,
} from "./pilot-recovery-intent-store";

type QueryState =
  | { scope: string; status: "loading" }
  | { scope: string; status: "unavailable" }
  | { scope: string; status: "ready"; summary: PilotSummaryDto };

type EnrollmentResponse = Exclude<
  PilotSummaryDto,
  { state: "unconfigured" }
> & {
  grantId: string;
  enrollment: {
    disclosureVersion: string;
    actorSlots: { used: number; remaining: number; limit: number };
  };
};

const pilotPath = "/api/billing/workspaces/:workspaceId/pilot";
const competitorRecoveryPath = `${pilotPath}/competitor-recovery`;
const GiB = 1024 ** 3;

function formatBytes(value: string): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes >= GiB)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(bytes / GiB)} GiB`;
  if (bytes >= 1024 ** 2)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(bytes / 1024 ** 2)} MiB`;
  if (bytes >= 1024)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(bytes / 1024)} KiB`;
  return `${bytes} bytes`;
}

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isAlreadyRecoveredError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; status?: unknown };
  return candidate.code === "ALREADY_RECOVERED" && candidate.status === 409;
}

export function PilotStoragePanel() {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const workspaceId = workspace.selectedWorkspace?.id ?? "";
  const workspaceRole = workspace.selectedWorkspace?.role;
  const actorId = workspace.actor?.id ?? "";
  const intentScope = JSON.stringify([actorId, workspaceId]);
  const scope = `${workspace.generation}:${workspace.actor?.id ?? ""}:${workspaceId}`;
  const enabled = workspace.status === "ready" && Boolean(workspaceId);
  const [query, setQuery] = useState<QueryState>({
    scope,
    status: enabled ? "loading" : "unavailable",
  });
  const [acknowledged, setAcknowledged] = useState(false);
  const [submittingScope, setSubmittingScope] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const enrollmentOperations = useRef(new Map<string, string>());
  const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false);
  const [recoveryPendingAttempt, setRecoveryPendingAttempt] = useState<{
    scope: string;
    sequence: number;
  } | null>(null);
  const [recoveryError, setRecoveryError] = useState("");
  const [, setRecoveryIntentVersion] = useState(0);
  const requestSequence = useRef(0);
  const submitting = submittingScope === scope;

  useEffect(() => {
    let active = true;
    const sequence = ++requestSequence.current;
    setAcknowledged(false);
    setRecoveryAcknowledged(false);
    setRecoveryError("");
    setSubmitError("");
    setRefreshError("");
    if (!enabled) {
      setQuery({ scope, status: "unavailable" });
      return () => {
        active = false;
      };
    }
    setQuery({ scope, status: "loading" });
    request<PilotSummaryDto>(pilotPath)
      .then((summary) => {
        if (active && requestSequence.current === sequence)
          setQuery({ scope, status: "ready", summary });
      })
      .catch((error: unknown) => {
        if (
          active &&
          requestSequence.current === sequence &&
          !isAbortError(error)
        )
          setQuery({ scope, status: "unavailable" });
      });
    return () => {
      active = false;
    };
  }, [enabled, request, scope]);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setRefreshError("");
    try {
      const summary = await request<PilotSummaryDto>(pilotPath);
      if (
        requestSequence.current === sequence &&
        workspace.current().status === "ready" &&
        workspace.current().generation === workspace.generation &&
        workspace.current().actor?.id === workspace.actor?.id &&
        workspace.current().selectedWorkspace?.id === workspaceId
      ) {
        setQuery({ scope, status: "ready", summary });
        enrollmentOperations.current.delete(intentScope);
      }
    } catch (error) {
      if (
        !isAbortError(error) &&
        requestSequence.current === sequence &&
        workspace.current().status === "ready" &&
        workspace.current().generation === workspace.generation &&
        workspace.current().actor?.id === workspace.actor?.id &&
        workspace.current().selectedWorkspace?.id === workspaceId
      )
        setRefreshError("Pilot status could not be refreshed. Try again.");
    }
  }, [intentScope, request, scope, workspace, workspaceId]);

  const enroll = useCallback(async () => {
    if (!enabled || workspaceRole !== "owner" || !acknowledged || submitting)
      return;
    const operation =
      enrollmentOperations.current.get(intentScope) ??
      globalThis.crypto.randomUUID();
    enrollmentOperations.current.set(intentScope, operation);
    const sequence = ++requestSequence.current;
    setSubmittingScope(scope);
    setSubmitError("");
    setRefreshError("");
    try {
      const result = await request<EnrollmentResponse>(pilotPath, {
        method: "POST",
        body: JSON.stringify({ operationId: operation }),
      });
      if (requestSequence.current !== sequence) return;
      setQuery({ scope, status: "ready", summary: result });
      const refreshSequence = ++requestSequence.current;
      try {
        const summary = await request<PilotSummaryDto>(pilotPath);
        if (requestSequence.current === refreshSequence) {
          setQuery({ scope, status: "ready", summary });
          enrollmentOperations.current.delete(intentScope);
        }
      } catch (error) {
        if (!isAbortError(error) && requestSequence.current === refreshSequence)
          setRefreshError(
            "Enrollment completed, but storage status could not be refreshed. Try again.",
          );
      }
    } catch (error) {
      if (!isAbortError(error) && requestSequence.current === sequence)
        setSubmitError(
          "Enrollment could not be confirmed. Retry to safely check the same request.",
        );
    } finally {
      setSubmittingScope((current) => (current === scope ? "" : current));
    }
  }, [
    acknowledged,
    enabled,
    intentScope,
    request,
    scope,
    submitting,
    workspaceRole,
  ]);

  const currentQuery = query.scope === scope ? query : null;
  const summary =
    currentQuery?.status === "ready" ? currentQuery.summary : null;
  const meter =
    summary?.state === "active" || summary?.state === "revoked"
      ? summary.meters?.["storage.bytes"]
      : undefined;
  const isOwner = workspaceRole === "owner";
  const competitorMeter =
    summary?.state === "active"
      ? summary.meters["intelligence.competitors"]
      : undefined;
  const recoveryEligible =
    enabled &&
    isOwner &&
    summary?.state === "active" &&
    competitorMeter?.totals.state === "unavailable" &&
    competitorMeter.totals.reason === "missing_source_binding";
  const recoveryPending = recoveryPendingAttempt?.scope === scope;
  const storedRecoveryIntent = readPilotCompetitorRecoveryIntent(
    actorId,
    workspaceId,
  );
  const currentRecoveryReceipt = storedRecoveryIntent?.result ?? null;
  const recoveryAlreadyExists = storedRecoveryIntent?.alreadyRecovered === true;
  const canRecoverCompetitors =
    recoveryEligible && !currentRecoveryReceipt && !recoveryAlreadyExists;

  const recoverCompetitors = useCallback(async () => {
    if (
      !enabled ||
      workspaceRole !== "owner" ||
      !canRecoverCompetitors ||
      !recoveryAcknowledged ||
      recoveryPending
    )
      return;
    const actorAtAttempt = workspace.current();
    const actorIdAtAttempt = actorAtAttempt.actor?.id ?? "";
    const workspaceIdAtAttempt = actorAtAttempt.selectedWorkspace?.id ?? "";
    const generationAtAttempt = actorAtAttempt.generation;
    if (
      actorAtAttempt.status !== "ready" ||
      actorIdAtAttempt !== actorId ||
      workspaceIdAtAttempt !== workspaceId ||
      generationAtAttempt !== workspace.generation
    )
      return;
    const attemptIsCurrent = (sequence: number) => {
      const current = workspace.current();
      return (
        requestSequence.current === sequence &&
        current.status === "ready" &&
        current.generation === generationAtAttempt &&
        current.actor?.id === actorIdAtAttempt &&
        current.selectedWorkspace?.id === workspaceIdAtAttempt
      );
    };
    const operation = getOrCreatePilotCompetitorRecoveryOperationId(
      actorIdAtAttempt,
      workspaceIdAtAttempt,
    );
    const sequence = ++requestSequence.current;
    setRecoveryPendingAttempt({ scope, sequence });
    setRecoveryError("");
    setRefreshError("");
    try {
      const result = await request<PilotCompetitorRecoveryResult>(
        competitorRecoveryPath,
        {
          method: "POST",
          body: JSON.stringify({ operationId: operation }),
        },
      );
      if (!attemptIsCurrent(sequence)) return;
      recordPilotCompetitorRecoveryResult(
        actorIdAtAttempt,
        workspaceIdAtAttempt,
        operation,
        result,
      );
      setRecoveryIntentVersion((version) => version + 1);

      // The stored receipt describes the accepted observation. Refresh the live
      // read model separately so historical evidence cannot look like fresh state.
      const refreshSequence = ++requestSequence.current;
      try {
        const refreshed = await request<PilotSummaryDto>(pilotPath);
        if (attemptIsCurrent(refreshSequence))
          setQuery({ scope, status: "ready", summary: refreshed });
      } catch (error) {
        if (!isAbortError(error) && attemptIsCurrent(refreshSequence))
          setRefreshError(
            "The observation was saved, but current pilot status could not be refreshed. Try again.",
          );
      }
    } catch (error) {
      if (!attemptIsCurrent(sequence)) return;
      if (isAlreadyRecoveredError(error)) {
        markPilotCompetitorRecoveryAlreadyExists(
          actorIdAtAttempt,
          workspaceIdAtAttempt,
          operation,
        );
        setRecoveryIntentVersion((version) => version + 1);
        setRecoveryError("");
        await refresh();
      } else if (!isAbortError(error)) {
        setRecoveryError(
          "Competitor capacity could not be confirmed. Retry to safely check the same request.",
        );
      }
    } finally {
      setRecoveryPendingAttempt((current) =>
        current?.sequence === sequence ? null : current,
      );
    }
  }, [
    canRecoverCompetitors,
    actorId,
    enabled,
    recoveryAcknowledged,
    recoveryPending,
    request,
    scope,
    refresh,
    workspace,
    workspaceId,
    workspaceRole,
  ]);

  return (
    <section className="surface" aria-labelledby="pilot-storage-title">
      <h2 id="pilot-storage-title">Free pilot storage</h2>
      <p>
        Enrollment provides this workspace with 1 GiB of shared storage and
        permanently uses one of your two pilot workspace slots. Deleting the
        workspace, revoking pilot access, or transferring ownership does not
        restore that slot.
      </p>

      {workspace.status === "loading" && <p>Loading workspace…</p>}
      {workspace.status === "signed_out" && (
        <p>Sign in to check pilot storage for a workspace.</p>
      )}
      {workspace.status === "ready" && !workspaceId && (
        <p>Select a workspace to check pilot storage.</p>
      )}
      {workspace.status === "error" && (
        <p role="status">Workspace details are unavailable right now.</p>
      )}
      {workspace.status === "ready" &&
        workspaceId &&
        (currentQuery?.status === "loading" || !currentQuery) && (
          <p role="status">Checking this workspace’s pilot storage…</p>
        )}
      {workspace.status === "ready" &&
        workspaceId &&
        currentQuery?.status === "unavailable" && (
          <div>
            <p role="status">
              Pilot storage status could not be verified. Try again later.
            </p>
            <button
              type="button"
              className="button"
              onClick={() => void refresh()}
            >
              Refresh status
            </button>
          </div>
        )}

      {summary?.state === "unconfigured" && (
        <div>
          <p>This workspace is not enrolled in free pilot storage.</p>
          {isOwner ? (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(event) =>
                    setAcknowledged(event.currentTarget.checked)
                  }
                />{" "}
                I understand this enrollment permanently uses one of my two
                pilot workspace slots.
              </label>
              <button
                type="button"
                className="button"
                disabled={!acknowledged || submitting}
                onClick={() => void enroll()}
              >
                {submitting ? "Enrolling…" : "Enroll this workspace"}
              </button>
              {submitError && <p role="alert">{submitError}</p>}
            </>
          ) : (
            <p>Only a workspace owner can enroll this workspace.</p>
          )}
        </div>
      )}

      {summary?.state === "active" && meter && (
        <div>
          <p>Pilot storage is active. Limit: {formatBytes(meter.limit)}.</p>
          {meter.totals.state === "verified" ? (
            <p>
              {formatBytes(meter.totals.used)} used and{" "}
              {formatBytes(meter.totals.held)} reserved.
              {meter.mutationBindingReady && meter.remaining !== null
                ? ` ${formatBytes(meter.remaining)} available.`
                : meter.mutationBindingReady
                  ? " Available storage could not be verified."
                  : ""}
            </p>
          ) : (
            <p>
              Storage usage could not be verified. Uploads are unavailable until
              usage can be checked.
            </p>
          )}
          {meter.totals.state === "verified" && !meter.mutationBindingReady && (
            <p>Uploads are unavailable until storage enforcement is ready.</p>
          )}
        </div>
      )}

      {(currentRecoveryReceipt || recoveryAlreadyExists) &&
        summary?.state === "active" &&
        competitorMeter && (
          <p role="status">
            Latest read competitor capacity:{" "}
            {competitorMeter.totals.state === "verified"
              ? `${competitorMeter.totals.used} active and ${competitorMeter.totals.held} held; limit ${competitorMeter.limit}, ${competitorMeter.remaining ?? "unknown"} remaining.`
              : "capacity could not be verified."}
          </p>
        )}

      {canRecoverCompetitors && (
        <section aria-labelledby="pilot-competitor-recovery-title">
          <h3 id="pilot-competitor-recovery-title">
            Restore competitor capacity tracking
          </h3>
          <p>
            This will read the competitors currently stored for this workspace
            and save an observation on this existing pilot grant. Active and
            archived competitors are recorded separately. Current active
            occupancy can be over the limit of 10, which may block new
            competitors until there is room. This does not create a new pilot
            grant or charge for past activity.
          </p>
          <p>
            Disclosure: the current competitor inventory and active versus
            archived counts will be permanently recorded as the baseline for
            this grant. The owner action is limited to the currently selected
            workspace.
          </p>
          <label>
            <input
              type="checkbox"
              checked={recoveryAcknowledged}
              onChange={(event) =>
                setRecoveryAcknowledged(event.currentTarget.checked)
              }
            />{" "}
            I understand and want to record the current competitor inventory.
          </label>
          <button
            type="button"
            className="button"
            disabled={!recoveryAcknowledged || recoveryPending}
            onClick={() => void recoverCompetitors()}
          >
            {recoveryPending
              ? "Recording inventory…"
              : "Record current inventory"}
          </button>
          {recoveryError && <p role="alert">{recoveryError}</p>}
        </section>
      )}

      {recoveryAlreadyExists && !currentRecoveryReceipt && (
        <p role="status">
          Competitor recovery is already recorded for this grant.
        </p>
      )}

      {(currentRecoveryReceipt || recoveryAlreadyExists) &&
        recoveryEligible &&
        !refreshError && (
          <button
            type="button"
            className="button"
            onClick={() => void refresh()}
          >
            Refresh current status
          </button>
        )}

      {currentRecoveryReceipt && (
        <div aria-live="polite">
          <h3>Saved competitor inventory receipt</h3>
          <p>
            {currentRecoveryReceipt.delivery === "replayed"
              ? "This is the original saved observation for your request."
              : "This observation was saved."}{" "}
            The saved count at{" "}
            {new Date(
              currentRecoveryReceipt.receipt.observedAt,
            ).toLocaleString()}{" "}
            was {currentRecoveryReceipt.receipt.activeCompetitors} active and{" "}
            {currentRecoveryReceipt.receipt.archivedCompetitors} archived
            competitors. This is the historical receipt; the pilot summary above
            shows the latest status read.
          </p>
        </div>
      )}

      {summary?.state === "revoked" && (
        <p>
          Pilot storage access was revoked. Storage is unavailable, and this
          workspace’s permanent pilot slot remains used.
        </p>
      )}

      {refreshError && (
        <div>
          <p role="status">{refreshError}</p>
          <button
            type="button"
            className="button"
            onClick={() => void refresh()}
          >
            Refresh status
          </button>
        </div>
      )}
    </section>
  );
}
