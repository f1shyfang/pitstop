"use client";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { usePerformanceRequest } from "./api";

type Consent = {
  enabled: boolean;
  generation: string;
  changedAt: string | null;
};
export function AttributionConsent() {
  const workspace = useWorkspace();
  return <AttributionConsentControl key={workspace.generation} />;
}

function AttributionConsentControl() {
  const request = usePerformanceRequest();
  const workspace = useWorkspace();
  const requestRef = useRef(request);
  requestRef.current = request;
  const generationRef = useRef(workspace.generation);
  generationRef.current = workspace.generation;
  const [consent, setConsent] = useState<Consent | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const canManage =
    workspace.status === "ready" &&
    workspace.selectedWorkspace?.role === "owner";
  useEffect(() => {
    setConsent(null);
    setBusy(false);
    setMessage("");
    const controller = new AbortController();
    requestRef
      .current<Consent>("/api/workspaces/:workspaceId/performance/consent", {
        signal: controller.signal,
      })
      .then((value) => {
        if (generationRef.current === workspace.generation) setConsent(value);
      })
      .catch((error: unknown) => {
        if (
          !controller.signal.aborted &&
          generationRef.current === workspace.generation
        )
          setMessage(
            error instanceof Error
              ? error.message
              : "Consent settings are unavailable",
          );
      });
    return () => controller.abort();
  }, [workspace.generation]);
  async function change(enabled: boolean) {
    if (!canManage) return;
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
      if (generationRef.current !== generation) return;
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
          {consent ? (consent.enabled ? "Enabled" : "Disabled") : "Loading"}
        </strong>
        {canManage && (
          <button
            className="button dark"
            type="button"
            disabled={!consent || busy}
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
