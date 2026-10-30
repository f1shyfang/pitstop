"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotSummaryDto } from "@/modules/billing/presentation/pilot-summary";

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

export function PilotStoragePanel() {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const workspaceId = workspace.selectedWorkspace?.id ?? "";
  const workspaceRole = workspace.selectedWorkspace?.role;
  const scope = `${workspace.generation}:${workspace.actor?.id ?? ""}:${workspaceId}`;
  const enabled = workspace.status === "ready" && Boolean(workspaceId);
  const [query, setQuery] = useState<QueryState>({
    scope,
    status: enabled ? "loading" : "unavailable",
  });
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const operationId = useRef<string | null>(null);
  const requestSequence = useRef(0);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setQuery({ scope, status: "unavailable" });
      return () => {
        active = false;
      };
    }
    const sequence = ++requestSequence.current;
    setQuery({ scope, status: "loading" });
    setSubmitError("");
    setRefreshError("");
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
      if (requestSequence.current === sequence) {
        setQuery({ scope, status: "ready", summary });
        operationId.current = null;
      }
    } catch (error) {
      if (!isAbortError(error) && requestSequence.current === sequence)
        setRefreshError("Storage status could not be refreshed. Try again.");
    }
  }, [request, scope]);

  const enroll = useCallback(async () => {
    if (!enabled || workspaceRole !== "owner" || !acknowledged || submitting)
      return;
    const operation = operationId.current ?? globalThis.crypto.randomUUID();
    operationId.current = operation;
    const sequence = ++requestSequence.current;
    setSubmitting(true);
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
          operationId.current = null;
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
      setSubmitting(false);
    }
  }, [acknowledged, enabled, request, scope, submitting, workspaceRole]);

  const currentQuery = query.scope === scope ? query : null;
  const summary =
    currentQuery?.status === "ready" ? currentQuery.summary : null;
  const meter =
    summary?.state === "active" || summary?.state === "revoked"
      ? summary.meters?.["storage.bytes"]
      : undefined;
  const isOwner = workspaceRole === "owner";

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
