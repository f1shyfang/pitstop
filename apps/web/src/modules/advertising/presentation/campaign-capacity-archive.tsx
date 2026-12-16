"use client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import type { AdvertisingCampaignCapacityAction } from "../infrastructure/pilot-campaign-actions";

type Intent = Readonly<{ key: string; body: string; freshAllowed: boolean }>;
const resultSchema = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  lifecycle: z.literal("archived"),
});
export function CampaignCapacityArchive({
  campaignId,
  identityKey,
  scopeKey,
  disabled,
  action,
  onArchived,
  onReload,
  onStatus,
}: {
  campaignId: string;
  identityKey: string;
  scopeKey: string;
  disabled: boolean;
  action?: AdvertisingCampaignCapacityAction;
  onArchived: () => void | Promise<void>;
  onReload: () => void | boolean | Promise<void> | Promise<boolean>;
  onStatus: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const intents = useRef(new Map<string, Intent>());
  const epoch = useRef({ scopeKey, identityKey, request, value: 0 });
  if (
    epoch.current.scopeKey !== scopeKey ||
    epoch.current.identityKey !== identityKey ||
    epoch.current.request !== request
  )
    epoch.current = {
      scopeKey,
      identityKey,
      request,
      value: epoch.current.value + 1,
    };
  const mounted = useRef(true),
    running = useRef<{ epoch: number } | null>(null);
  const [busyEpoch, setBusyEpoch] = useState<number | null>(null);
  const [, refresh] = useState(0);
  const [needsView, setNeedsView] = useState<string | null>(null);
  const retained = intents.current.get(identityKey),
    busy = busyEpoch === epoch.current.value;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current.value++;
    };
  }, []);
  async function archive() {
    if (
      disabled ||
      running.current?.epoch === epoch.current.value ||
      (!retained && (!action?.canArchive || needsView === scopeKey))
    )
      return;
    const frame = epoch.current,
      frameValue = frame.value;
    const valid = () =>
      mounted.current && epoch.current === frame && frame.value === frameValue;
    const original =
      retained ??
      (action?.canArchive
        ? Object.freeze({
            key: crypto.randomUUID(),
            body: JSON.stringify({
              expectedRevision: action.expectedRevision,
              expectedIntentGeneration: action.expectedIntentGeneration,
            }),
            freshAllowed: false,
          })
        : undefined);
    if (!original) return;
    intents.current.set(identityKey, original);
    refresh((value) => value + 1);
    const invocation = { epoch: frameValue };
    running.current = invocation;
    setBusyEpoch(frameValue);
    let archived = false;
    try {
      const response = await frame.request<unknown>(
        `/api/advertising/:workspaceId/campaigns/${encodeURIComponent(campaignId)}`,
        {
          method: "DELETE",
          headers: { "Idempotency-Key": original.key },
          body: original.body,
        },
      );
      const parsed = resultSchema.safeParse(response);
      if (!parsed.success || parsed.data.id !== campaignId)
        throw new Error("unverified_response");
      if (!valid()) return;
      intents.current.delete(identityKey);
      refresh((value) => value + 1);
      archived = true;
      onStatus(
        "The local campaign was archived and its verified slot released.",
      );
    } catch (error) {
      if (!valid()) return;
      const freshAllowed =
        error instanceof ApiError &&
        error.code === "CONFLICT" &&
        error.status === 409 &&
        error.fields?.adsCampaignArchive === "fresh_review_required";
      intents.current.set(
        identityKey,
        Object.freeze({ ...original, freshAllowed }),
      );
      refresh((value) => value + 1);
      onStatus(
        error instanceof ApiError
          ? `${error.message} Keep the original archive request for retry.`
          : "The archive response could not be verified. Retry the original archive request.",
      );
    } finally {
      if (running.current === invocation) running.current = null;
      if (valid()) setBusyEpoch(null);
    }
    if (archived && valid()) {
      try {
        await onArchived();
      } catch {
        if (valid())
          onStatus(
            "The campaign was archived, but its view could not be refreshed. Reload the campaign list.",
          );
      }
    }
  }
  async function reviewAgain() {
    if (disabled || busy || !retained?.freshAllowed) return;
    const frame = epoch.current,
      frameValue = frame.value;
    const valid = () =>
      mounted.current && epoch.current === frame && frame.value === frameValue;
    intents.current.delete(identityKey);
    refresh((value) => value + 1);
    onStatus(
      "The prior archive did not commit. Refresh the campaign before another deliberate archive.",
    );
    setNeedsView(scopeKey);
    try {
      if ((await onReload()) === false) throw new Error("unverified_view");
    } catch {
      if (valid())
        onStatus(
          "The current archive view could not be verified. Reload it before another archive.",
        );
    }
  }
  const message = action?.canArchive
    ? "Archive this local campaign and release its verified campaign slot."
    : action?.reason === "owner_required"
      ? "The current workspace owner can archive campaigns."
      : action?.reason === "archived"
        ? "This campaign is archived."
        : action?.reason === "original_effect_unavailable"
          ? "Original effects cannot yet be proved safe for archive."
          : "Verified campaign capacity is currently unavailable.";
  return (
    <section aria-label="Campaign capacity lifecycle">
      <p>{message}</p>
      <button
        type="button"
        disabled={
          disabled ||
          busy ||
          (!retained && (!action?.canArchive || needsView === scopeKey))
        }
        onClick={() => {
          void archive();
        }}
      >
        {busy
          ? "Archiving…"
          : retained
            ? "Retry original archive"
            : "Archive local campaign"}
      </button>
      {retained?.freshAllowed && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => {
            void reviewAgain();
          }}
        >
          Refresh archive review
        </button>
      )}
    </section>
  );
}
