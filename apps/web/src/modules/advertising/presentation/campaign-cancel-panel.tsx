"use client";
import { useEffect, useRef, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { LocalAdvertisingCancellationResult } from "../application/stopping";

type Campaign = {
  id: string;
  name: string;
  revision: number;
  intentGeneration?: number;
  cancellationState?: string;
  remoteStopRequired?: boolean;
};
/** A local command has no authority to assert provider PAUSED or stopped spend. */
export function CampaignCancelPanel({
  campaign,
  owner,
  scopeKey,
  onChanged,
  notify,
}: {
  campaign: Campaign;
  owner: boolean;
  scopeKey: string;
  onChanged: () => Promise<unknown>;
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const scope = `${scopeKey}:${owner}:${campaign.id}:${campaign.revision}:${campaign.intentGeneration}`;
  const live = useRef(scope);
  live.current = scope;
  const pending = useRef<{ scope: string; key: string } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    live.current = scope;
    pending.current = null;
    setAcknowledged(false);
    setBusy(false);
    return () => {
      live.current = "";
    };
  }, [scope]);
  if (campaign.cancellationState === "local_cancelled")
    return (
      <section aria-label="Local cancellation">
        <p role="status">
          Local cancellation recorded. No further local steps will start.
        </p>
        {campaign.remoteStopRequired ? (
          <p>
            Remote stop required. This does not confirm Meta is paused or
            spending has stopped. Check the provider console.
          </p>
        ) : (
          <p>No provider request had been dispatched for this execution.</p>
        )}
      </section>
    );
  if (!owner) return null;
  if (
    !Number.isSafeInteger(campaign.intentGeneration) ||
    !campaign.intentGeneration ||
    campaign.cancellationState !== "none"
  )
    return (
      <p>
        Reload the current cancellation status before cancelling local work.
      </p>
    );
  async function cancel() {
    if (!acknowledged || busy) return;
    const captured = scope;
    const command =
      pending.current?.scope === captured
        ? pending.current
        : { scope: captured, key: crypto.randomUUID() };
    pending.current = command;
    setBusy(true);
    try {
      const result = await request<LocalAdvertisingCancellationResult>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaign.id)}/cancel`,
        {
          method: "POST",
          body: JSON.stringify({
            expectedRevision: campaign.revision,
            expectedIntentGeneration: campaign.intentGeneration,
            requestKey: command.key,
          }),
        },
      );
      if (live.current !== captured) return;
      if (
        result.campaignId !== campaign.id ||
        result.cancellationState !== "local_cancelled" ||
        result.remotePaused !== false
      )
        throw new Error("unexpected_local_cancellation_result");
      notify(
        result.remoteStop === "required"
          ? "Local cancellation recorded. Remote stop is still required."
          : "Local cancellation recorded.",
      );
      await onChanged();
    } catch (error) {
      if (
        live.current !== captured ||
        (error instanceof Error && error.name === "AbortError")
      )
        return;
      notify(
        "Cancellation outcome is uncertain. Reload its current status before retrying.",
      );
      await onChanged().catch(() => undefined);
    } finally {
      if (live.current === captured) setBusy(false);
    }
  }
  return (
    <section aria-label="Cancel local campaign work">
      <h4>Cancel local work</h4>
      <p>
        This is terminal for this campaign execution. Existing remote ads may
        continue; this does not pause Meta or release its spending.
      </p>
      <label>
        <input
          type="checkbox"
          checked={acknowledged}
          disabled={busy}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        I understand this cancels local work only for {campaign.name}.
      </label>
      <button
        type="button"
        disabled={!acknowledged || busy}
        onClick={() => void cancel()}
      >
        {busy ? "Recording cancellation…" : "Cancel local work"}
      </button>
    </section>
  );
}
