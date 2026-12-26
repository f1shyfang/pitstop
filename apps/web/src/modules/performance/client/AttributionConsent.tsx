"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import { usePerformanceRequest } from "./api";

type Consent = {
  enabled: boolean;
  generation: string;
  changedAt: string | null;
  purgeStatus?: "none" | "pending" | "blocked" | "complete";
};
export function AttributionConsent() {
  const workspace = useWorkspace();
  return <AttributionConsentControl key={workspace.generation} />;
}

function AttributionConsentControl() {
  const request = usePerformanceRequest("resource-denied");
  const workspace = useWorkspace();
  const requestRef = useRef(request);
  requestRef.current = request;
  const generationRef = useRef(workspace.generation);
  generationRef.current = workspace.generation;
  const [consent, setConsent] = useState<Consent | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const readOrdinal = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  const clearDenied = useCallback((error: unknown) => {
    if (
      !(error instanceof ApiError) ||
      (error.status !== 403 && error.status !== 404)
    )
      return false;
    setConsent(null);
    setMessage(
      "Consent access is unavailable. Refresh consent status to try again.",
    );
    return true;
  }, []);
  const readConsent = useCallback(async () => {
    const ordinal = ++readOrdinal.current;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    const current = () =>
      !controller.signal.aborted &&
      ordinal === readOrdinal.current &&
      generationRef.current === workspace.generation;
    setRefreshing(true);
    setMessage("");
    try {
      const value = await requestRef.current<Consent>(
        "/api/workspaces/:workspaceId/performance/consent",
        {
          signal: controller.signal,
        },
      );
      if (current()) setConsent(value);
    } catch (error) {
      if (current() && !clearDenied(error))
        setMessage(
          error instanceof Error
            ? error.message
            : "Consent settings are unavailable",
        );
    } finally {
      if (current()) {
        setRefreshing(false);
        activeRead.current = null;
      }
    }
  }, [workspace.generation, clearDenied]);
  useEffect(() => {
    setConsent(null);
    setBusy(false);
    void readConsent();
    return () => {
      readOrdinal.current++;
      activeRead.current?.abort();
    };
  }, [readConsent]);
  const purgeBlocked =
    consent?.purgeStatus === "pending" || consent?.purgeStatus === "blocked";
  async function change(enabled: boolean) {
    if (!canManage || busy || !consent || (enabled && purgeBlocked)) return;
    readOrdinal.current++;
    activeRead.current?.abort();
    activeRead.current = null;
    setRefreshing(false);
    const generation = workspace.generation;
    setBusy(true);
    setMessage("");
    try {
      const result = await requestRef.current<Consent>(
        "/api/workspaces/:workspaceId/performance/consent",
        {
          method: "PUT",
          body: JSON.stringify({ enabled }),
        },
      );
      if (generationRef.current !== generation) return;
      setConsent(result);
      setMessage(
        enabled
          ? "Attribution enabled for this workspace."
          : "Attribution disabled. Existing linkage will be erased.",
      );
    } catch (error) {
      if (generationRef.current !== generation || clearDenied(error)) return;
      setMessage(
        error instanceof Error ? error.message : "Consent update failed",
      );
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }
  return (
    <section
      className="surface section-space"
      aria-labelledby="performance-consent-title"
    >
      <h2 id="performance-consent-title">Conversion attribution</h2>
      <p>
        When enabled, authorized first-party conversion and click events may be
        joined using a workspace-scoped token hash. Raw tokens are never stored.
        Turning this off advances the consent generation and queues erasure of
        retained linkage.
      </p>
      <div className="inline">
        <strong>
          {consent
            ? consent.enabled
              ? "Enabled"
              : "Disabled"
            : message
              ? "Unavailable"
              : "Loading"}
        </strong>
        {canManage && (
          <button
            className="button dark"
            type="button"
            disabled={!consent || busy || (!consent.enabled && purgeBlocked)}
            onClick={() => void change(!consent?.enabled)}
          >
            {busy
              ? "Saving…"
              : consent?.enabled
                ? "Disable attribution"
                : "Enable attribution"}
          </button>
        )}
      </div>
      {consent?.purgeStatus === "pending" && (
        <p role="status">
          Linkage erasure is pending. Attribution cannot be re-enabled yet.
        </p>
      )}
      {consent?.purgeStatus === "blocked" && (
        <p role="status">
          Linkage erasure needs attention. Attribution cannot be re-enabled yet.
        </p>
      )}
      {consent?.purgeStatus === "complete" && (
        <p role="status">Linkage erasure is complete.</p>
      )}
      <button
        className="button"
        type="button"
        disabled={busy || refreshing}
        onClick={() => void readConsent()}
      >
        {refreshing ? "Refreshing consent status…" : "Refresh consent status"}
      </button>
      {!canManage && (
        <p className="muted">
          Workspace owners can change attribution consent.
        </p>
      )}
      {consent && (
        <p className="muted">
          Consent generation {consent.generation}
          {consent.changedAt
            ? ` · changed ${new Date(consent.changedAt).toLocaleString()}`
            : ""}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
