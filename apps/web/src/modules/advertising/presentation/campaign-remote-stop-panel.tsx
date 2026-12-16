"use client";
import { useEffect, useRef, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { RemoteAdvertisingStopView } from "../application/remote-stopping";

type Review = {
  id: string;
  campaignId: string;
  reviewHash: string;
  remoteAccountId: string;
  remoteCampaignId: string;
  targetStatus: "PAUSED";
  configuredStatus: "PAUSED" | "ACTIVE";
  observedAt: string;
  expiresAt: string;
};
export function CampaignRemoteStopPanel({
  campaign,
  owner,
  scopeKey,
  onChanged,
  notify,
}: {
  campaign: {
    id: string;
    name: string;
    revision: number;
    intentGeneration?: number;
  };
  owner: boolean;
  scopeKey: string;
  onChanged: () => Promise<unknown>;
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const scope = `${scopeKey}:${owner}:${campaign.id}`;
  const version = `${campaign.revision}:${campaign.intentGeneration}`;
  const live = useRef(scope);
  live.current = scope;
  const pending = useRef<{
    scope: string;
    reviewId: string;
    key: string;
  } | null>(null);
  const [review, setReview] = useState<Review | null>(null),
    [observation, setObservation] = useState<{
      version: string;
      view: RemoteAdvertisingStopView | null;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [consent, setConsent] = useState(false);
  const path = `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaign.id)}/remote-stop`;
  useEffect(() => {
    live.current = scope;
    setReview(null);
    setObservation(null);
    setConsent(false);
    setBusy(false);
    pending.current = null;
    return () => {
      live.current = "";
    };
  }, [scope]);
  const view = observation?.version === version ? observation.view : null;
  if (!owner) return null;
  async function perform(kind: "review" | "confirm" | "reconcile" | "status") {
    if (busy || (kind === "confirm" && (!review || !consent))) return;
    const captured = scope;
    setBusy(true);
    try {
      if (kind === "review") {
        const result = await request<Review>(`${path}/review`, {
          method: "POST",
          body: JSON.stringify({
            expectedRevision: campaign.revision,
            expectedIntentGeneration: campaign.intentGeneration,
          }),
        });
        if (live.current !== captured) return;
        if (
          result.campaignId !== campaign.id ||
          result.targetStatus !== "PAUSED"
        )
          throw new Error("unexpected_stop_review");
        setReview(result);
        setConsent(false);
        pending.current = null;
      } else if (kind === "confirm" && review) {
        const command =
          pending.current?.scope === captured &&
          pending.current.reviewId === review.id
            ? pending.current
            : {
                scope: captured,
                reviewId: review.id,
                key: crypto.randomUUID(),
              };
        pending.current = command;
        const result = await request<{
          campaignId: string;
          recorded: true;
          remotePauseConfirmed: false;
          deliveryOrSpendStopped: false;
        }>(`${path}/confirm`, {
          method: "POST",
          body: JSON.stringify({
            reviewId: review.id,
            reviewHash: review.reviewHash,
            requestKey: command.key,
            confirmRemotePause: true,
          }),
        });
        if (live.current !== captured) return;
        if (
          result.campaignId !== campaign.id ||
          result.recorded !== true ||
          result.remotePauseConfirmed !== false ||
          result.deliveryOrSpendStopped !== false
        )
          throw new Error("unexpected_stop_command");
        notify(
          "Remote pause request recorded. Provider pause and stopped spend are not confirmed.",
        );
        setReview(null);
        setConsent(false);
        pending.current = null;
        await onChanged();
      } else {
        const result =
          kind === "reconcile"
            ? (
                await request<{
                  status: RemoteAdvertisingStopView | null;
                  busy: boolean;
                }>(`${path}/reconcile`, { method: "POST", body: "{}" })
              ).status
            : await request<RemoteAdvertisingStopView | null>(path);
        if (live.current !== captured) return;
        if (result && result.campaignId !== campaign.id)
          throw new Error("unexpected_stop_status");
        setObservation({ version, view: result });
      }
    } catch {
      if (live.current === captured)
        notify(
          kind === "confirm"
            ? "Pause request outcome is uncertain. Refresh status or retry this exact confirmation; no automatic retry was issued."
            : "Remote pause evidence is unavailable. Local cancellation remains available; inspect the provider console.",
        );
    } finally {
      if (live.current === captured) setBusy(false);
    }
  }
  return (
    <section aria-label="Remote campaign pause">
      <h4>Remote campaign pause</h4>
      <p>
        Local cancellation does not pause Meta. This separate owner confirmation
        requests only PAUSED for the exact reviewed campaign. Provider writes
        remain disabled by default.
      </p>
      <p>
        A PAUSED observation does not prove delivery or spend has stopped.
        Unknown original requests require manual resolution.
      </p>
      <button
        type="button"
        disabled={busy || !Number.isSafeInteger(campaign.intentGeneration)}
        onClick={() => void perform("review")}
      >
        Review remote pause
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => void perform("status")}
      >
        Refresh recorded status
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => void perform("reconcile")}
      >
        Read Meta status only
      </button>
      {review && (
        <div>
          <p>
            Meta account {review.remoteAccountId}; campaign{" "}
            {review.remoteCampaignId}. Configured {review.configuredStatus},
            observed {review.observedAt}. Review expires {review.expiresAt}.
          </p>
          <label>
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(event) => setConsent(event.target.checked)}
            />
            I authorize a PAUSED-only request for {campaign.name} at this exact
            target.
          </label>
          <button
            type="button"
            disabled={busy || !consent}
            onClick={() => void perform("confirm")}
          >
            Record remote pause request
          </button>
        </div>
      )}
      {view && (
        <div role="status">
          <p>
            {view.remotePauseConfirmed
              ? "Configured PAUSED was observed after all known original requests completed."
              : "Remote pause remains unconfirmed."}
          </p>
          <p>
            {view.originalDispatchesQuiescent
              ? "Known original requests have completion evidence."
              : "Original requests remain unresolved; do not assume quiescence."}
          </p>
          <p>
            Recorded observation:{" "}
            {view.configuredStatusObservedAt ?? "unavailable"}. Refresh for
            current evidence.
          </p>
          <p>Delivery and stopped spend are not confirmed.</p>
        </div>
      )}
    </section>
  );
}
