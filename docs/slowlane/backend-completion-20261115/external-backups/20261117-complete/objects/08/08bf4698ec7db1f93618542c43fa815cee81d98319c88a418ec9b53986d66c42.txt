"use client";

import { Temporal } from "@js-temporal/polyfill";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Modal } from "@/components/fastlane/ui";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import type { PublishingMode } from "../contracts";
import type {
  PlacementConfirmResult,
  PlacementReviewRequest,
  PlacementReviewResult,
  SchedulingOptions,
} from "../scheduling-contracts";

type Props = {
  creativeVersionId: string;
  caption: string;
  onScheduled?: (result: PlacementConfirmResult) => void;
};

type FormState = {
  mediaId: string;
  accountId: string;
  mode: PublishingMode | "";
  campaignId: string;
  caption: string;
  publicAcknowledged: boolean;
  disclosures: string[];
  localDateTime: string;
  timeZone: string;
  chosenOffset: string;
};

const modes: PublishingMode[] = [
  "tiktok_direct",
  "tiktok_inbox",
  "instagram_reels",
  "youtube_shorts",
  "linkedin_video",
];
const labels: Record<PublishingMode, string> = {
  tiktok_direct: "TikTok · Direct",
  tiktok_inbox: "TikTok · Inbox",
  instagram_reels: "Instagram Reels",
  youtube_shorts: "YouTube Shorts",
  linkedin_video: "LinkedIn video",
};

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (globalThis.crypto?.getRandomValues) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = [...bytes]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The request could not be completed.";
}

function disclosureLabel(value: string) {
  return value === "synthetic_media" ? "AI-generated media" : value;
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String(error.code)
    : "";
}

function validFutureTime(
  local: string,
  timeZone: string,
  chosenOffset: string,
) {
  try {
    const plain = Temporal.PlainDateTime.from(local);
    const earlier = plain.toZonedDateTime(timeZone, {
      disambiguation: "earlier",
    });
    const later = plain.toZonedDateTime(timeZone, { disambiguation: "later" });
    const earlierMatches = earlier.toPlainDateTime().equals(plain);
    const laterMatches = later.toPlainDateTime().equals(plain);
    if (!earlierMatches && !laterMatches) return false;
    const candidates = [earlier, later].filter(
      (value, index, all) =>
        value.toPlainDateTime().equals(plain) &&
        (index === 0 || value.epochNanoseconds !== all[0]?.epochNanoseconds),
    );
    if (candidates.length > 1 && !chosenOffset) return false;
    const selected = chosenOffset
      ? candidates.find((candidate) => candidate.offset === chosenOffset)
      : candidates[0];
    return Boolean(
      selected &&
        Temporal.Instant.compare(selected.toInstant(), Temporal.Now.instant()) >
          0,
    );
  } catch {
    return false;
  }
}

export function SchedulePlacement({
  creativeVersionId,
  caption,
  onScheduled,
}: Props) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const workspaceId = workspace.id ?? "";
  const scopeKey = `${workspace.status}:${workspace.actorId ?? ""}:${workspaceId}:${workspace.generation}:${creativeVersionId}`;
  const liveScope = useRef(scopeKey);
  liveScope.current = scopeKey;
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<SchedulingOptions | null>(null);
  const [optionsState, setOptionsState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [error, setError] = useState("");
  const [form, setForm] = useState<FormState>(() => ({
    mediaId: "",
    accountId: "",
    mode: "",
    campaignId: "",
    caption,
    publicAcknowledged: false,
    disclosures: [],
    localDateTime: "",
    timeZone: "UTC",
    chosenOffset: "",
  }));
  const [review, setReview] = useState<PlacementReviewResult | null>(null);
  const [confirmed, setConfirmed] = useState<PlacementConfirmResult | null>(
    null,
  );
  const [busy, setBusy] = useState<"review" | "confirm" | "">("");
  const keys = useRef<{ scope: string; review: string; confirm: string }>({
    scope: scopeKey,
    review: uuid(),
    confirm: uuid(),
  });
  const requestOrdinal = useRef(0);

  const resetKeys = useCallback(() => {
    keys.current = { scope: scopeKey, review: uuid(), confirm: uuid() };
  }, [scopeKey]);
  const updateForm = useCallback(
    (changes: Partial<FormState>) => {
      setForm((current) => ({ ...current, ...changes }));
      setReview(null);
      setConfirmed(null);
      setError("");
      resetKeys();
    },
    [resetKeys],
  );

  useEffect(() => {
    requestOrdinal.current += 1;
    const ordinal = requestOrdinal.current;
    let active = true;
    if (!open)
      return () => {
        active = false;
      };
    setOptions(null);
    setReview(null);
    setConfirmed(null);
    setBusy("");
    setError("");
    setOptionsState("loading");
    setForm((current) => ({ ...current, caption }));
    if (keys.current.scope !== scopeKey)
      keys.current = { scope: scopeKey, review: uuid(), confirm: uuid() };
    const valid = () =>
      active &&
      ordinal === requestOrdinal.current &&
      liveScope.current === scopeKey;
    void api
      .request<SchedulingOptions>(
        `/api/publishing/workspaces/:workspaceId/placements/options?creativeVersionId=${encodeURIComponent(creativeVersionId)}`,
      )
      .then((result) => {
        if (!valid()) return;
        if (
          result.workspaceId !== workspaceId ||
          result.creativeVersionId !== creativeVersionId
        ) {
          setOptionsState("error");
          setError(
            "Scheduling options did not match the current workspace and creative variant. Reopen scheduling to try again.",
          );
          return;
        }
        setOptions(result);
        setOptionsState("ready");
        setForm((current) => ({
          ...current,
          mediaId:
            result.media.find((media) =>
              media.mime.toLowerCase().startsWith("video/"),
            )?.id ?? "",
          accountId:
            result.accounts.find(
              (account) =>
                account.status === "connected" &&
                account.capabilities.some((capability) => capability.available),
            )?.id ?? "",
          mode: "",
          campaignId: "",
          disclosures: [],
        }));
      })
      .catch((cause: unknown) => {
        if (!valid() || (cause instanceof Error && cause.name === "AbortError"))
          return;
        setOptionsState("error");
        setError(message(cause));
      });
    return () => {
      active = false;
    };
  }, [api, caption, creativeVersionId, open, scopeKey, workspaceId]);

  const selectedAccount = options?.accounts.find(
    (account) => account.id === form.accountId,
  );
  const eligibleModes = useMemo(
    () =>
      selectedAccount?.capabilities
        .filter((capability) => capability.available)
        .map((capability) => capability.mode) ?? [],
    [selectedAccount],
  );
  const eligibleMedia =
    options?.media.filter((media) =>
      media.mime.toLowerCase().startsWith("video/"),
    ) ?? [];
  const eligibleAccounts =
    options?.accounts.filter(
      (account) =>
        account.status === "connected" &&
        account.capabilities.some((capability) => capability.available),
    ) ?? [];
  const selectedMedia = eligibleMedia.find(
    (media) => media.id === form.mediaId,
  );
  const validTime = validFutureTime(
    form.localDateTime,
    form.timeZone,
    form.chosenOffset,
  );
  const incomplete =
    !form.mediaId ||
    !selectedMedia ||
    !form.accountId ||
    !form.mode ||
    !form.publicAcknowledged ||
    options?.mandatoryDisclosures.some(
      (disclosure) => !form.disclosures.includes(disclosure),
    ) ||
    !validTime;
  const reviewExpired = Boolean(
    review && Date.parse(review.expiresAt) <= Date.now(),
  );

  async function requestReview() {
    if (!options || !selectedMedia || incomplete || busy) return;
    const scope = scopeKey;
    const ordinal = ++requestOrdinal.current;
    const valid = () =>
      liveScope.current === scope &&
      ordinal === requestOrdinal.current &&
      api.isCurrent?.() !== false;
    setBusy("review");
    setError("");
    setReview(null);
    setConfirmed(null);
    const body: PlacementReviewRequest = {
      requestKey: keys.current.review,
      creativeVersionId,
      mediaId: form.mediaId,
      assetVersion: selectedMedia.assetVersion,
      campaignId: form.campaignId || null,
      accountId: form.accountId,
      mode: form.mode as PublishingMode,
      caption: form.caption,
      audience: form.mode === "tiktok_inbox" ? "inbox_user_choice" : "public",
      disclosures: [...form.disclosures],
      providerOptions: {},
      localDateTime: form.localDateTime,
      timeZone: form.timeZone,
      ...(form.chosenOffset ? { chosenOffset: form.chosenOffset } : {}),
    };
    try {
      const result = await api.request<PlacementReviewResult>(
        `/api/publishing/workspaces/:workspaceId/placements/review`,
        { method: "POST", body: JSON.stringify(body) },
      );
      if (valid()) {
        if (result.snapshot.creativeVersionId !== creativeVersionId) {
          setError(
            "The review response belongs to a different creative variant. Request a fresh review.",
          );
        } else {
          setReview(result);
        }
      }
    } catch (cause) {
      if (valid() && !(cause instanceof Error && cause.name === "AbortError"))
        setError(message(cause));
    } finally {
      if (valid()) setBusy("");
    }
  }

  async function confirmSchedule() {
    const expired = Boolean(
      review && Date.parse(review.expiresAt) <= Date.now(),
    );
    if (!review || expired || incomplete || busy || confirmed) {
      if (expired) {
        setReview(null);
        setError(
          "This review expired. Review the current details again before scheduling.",
        );
        resetKeys();
      }
      return;
    }
    const scope = scopeKey;
    const ordinal = ++requestOrdinal.current;
    const valid = () =>
      liveScope.current === scope &&
      ordinal === requestOrdinal.current &&
      api.isCurrent?.() !== false;
    setBusy("confirm");
    setError("");
    try {
      const result = await api.request<PlacementConfirmResult>(
        `/api/publishing/workspaces/:workspaceId/placements/confirm`,
        {
          method: "POST",
          body: JSON.stringify({
            requestKey: keys.current.confirm,
            placementId: review.placementId,
            expectedRevision: review.revision,
            reviewDigest: review.digest,
          }),
        },
      );
      if (valid()) {
        if (
          result.state === "scheduled" &&
          result.placementId === review.placementId
        ) {
          setConfirmed(result);
          onScheduled?.(result);
        } else {
          setError(
            "The scheduling response did not match the reviewed placement.",
          );
        }
      }
    } catch (cause) {
      if (valid() && !(cause instanceof Error && cause.name === "AbortError")) {
        const text = message(cause);
        setError(text);
        if (
          /stale|expired/i.test(text) ||
          /STALE|EXPIRED/.test(errorCode(cause).toUpperCase())
        ) {
          setReview(null);
          resetKeys();
        }
      }
    } finally {
      if (valid()) setBusy("");
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Schedule post</Button>
      {open && (
        <Modal
          title="Schedule post"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
          wide
        >
          {optionsState === "loading" && (
            <p role="status">Loading scheduling options…</p>
          )}
          {optionsState === "error" && <p role="alert">{error}</p>}
          {optionsState === "ready" && options && (
            <>
              {eligibleMedia.length === 0 && (
                <p role="status">
                  No eligible ready video is available for this creative
                  variant.
                </p>
              )}
              {eligibleAccounts.length === 0 && (
                <p role="status">
                  Connect an eligible publishing account before scheduling.
                </p>
              )}
              {eligibleMedia.length > 0 && (
                <fieldset disabled={Boolean(busy) || Boolean(confirmed)}>
                  <label>
                    Ready video
                    <select
                      aria-label="Ready video"
                      value={form.mediaId}
                      onChange={(event) =>
                        updateForm({ mediaId: event.target.value })
                      }
                    >
                      {eligibleMedia.map((media) => (
                        <option key={media.id} value={media.id}>
                          {media.mime} · {media.assetVersion}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Publishing account
                    <select
                      aria-label="Publishing account"
                      value={form.accountId}
                      onChange={(event) =>
                        updateForm({ accountId: event.target.value, mode: "" })
                      }
                    >
                      <option value="">Choose an account</option>
                      {eligibleAccounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.displayName}
                          {account.handle ? ` (${account.handle})` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Publishing mode
                    <select
                      aria-label="Publishing mode"
                      value={form.mode}
                      onChange={(event) =>
                        updateForm({
                          mode: event.target.value as PublishingMode,
                        })
                      }
                    >
                      <option value="">Choose a mode</option>
                      {modes
                        .filter((mode) => eligibleModes.includes(mode))
                        .map((mode) => (
                          <option key={mode} value={mode}>
                            {labels[mode]}
                          </option>
                        ))}
                    </select>
                  </label>
                  {options.campaigns.length > 0 && (
                    <label>
                      Approved campaign (optional)
                      <select
                        aria-label="Approved campaign (optional)"
                        value={form.campaignId}
                        onChange={(event) =>
                          updateForm({ campaignId: event.target.value })
                        }
                      >
                        <option value="">No campaign</option>
                        {options.campaigns.map((campaign) => (
                          <option key={campaign.id} value={campaign.id}>
                            {campaign.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Caption
                    <textarea
                      aria-label="Caption"
                      value={form.caption}
                      onChange={(event) =>
                        updateForm({ caption: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={form.publicAcknowledged}
                      onChange={(event) =>
                        updateForm({ publicAcknowledged: event.target.checked })
                      }
                    />{" "}
                    {form.mode === "tiktok_inbox"
                      ? "I understand the recipient chooses whether to publish this post publicly."
                      : "I understand this post will be public."}
                  </label>
                  {options.mandatoryDisclosures.map((disclosure) => (
                    <label key={disclosure}>
                      <input
                        type="checkbox"
                        checked={form.disclosures.includes(disclosure)}
                        onChange={(event) =>
                          updateForm({
                            disclosures: event.target.checked
                              ? [...form.disclosures, disclosure]
                              : form.disclosures.filter(
                                  (item) => item !== disclosure,
                                ),
                          })
                        }
                      />{" "}
                      {disclosureLabel(disclosure)}
                    </label>
                  ))}
                  <label>
                    Local date and time
                    <input
                      aria-label="Local date and time"
                      type="datetime-local"
                      value={form.localDateTime}
                      onChange={(event) =>
                        updateForm({ localDateTime: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    IANA time zone
                    <input
                      aria-label="IANA time zone"
                      value={form.timeZone}
                      onChange={(event) =>
                        updateForm({ timeZone: event.target.value })
                      }
                      placeholder="Australia/Sydney"
                    />
                  </label>
                  <label>
                    UTC offset for repeated local time (optional)
                    <input
                      aria-label="UTC offset for repeated local time (optional)"
                      value={form.chosenOffset}
                      onChange={(event) =>
                        updateForm({ chosenOffset: event.target.value })
                      }
                      placeholder="+11:00"
                    />
                  </label>
                  {form.localDateTime && !validTime && (
                    <p role="status">
                      Choose a future local time that exists in this IANA zone.
                      If the time repeats, enter its UTC offset.
                    </p>
                  )}
                </fieldset>
              )}
              {error && <p role="alert">{error}</p>}
              {review && (
                <section aria-label="Review snapshot">
                  <h3>Review snapshot</h3>
                  <dl>
                    <dt>Destination</dt>
                    <dd>
                      {review.accountLabel} · {labels[review.snapshot.mode]}
                    </dd>
                    <dt>Caption</dt>
                    <dd>{review.snapshot.caption}</dd>
                    <dt>Media</dt>
                    <dd>
                      {review.snapshot.mediaId} ·{" "}
                      {review.snapshot.assetVersion
                        ? `${review.snapshot.assetVersion} · `
                        : ""}
                      {review.snapshot.mediaContentType} ·{" "}
                      {review.snapshot.mediaBytes} bytes
                    </dd>
                    <dt>Scheduled time</dt>
                    <dd>
                      {review.snapshot.scheduledAt} ({review.snapshot.timeZone},{" "}
                      {review.snapshot.chosenOffset})
                    </dd>
                    <dt>Disclosures</dt>
                    <dd>
                      {review.snapshot.disclosures
                        .map(disclosureLabel)
                        .join(", ") || "None"}
                    </dd>
                    <dt>Campaign</dt>
                    <dd>
                      {review.snapshot.campaignId
                        ? (options.campaigns.find(
                            (item) => item.id === review.snapshot.campaignId,
                          )?.label ?? review.snapshot.campaignId)
                        : "None"}
                    </dd>
                  </dl>
                  {!confirmed && (
                    <Button
                      onClick={() => {
                        setReview(null);
                        setError("");
                        resetKeys();
                      }}
                      disabled={Boolean(busy)}
                    >
                      Request fresh review
                    </Button>
                  )}
                  {reviewExpired && (
                    <p role="alert">
                      This review expired. Request a fresh review before
                      scheduling.
                    </p>
                  )}
                  {!confirmed && (
                    <Button
                      onClick={() => void confirmSchedule()}
                      disabled={Boolean(busy) || reviewExpired || incomplete}
                    >
                      Approve and schedule
                    </Button>
                  )}
                </section>
              )}
              {!review && !confirmed && (
                <Button
                  onClick={() => void requestReview()}
                  disabled={Boolean(busy) || incomplete}
                >
                  {busy === "review" ? "Reviewing…" : "Review schedule"}
                </Button>
              )}
              {confirmed && (
                <section role="status">
                  <p>Scheduled for {confirmed.scheduledAt}.</p>
                  <Link href="/strategy/calendar">Open Calendar</Link>
                </section>
              )}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
