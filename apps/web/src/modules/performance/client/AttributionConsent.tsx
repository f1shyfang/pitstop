"use client";
import { useEffect, useState } from "react";
import { usePerformanceRequest } from "./api";

type Consent = {
  enabled: boolean;
  generation: string;
  changedAt: string | null;
};
export function AttributionConsent() {
  const request = usePerformanceRequest();
  const [consent, setConsent] = useState<Consent | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<Consent>("/api/workspaces/:workspaceId/performance/consent", {
      signal: controller.signal,
    })
      .then(setConsent)
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setMessage(
            error instanceof Error
              ? error.message
              : "Consent settings are unavailable",
          );
      });
    return () => controller.abort();
  }, [request]);
  async function change(enabled: boolean) {
    setBusy(true);
    setMessage("");
    try {
      setConsent(
        await request<Consent>(
          "/api/workspaces/:workspaceId/performance/consent",
          {
            method: "PUT",
            body: JSON.stringify({ enabled }),
          },
        ),
      );
      setMessage(
        enabled
          ? "Attribution enabled for this workspace."
          : "Attribution disabled. Existing linkage will be erased.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Consent update failed",
      );
    } finally {
      setBusy(false);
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
      </div>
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
