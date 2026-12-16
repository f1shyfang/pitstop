"use client";
import { useAuth } from "@clerk/nextjs";
import { Temporal } from "@js-temporal/polyfill";
import { useCallback, useRef, useState } from "react";
import { z } from "zod";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import {
  type PlacementEditorContext,
  placementEditorContextSchema,
} from "../application/placement-editor-contract";
import type { TikTokDirectConsent } from "../application/tiktok-publication-contract";
import { possibleLocalInstants } from "../domain/time";
import { matchesPlacementCancellation } from "../scheduling-contracts";
import { TikTokDirectReview } from "./tiktok-direct-review";

const reviewSchema = z.object({
  placementId: z.uuid(),
  revision: z.number().int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  expiresAt: z.iso.datetime({ offset: true }),
  accountLabel: z.string(),
  snapshot: z.object({
    scheduledAt: z.iso.datetime({ offset: true }),
    timeZone: z.string(),
    chosenOffset: z.string(),
    caption: z.string(),
    disclosures: z.array(z.string()),
  }),
});
type Review = z.infer<typeof reviewSchema>;
export function PlacementEditor({
  placementId,
  onChanged,
}: {
  placementId: string;
  onChanged?: () => void;
}) {
  const auth = useAuth();
  const authenticated = Boolean(
    auth.isLoaded && auth.isSignedIn && auth.sessionId,
  );
  const workspace = useWorkspace(),
    api = useWorkspaceApi(),
    scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${placementId}:${auth.sessionId ?? ""}:${authenticated}`,
    live = useRef(scope),
    ordinal = useRef(0);
  live.current = scope;
  const [opened, setOpened] = useState(""),
    [loaded, setLoaded] = useState<{
      scope: string;
      value: PlacementEditorContext;
    } | null>(null),
    [form, setForm] = useState({
      localDateTime: "",
      timeZone: "UTC",
      offset: "",
    }),
    [consent, setConsent] = useState<TikTokDirectConsent>(),
    [review, setReview] = useState<{ scope: string; value: Review } | null>(
      null,
    ),
    [error, setError] = useState(""),
    [freshInstagramReview, setFreshInstagramReview] = useState(false),
    [busy, setBusy] = useState(""),
    [risk, setRisk] = useState<{
      digest: string;
      count: string;
      ack: boolean;
    } | null>(null);
  const keys = useRef(new Map<string, { intent: string; key: string }>());
  const consentValue = useRef<TikTokDirectConsent | undefined>(undefined);
  const consentVersion = useRef(0);
  const context = loaded?.scope === scope ? loaded.value : null,
    currentReview = review?.scope === scope ? review.value : null,
    isOpen = opened === scope,
    cancelling = isOpen && busy === "cancel";
  const requestKey = (kind: string, intent: unknown) => {
    const encoded = JSON.stringify({ scope, intent }),
      prior = keys.current.get(kind);
    if (prior?.intent === encoded) return prior.key;
    const key = crypto.randomUUID();
    keys.current.set(kind, { intent: encoded, key });
    return key;
  };
  const acceptConsent = useCallback(
    (value: TikTokDirectConsent | undefined) => {
      const prior = consentValue.current;
      if (
        prior === value ||
        (prior &&
          value &&
          Object.keys(prior).length === Object.keys(value).length &&
          Object.entries(prior).every(
            ([key, item]) => value[key as keyof TikTokDirectConsent] === item,
          ))
      )
        return;
      consentValue.current = value;
      consentVersion.current++;
      // Consent changes invalidate authorization-dependent responses. A local
      // cancellation remains bound to its placement, state and revision.
      setBusy((kind) => (kind === "review" || kind === "confirm" ? "" : kind));
      setConsent(value);
      setReview(null);
    },
    [],
  );
  async function load() {
    if (!authenticated || workspace.status !== "ready" || cancelling) return;
    const captured = scope,
      n = ++ordinal.current;
    setOpened(scope);
    setFreshInstagramReview(false);
    setBusy("load");
    setError("");
    setLoaded(null);
    setReview(null);
    consentValue.current = undefined;
    setConsent(undefined);
    setRisk(null);
    // A lost cancellation can be retried after reopening the same placement.
    // requestKey binds the key to the scope, state and revision.
    keys.current.delete("confirm");
    keys.current.delete("review");
    try {
      const value = placementEditorContextSchema.parse(
        await api.request(
          `/api/publishing/workspaces/:workspaceId/placements/${placementId}/editor`,
        ),
      );
      if (
        live.current !== captured ||
        ordinal.current !== n ||
        api.isCurrent?.() === false
      )
        return;
      if (
        value.placementId !== placementId ||
        value.workspaceId !== workspace.id
      )
        throw new Error("Placement details changed. Reload them.");
      setLoaded({ scope: captured, value });
      setForm({
        localDateTime: Temporal.Instant.from(value.scheduledAt)
          .toZonedDateTimeISO(value.timeZone)
          .toPlainDateTime()
          .toString({ smallestUnit: "minute" }),
        timeZone: value.timeZone,
        offset: "",
      });
    } catch (cause) {
      if (live.current === captured && ordinal.current === n)
        setError(
          cause instanceof Error
            ? cause.message
            : "Placement details are unavailable.",
        );
    } finally {
      if (live.current === captured && ordinal.current === n) setBusy("");
    }
  }
  const matches = () =>
    !context?.tiktokChoices ||
    Boolean(
      consent &&
        Object.entries(context.tiktokChoices).every(
          ([key, value]) => consent[key as keyof TikTokDirectConsent] === value,
        ),
    );
  let choices: ReturnType<typeof possibleLocalInstants> = [],
    timeError = "";
  try {
    if (form.localDateTime)
      choices = possibleLocalInstants(form.localDateTime, form.timeZone);
  } catch (cause) {
    timeError =
      cause instanceof Error
        ? cause.message
        : "Choose a valid publishing time.";
  }
  const offset = choices.length === 1 ? choices[0]?.offset : form.offset;
  function change(next: Partial<typeof form>) {
    ordinal.current++;
    setBusy("");
    setForm({ ...form, ...next, offset: next.offset ?? "" });
    setReview(null);
    setRisk(null);
  }
  async function command(kind: "cancel" | "review" | "confirm") {
    if (!context || busy || !authenticated) return;
    const captured = scope,
      n = ++ordinal.current,
      consentAtStart = consentVersion.current,
      valid = () =>
        live.current === captured &&
        ordinal.current === n &&
        (kind === "cancel" || consentVersion.current === consentAtStart) &&
        api.isCurrent?.() !== false;
    setBusy(kind);
    setError("");
    try {
      let path: string, body: Record<string, unknown>;
      if (kind === "cancel") {
        if (!context.canCancel) return;
        path = "cancel";
        if (context.state !== "draft" && context.state !== "scheduled")
          throw new Error(
            "Placement details changed. Reload them before cancelling.",
          );
        body = {
          placementId,
          expectedRevision: context.revision,
          expectedState: context.state,
        };
      } else if (kind === "review") {
        if (
          !context.canReschedule ||
          !offset ||
          timeError ||
          !matches() ||
          (context.mode === "tiktok_direct" && !consent)
        )
          return;
        path = "reschedule/review";
        body = {
          placementId,
          expectedRevision: context.revision,
          localDateTime: form.localDateTime,
          timeZone: form.timeZone,
          chosenOffset: offset,
          ...(consent ? { tiktokDirectConsent: consent } : {}),
          ...(context.mode === "instagram_reels" &&
          context.instagramReview &&
          context.account.revision
            ? {
                instagramReview: {
                  ...context.instagramReview,
                  expectedAccountRevision: context.account.revision,
                },
              }
            : {}),
          ...(risk?.ack
            ? {
                duplicateRiskAcknowledgement: {
                  warningDigest: risk.digest,
                  acknowledged: true,
                },
              }
            : {}),
        };
      } else {
        if (
          !currentReview ||
          Date.parse(currentReview.expiresAt) <= Date.now()
        ) {
          if (context.mode === "instagram_reels") setFreshInstagramReview(true);
          throw new Error(
            "This review expired. Review the current details again.",
          );
        }
        path = "confirm";
        body = {
          placementId,
          expectedRevision: currentReview.revision,
          reviewDigest: currentReview.digest,
        };
      }
      const result = await api.request(
        `/api/publishing/workspaces/:workspaceId/placements/${path}`,
        {
          method: "POST",
          body: JSON.stringify({ ...body, requestKey: requestKey(kind, body) }),
        },
      );
      if (!valid()) return;
      if (kind === "review") {
        const next = reviewSchema.parse(result);
        if (
          next.placementId !== placementId ||
          next.revision <= context.revision
        )
          throw new Error("The review changed. Reload placement details.");
        setLoaded({
          scope,
          value: {
            ...context,
            revision: next.revision,
            state: "draft",
            scheduledAt: next.snapshot.scheduledAt,
            timeZone: next.snapshot.timeZone,
            chosenOffset: next.snapshot.chosenOffset,
          },
        });
        setReview({ scope, value: next });
      } else {
        if (
          kind === "cancel" &&
          !matchesPlacementCancellation(result, placementId, context.revision)
        )
          throw new Error(
            "Cancellation could not be verified. Reload the saved placement or retry.",
          );
        setOpened("");
        setLoaded(null);
        setReview(null);
        onChanged?.();
      }
    } catch (cause) {
      if (valid()) {
        const fields =
          cause && typeof cause === "object" && "fields" in cause
            ? (cause.fields as Record<string, string> | undefined)
            : undefined;
        if (fields?.instagramReview === "refresh_required")
          setFreshInstagramReview(true);
        if (fields?.duplicateRisk) {
          const count = Number(fields.duplicateRiskCount),
            digest = fields.duplicateRiskDigest;
          setReview(null);
          if (
            fields.duplicateRisk === "required" &&
            Number.isInteger(count) &&
            count >= 1 &&
            count <= 50 &&
            typeof digest === "string" &&
            /^[a-f0-9]{64}$/u.test(digest)
          )
            setRisk({ digest, count: String(count), ack: false });
          else setRisk(null);
        }
        setError(
          cause instanceof Error
            ? cause.message
            : "The command could not be completed. Reload placement details before retrying.",
        );
      }
    } finally {
      if (valid()) setBusy("");
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => void load()}
        disabled={workspace.status !== "ready" || !authenticated || cancelling}
      >
        Manage schedule
      </button>
      {isOpen && (
        <section aria-label="Manage saved placement">
          <button
            type="button"
            disabled={cancelling}
            onClick={() => {
              ordinal.current++;
              setOpened("");
              setBusy("");
            }}
          >
            Close schedule editor
          </button>
          {busy === "load" && <p role="status">Loading saved placement…</p>}
          {context && (
            <>
              <p>
                {context.account.label} · {context.mode.replaceAll("_", " ")} ·{" "}
                {context.state.replaceAll("_", " ")}
              </p>
              <p>{context.caption}</p>
              <p>
                Audience: {context.audience}. Labels:{" "}
                {context.disclosures.join(", ") || "None"}.
              </p>
              {context.media.previewPath && (
                // biome-ignore lint/a11y/useMediaCaption: The approved source has no separately authored caption track.
                <video
                  aria-label="Approved saved video"
                  controls
                  preload="metadata"
                  src={context.media.previewPath}
                />
              )}
              {context.reason && <p>{context.reason}</p>}
              {context.canCancel && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void command("cancel")}
                >
                  {context.state === "draft"
                    ? "Cancel unconfirmed review"
                    : "Cancel saved placement"}
                </button>
              )}
              {freshInstagramReview && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    keys.current.delete("review");
                    setReview(null);
                    setFreshInstagramReview(false);
                    setError("");
                  }}
                >
                  Start fresh Instagram review
                </button>
              )}
              {context.canReschedule && (
                <fieldset disabled={Boolean(busy)}>
                  <legend>New publishing review</legend>
                  <p>
                    Rescheduling preserves this video's caption, labels and
                    interactions. Review the current destination details before
                    confirming a new time.
                  </p>
                  {context.mode === "instagram_reels" &&
                    context.instagramReview && (
                      <p>
                        A fresh prerequisite review will use the original
                        approved caption hashtag{" "}
                        {context.instagramReview.selectedHashtag} and the
                        distinct copy approval. It will not insert a hashtag or
                        reuse an expired review receipt.
                      </p>
                    )}
                  {context.mode === "tiktok_direct" && (
                    <TikTokDirectReview
                      accountId={context.account.id}
                      accountRevision={context.account.revision ?? undefined}
                      durationMs={context.media.durationMs}
                      mediaKey={`${context.media.id}:${context.media.assetVersion}`}
                      onChange={acceptConsent}
                    />
                  )}
                  {consent && !matches() && (
                    <p role="alert">
                      Choose the original reviewed interactions and commercial
                      labels. To change those details, cancel this unused
                      placement and create a fresh placement.
                    </p>
                  )}
                  <label>
                    New local publishing time
                    <input
                      type="datetime-local"
                      value={form.localDateTime}
                      onChange={(event) =>
                        change({ localDateTime: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Publishing timezone
                    <input
                      value={form.timeZone}
                      onChange={(event) =>
                        change({ timeZone: event.target.value })
                      }
                    />
                  </label>
                  {timeError && <p role="alert">{timeError}</p>}
                  {choices.length > 1 && (
                    <label>
                      UTC offset
                      <select
                        aria-label="UTC offset"
                        value={form.offset}
                        onChange={(event) =>
                          change({ offset: event.target.value })
                        }
                      >
                        <option value="">Choose the repeated time</option>
                        {choices.map((choice) => (
                          <option key={choice.offset} value={choice.offset}>
                            {choice.offset}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {risk && (
                    <label>
                      <input
                        type="checkbox"
                        checked={risk.ack}
                        onChange={(event) => {
                          ordinal.current++;
                          setReview(null);
                          setBusy("");
                          setRisk({ ...risk, ack: event.target.checked });
                        }}
                      />
                      I understand that {risk.count} earlier deliveries may
                      still publish this video and a new review can duplicate
                      publication.
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={
                      Boolean(busy) ||
                      !offset ||
                      Boolean(timeError) ||
                      !matches() ||
                      (context.mode === "tiktok_direct" && !consent) ||
                      (Boolean(risk) && !risk?.ack)
                    }
                    onClick={() => void command("review")}
                  >
                    Review new publishing time
                  </button>
                  {currentReview && (
                    <section aria-label="Confirm rescheduled placement">
                      <p>
                        Publish to {currentReview.accountLabel} at{" "}
                        {currentReview.snapshot.scheduledAt} (
                        {currentReview.snapshot.timeZone},{" "}
                        {currentReview.snapshot.chosenOffset}).
                      </p>
                      <p>{currentReview.snapshot.caption}</p>
                      <p>
                        Labels:{" "}
                        {currentReview.snapshot.disclosures.join(", ") ||
                          "None"}
                        . Review expires at {currentReview.expiresAt}.
                      </p>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void command("confirm")}
                      >
                        Confirm new publishing time
                      </button>
                    </section>
                  )}
                </fieldset>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void load()}
          >
            Reload saved placement
          </button>
        </section>
      )}
    </>
  );
}
