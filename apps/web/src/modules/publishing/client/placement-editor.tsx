"use client";
import { useAuth } from "@clerk/nextjs";
import { Temporal } from "@js-temporal/polyfill";
import { useCallback, useEffect, useRef, useState } from "react";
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
  state: z.literal("draft"),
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
const confirmationSchema = z.object({
  placementId: z.uuid(),
  revision: z.number().int().positive(),
  state: z.literal("scheduled"),
  scheduledAt: z.iso.datetime({ offset: true }),
  jobId: z.uuid(),
});
type Review = z.infer<typeof reviewSchema>;
export function PlacementEditor({
  placementId,
  onChanged,
  onCommandStart,
  onRead,
  observedPlacement,
}: {
  placementId: string;
  onChanged?: (draft?: {
    revision: number;
    scheduledAt: string;
    timeZone: string;
    chosenOffset: string;
  }) => void;
  onRead?: (
    value: Pick<
      PlacementEditorContext,
      "revision" | "state" | "scheduledAt" | "timeZone" | "chosenOffset"
    >,
  ) => void;
  onCommandStart?: (
    kind: "review" | "confirm" | "cancel",
  ) => (keepEditor?: boolean, recoverable?: boolean) => void;
  observedPlacement?: {
    placementId: string;
    revision: number;
    state: string;
  } | null;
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
    [initialConsent, setInitialConsent] = useState<Review | null>(null),
    [error, setError] = useState(""),
    [freshInstagramReview, setFreshInstagramReview] = useState(false),
    [busy, setBusy] = useState(""),
    [risk, setRisk] = useState<{
      digest: string;
      count: string;
      ack: boolean;
    } | null>(null);
  const keys = useRef(new Map<string, { intent: string; key: string }>());
  const commandLease = useRef<{
    scope: string;
    kind: "cancel" | "review" | "confirm";
    revision: number;
    state: string;
    context: PlacementEditorContext;
    uncertain: boolean;
    retainEditor: boolean;
    requestBody: string;
    confirmation?: Review;
    release: (keepEditor?: boolean, recoverable?: boolean) => void;
  } | null>(null);
  const [uncertainScope, setUncertainScope] = useState<string | null>(null);
  const recoveryKind =
    uncertainScope === scope ? commandLease.current?.kind : undefined;
  const recoveringCancellation = recoveryKind === "cancel";
  const recoveringConfirmation = recoveryKind === "confirm";
  const recoveringCommand = !!recoveryKind;
  const [invalidReviewScope, setInvalidReviewScope] = useState<string | null>(
    null,
  );
  useEffect(() => {
    live.current = scope;
    return () => {
      if (live.current === scope) live.current = "";
      const lease = commandLease.current;
      if (lease?.scope === scope) {
        commandLease.current = null;
        lease.release();
      }
    };
  }, [scope]);
  const consentValue = useRef<TikTokDirectConsent | undefined>(undefined);
  const reviewVersion = useRef(0);
  const context = loaded?.scope === scope ? loaded.value : null,
    currentReview = review?.scope === scope ? review.value : null,
    isOpen = opened === scope,
    protectedCommand =
      isOpen && (busy === "cancel" || busy === "confirm" || busy === "review");
  const savedApproval = context?.initialApproval;
  useEffect(() => {
    if (!isOpen || !savedApproval || !review || review.scope !== scope) return;
    const end = Math.min(
      Date.parse(savedApproval.expiresAt),
      Date.parse(review.value.snapshot.scheduledAt),
    );
    const id = setTimeout(
      () => setReview((active) => (active === review ? null : active)),
      Math.max(0, end - Date.now()),
    );
    return () => clearTimeout(id);
  }, [isOpen, review, savedApproval, scope]);
  const reviewConflicted =
    !!context &&
    (context.state === "draft" || context.state === "scheduled") &&
    !recoveringCommand &&
    !protectedCommand &&
    observedPlacement?.placementId === placementId &&
    (observedPlacement.revision > context.revision ||
      (observedPlacement.revision === context.revision &&
        observedPlacement.state !== context.state &&
        observedPlacement.state !== "draft"));
  useEffect(() => {
    if (!reviewConflicted) return;
    setReview(null);
    setInvalidReviewScope(scope);
    setError(
      (prior) =>
        prior ||
        "Placement changed. Reload current details before another review.",
    );
    // Retain the editor for a fresh read, even if the placement moved days.
  }, [reviewConflicted, scope]);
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
      reviewVersion.current++;
      // A submitted review may already have retired the scheduled job.
      // Invalidate approval without discarding the resulting draft.
      setConsent(value);
      setReview(null);
    },
    [],
  );
  async function load() {
    if (!authenticated || workspace.status !== "ready" || protectedCommand)
      return;
    const captured = scope,
      n = ++ordinal.current;
    setOpened(scope);
    setFreshInstagramReview(false);
    setBusy("load");
    setError("");
    setLoaded(null);
    setReview(null);
    setInitialConsent(null);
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
      const scheduled = Temporal.Instant.from(
        value.scheduledAt,
      ).toZonedDateTimeISO(value.timeZone);
      const initial = value.initialApproval;
      if (
        initial &&
        (value.mode !== "youtube_shorts" ||
          value.state !== "draft" ||
          value.audience !== "public" ||
          !value.canCancel ||
          value.canReschedule ||
          !value.media.assetVersion ||
          value.media.previewPath !==
            `/api/workspaces/${encodeURIComponent(value.workspaceId)}/creative/media/${encodeURIComponent(value.media.id)}/preview?version=${encodeURIComponent(value.media.assetVersion)}` ||
          !value.account.revision ||
          value.chosenOffset !== scheduled.offset ||
          (initial.campaignId === null) !== (initial.campaignVersion === null))
      ) {
        throw new Error(
          "The saved approval does not match this placement. Reload current details.",
        );
      }
      onRead?.({
        revision: value.revision,
        state: value.state,
        scheduledAt: value.scheduledAt,
        timeZone: value.timeZone,
        chosenOffset: value.chosenOffset,
      });
      setLoaded({ scope: captured, value });
      if (
        initial &&
        Date.parse(initial.expiresAt) > Date.now() &&
        Date.parse(value.scheduledAt) > Date.now()
      ) {
        setReview({
          scope: captured,
          value: {
            state: "draft",
            placementId,
            revision: value.revision,
            digest: initial.digest,
            expiresAt: initial.expiresAt,
            accountLabel: value.account.label,
            snapshot: {
              scheduledAt: value.scheduledAt,
              timeZone: value.timeZone,
              chosenOffset: value.chosenOffset,
              caption: value.caption,
              disclosures: value.disclosures,
            },
          },
        });
      }
      setInvalidReviewScope(null);
      const lease = commandLease.current;
      if (
        lease?.scope === captured &&
        lease.uncertain &&
        lease.kind === "cancel" &&
        value.revision >= lease.revision &&
        (value.state === "cancelled" ||
          value.revision > lease.revision ||
          value.state !== lease.state)
      ) {
        commandLease.current = null;
        setUncertainScope(null);
        onChanged?.();
        lease.release();
      }
      setForm({
        localDateTime: scheduled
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
    reviewVersion.current++;
    setForm({ ...form, ...next, offset: next.offset ?? "" });
    setReview(null);
    setRisk(null);
  }
  async function command(kind: "cancel" | "review" | "confirm") {
    const recovery =
      commandLease.current?.scope === scope &&
      commandLease.current.uncertain &&
      commandLease.current.kind === kind
        ? commandLease.current
        : null;
    const commandContext = recovery?.context ?? context;
    if (
      !commandContext ||
      (!recovery && (invalidReviewScope === scope || reviewConflicted)) ||
      busy ||
      !authenticated ||
      (commandLease.current?.scope === scope &&
        ((!commandLease.current.uncertain &&
          !commandLease.current.retainEditor) ||
          (commandLease.current.uncertain &&
            kind !== commandLease.current.kind)))
    )
      return;
    let lease: typeof commandLease.current = null;
    let submitted = false;
    const captured = scope,
      n = ++ordinal.current,
      versionAtStart = reviewVersion.current,
      valid = () =>
        live.current === captured &&
        ordinal.current === n &&
        api.isCurrent?.() !== false;
    setBusy(kind);
    setError("");
    try {
      let path: string, body: Record<string, unknown>;
      if (kind === "cancel") {
        if (!commandContext.canCancel) return;
        setInitialConsent(null);
        path = "cancel";
        if (
          commandContext.state !== "draft" &&
          commandContext.state !== "scheduled"
        )
          throw new Error(
            "Placement details changed. Reload them before cancelling.",
          );
        body = {
          placementId,
          expectedRevision: commandContext.revision,
          expectedState: commandContext.state,
        };
      } else if (kind === "review") {
        if (
          !commandContext.canReschedule ||
          !offset ||
          timeError ||
          !matches() ||
          (commandContext.mode === "tiktok_direct" && !consent)
        )
          return;
        path = "reschedule/review";
        body = {
          placementId,
          expectedRevision: commandContext.revision,
          localDateTime: form.localDateTime,
          timeZone: form.timeZone,
          chosenOffset: offset,
          ...(consent ? { tiktokDirectConsent: consent } : {}),
          ...(commandContext.mode === "instagram_reels" &&
          commandContext.instagramReview &&
          commandContext.account.revision
            ? {
                instagramReview: {
                  ...commandContext.instagramReview,
                  expectedAccountRevision: commandContext.account.revision,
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
        const confirmation = recovery?.confirmation ?? currentReview;
        if (!recovery && commandContext.initialApproval) {
          if (!confirmation || initialConsent !== confirmation || !valid())
            return;
          if (
            Date.parse(confirmation.expiresAt) <= Date.now() ||
            Date.parse(confirmation.snapshot.scheduledAt) <= Date.now()
          ) {
            setReview(null);
            throw new Error(
              "The saved review or publishing time has expired. Cancel this draft and request a fresh review.",
            );
          }
        }
        if (
          !confirmation ||
          (!recovery &&
            ((commandContext.mode === "tiktok_direct" &&
              !consentValue.current) ||
              reviewConflicted ||
              invalidReviewScope === scope ||
              Date.parse(confirmation.expiresAt) <= Date.now()))
        ) {
          if (commandContext.mode === "instagram_reels")
            setFreshInstagramReview(true);
          throw new Error(
            "This review expired. Review the current details again.",
          );
        }
        path = "confirm";
        body = {
          placementId,
          expectedRevision: confirmation.revision,
          reviewDigest: confirmation.digest,
        };
      }
      const requestBody =
        recovery?.requestBody ??
        JSON.stringify({ ...body, requestKey: requestKey(kind, body) });
      lease = commandLease.current;
      if (!lease || lease.scope !== scope || lease.retainEditor) {
        const previousLease = lease;
        lease = {
          scope,
          kind,
          revision: commandContext.revision,
          state: commandContext.state,
          context: commandContext,
          uncertain: false,
          retainEditor: false,
          requestBody,
          confirmation:
            recovery?.confirmation ??
            (kind === "confirm" ? (currentReview ?? undefined) : undefined),
          release: onCommandStart?.(kind) ?? (() => {}),
        };
        commandLease.current = lease;
        previousLease?.release();
      }
      lease.uncertain = false;
      submitted = true;
      const result = await api.request(
        `/api/publishing/workspaces/:workspaceId/placements/${path}`,
        {
          method: "POST",
          body: requestBody,
        },
      );
      if (!valid()) return;
      if (kind === "review") {
        const next = reviewSchema.parse(result);
        if (
          next.placementId !== placementId ||
          next.revision !== commandContext.revision + 1 ||
          next.snapshot.timeZone !== form.timeZone ||
          next.snapshot.chosenOffset !== offset ||
          !choices.some(
            (choice) =>
              choice.offset === offset &&
              Temporal.Instant.compare(
                choice.instant,
                next.snapshot.scheduledAt,
              ) === 0,
          )
        )
          throw new Error("The review changed. Reload placement details.");
        setLoaded({
          scope,
          value: {
            ...commandContext,
            revision: next.revision,
            state: "draft",
            scheduledAt: next.snapshot.scheduledAt,
            timeZone: next.snapshot.timeZone,
            chosenOffset: next.snapshot.chosenOffset,
          },
        });
        const current =
          versionAtStart === reviewVersion.current &&
          Date.parse(next.expiresAt) > Date.now();
        setReview(current ? { scope, value: next } : null);
        setInvalidReviewScope(null);
        setRisk(null);
        if (!current) {
          if (commandContext.mode === "instagram_reels")
            setFreshInstagramReview(true);
          setError(
            "Saved as an unconfirmed draft. Review the current details again before publishing.",
          );
        }
        onChanged?.({
          revision: next.revision,
          scheduledAt: next.snapshot.scheduledAt,
          timeZone: next.snapshot.timeZone,
          chosenOffset: next.snapshot.chosenOffset,
        });
        // Keep the issued review digest in this editor through sibling reads.
        // Its completed write no longer blocks the calendar readback.
        lease.retainEditor = true;
        lease.release(true);
      } else {
        if (
          kind === "cancel" &&
          !matchesPlacementCancellation(
            result,
            placementId,
            commandContext.revision,
          )
        )
          throw new Error(
            "Cancellation could not be verified. Reload the saved placement or retry.",
          );
        if (kind === "confirm") {
          const confirmed = confirmationSchema.safeParse(result);
          const original = lease.confirmation;
          if (
            !confirmed.success ||
            !original ||
            confirmed.data.placementId !== placementId ||
            confirmed.data.revision !== original.revision ||
            Temporal.Instant.compare(
              confirmed.data.scheduledAt,
              original.snapshot.scheduledAt,
            ) !== 0
          )
            throw new Error(
              "Confirmation could not be verified. Retry the saved confirmation or reload current placement details.",
            );
        }
        setOpened("");
        setLoaded(null);
        setReview(null);
        onChanged?.();
      }
    } catch (cause) {
      if (valid()) {
        const status =
          cause && typeof cause === "object" && "status" in cause
            ? Number(cause.status)
            : 0;
        if (
          lease &&
          submitted &&
          (kind === "cancel" || kind === "confirm") &&
          !(status >= 400 && status < 500 && status !== 408)
        ) {
          lease.uncertain = true;
          setUncertainScope(scope);
        }
        if (
          lease &&
          submitted &&
          kind === "cancel" &&
          (lease.context.initialApproval || context?.initialApproval) &&
          !lease.uncertain
        ) {
          setReview(null);
          setInvalidReviewScope(scope);
        }
        if (lease && submitted && kind === "confirm") {
          lease.retainEditor = true;
          if (!lease.uncertain) {
            setUncertainScope(null);
            if (lease.context.initialApproval) {
              setInitialConsent(null);
              setReview(null);
              setInvalidReviewScope(scope);
            }
          }
          lease.release(true, lease.uncertain);
        }
        const fields =
          cause && typeof cause === "object" && "fields" in cause
            ? (cause.fields as Record<string, string> | undefined)
            : undefined;
        if (
          lease &&
          submitted &&
          kind === "review" &&
          !(
            status >= 400 &&
            status < 500 &&
            status !== 408 &&
            status !== 409
          ) &&
          !fields?.duplicateRisk &&
          !fields?.instagramReview
        ) {
          setReview(null);
          setInvalidReviewScope(scope);
          setError(
            "The reschedule could not be verified. Reload the saved placement before another action.",
          );
          lease.retainEditor = true;
          onChanged?.();
          lease.release(true);
          return;
        }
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
      if (
        lease &&
        !lease.uncertain &&
        !lease.retainEditor &&
        commandLease.current === lease
      ) {
        commandLease.current = null;
        setUncertainScope(null);
        lease.release();
      }
      if (valid()) setBusy("");
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => void load()}
        disabled={
          workspace.status !== "ready" || !authenticated || protectedCommand
        }
      >
        Manage schedule
      </button>
      {isOpen && (
        <section aria-label="Manage saved placement">
          <button
            type="button"
            disabled={protectedCommand}
            onClick={() => {
              ordinal.current++;
              const retained = commandLease.current;
              if (
                retained?.scope === scope &&
                retained.retainEditor &&
                !retained.uncertain
              ) {
                commandLease.current = null;
                retained.release();
              }
              setOpened("");
              setBusy("");
            }}
          >
            Close schedule editor
          </button>
          {busy === "load" && <p role="status">Loading saved placement…</p>}
          {recoveringCancellation && (
            <section aria-label="Saved cancellation recovery">
              <p role="status">
                The cancellation response is uncertain. Retry the saved
                cancellation or reload current placement details. Its exact
                retry remains available after closing and reopening this editor.
              </p>
              {context && !context.canCancel && (
                <p>
                  The current placement is read-only. Retry checks the original
                  cancellation command. Its earlier outcome remains uncertain.
                </p>
              )}
              <button
                type="button"
                disabled={
                  Boolean(busy) ||
                  !authenticated ||
                  workspace.status !== "ready"
                }
                onClick={() => void command("cancel")}
              >
                Retry saved cancellation
              </button>
            </section>
          )}
          {recoveringConfirmation && (
            <section aria-label="Saved confirmation recovery">
              <p>
                The original confirmation outcome is uncertain. Retry the saved
                command or reload current placement details.
              </p>
              <p>
                Original review revision{" "}
                {commandLease.current?.confirmation?.revision}.
              </p>
              <button
                type="button"
                disabled={
                  Boolean(busy) ||
                  !authenticated ||
                  workspace.status !== "ready"
                }
                onClick={() => void command("confirm")}
              >
                Retry saved confirmation
              </button>
            </section>
          )}
          {context && (
            <>
              <p>
                {context.account.label} · {context.mode.replaceAll("_", " ")} ·{" "}
                {context.state.replaceAll("_", " ")}
              </p>
              <p style={{ whiteSpace: "pre-wrap" }}>{context.caption}</p>
              <p>
                Audience: {context.audience}. Labels:{" "}
                {context.disclosures
                  .map((value) =>
                    value === "synthetic_media"
                      ? "AI-generated media"
                      : value === "paid_product_placement"
                        ? "Paid product placement"
                        : value,
                  )
                  .join(", ") || "None"}
                .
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
              {savedApproval &&
                !recoveringCommand &&
                invalidReviewScope === scope && (
                  <p>
                    Choose Manage schedule to reload before approving or
                    cancelling this review.
                  </p>
                )}
              {savedApproval &&
                !recoveringCommand &&
                !reviewConflicted &&
                invalidReviewScope !== scope &&
                (currentReview ? (
                  <section aria-label="Saved YouTube review">
                    <h3>Review this public YouTube Short</h3>
                    <p>
                      Only this destination will be scheduled. Other drafts stay
                      separate.
                    </p>
                    <p>Title · {context.caption.split("\n")[0]}</p>
                    <p>
                      Channel · {context.account.label} ({context.account.id})
                    </p>
                    <p>
                      Video · {context.media.id}, version{" "}
                      {context.media.assetVersion},{" "}
                      {savedApproval.mediaContentType},{" "}
                      {savedApproval.mediaBytes} bytes
                    </p>
                    <p>
                      {savedApproval.madeForKids
                        ? "Made for kids"
                        : "Not made for kids"}{" "}
                      ·{" "}
                      {savedApproval.notifySubscribers
                        ? "Subscriber notifications enabled"
                        : "Subscriber notifications disabled"}
                    </p>
                    <p>
                      Local publishing time ·{" "}
                      {Temporal.Instant.from(context.scheduledAt)
                        .toZonedDateTimeISO(context.timeZone)
                        .toPlainDateTime()
                        .toString({ smallestUnit: "second" })}{" "}
                      ({context.timeZone}, UTC{context.chosenOffset}). Exact
                      instant · {context.scheduledAt}
                    </p>
                    <p>
                      {savedApproval.campaignId
                        ? `Campaign ${savedApproval.campaignId}, revision ${savedApproval.campaignVersion}`
                        : "No campaign"}
                    </p>
                    {savedApproval.duplicateRiskCount > 0 && (
                      <p role="alert">
                        There{" "}
                        {savedApproval.duplicateRiskCount === 1
                          ? "is 1 open delivery"
                          : `${savedApproval.duplicateRiskCount} open deliveries`}{" "}
                        for this video and account. Publishing again can create
                        duplicate posts.
                      </p>
                    )}
                    <p>Review expires at {savedApproval.expiresAt}.</p>
                    <label>
                      <input
                        type="checkbox"
                        disabled={Boolean(busy)}
                        checked={initialConsent === currentReview}
                        onChange={(event) =>
                          setInitialConsent(
                            event.target.checked ? currentReview : null,
                          )
                        }
                      />
                      I approve this one public YouTube post with the saved
                      caption, labels and time
                      {savedApproval.duplicateRiskCount > 0
                        ? " and acknowledge the duplicate delivery risk"
                        : ""}
                      .
                    </label>
                    <button
                      type="button"
                      disabled={
                        Boolean(busy) || initialConsent !== currentReview
                      }
                      onClick={() => void command("confirm")}
                    >
                      Approve this YouTube schedule
                    </button>
                  </section>
                ) : (
                  <p>
                    The saved review or publishing time has expired. Cancel this
                    draft and request a fresh review.
                  </p>
                ))}
              {context.canCancel && (
                <button
                  type="button"
                  disabled={
                    Boolean(busy) ||
                    recoveringConfirmation ||
                    reviewConflicted ||
                    invalidReviewScope === scope
                  }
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
                <fieldset
                  disabled={
                    Boolean(busy) ||
                    recoveringCommand ||
                    invalidReviewScope === scope
                  }
                >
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
                          reviewVersion.current++;
                          setReview(null);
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
                      invalidReviewScope === scope ||
                      reviewConflicted ||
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
                  {currentReview &&
                    !reviewConflicted &&
                    invalidReviewScope !== scope &&
                    !recoveringConfirmation && (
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
