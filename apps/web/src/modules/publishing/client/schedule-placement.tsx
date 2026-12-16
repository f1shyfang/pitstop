"use client";

import { Temporal } from "@js-temporal/polyfill";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Modal } from "@/components/fastlane/ui";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import type { TikTokDirectConsent } from "../application/tiktok-publication-contract";
import type { PublishingMode } from "../contracts";
import type {
  PlacementBatchConfirmRequest,
  PlacementBatchConfirmResult,
  PlacementConfirmRequest,
  PlacementConfirmResult,
  PlacementReviewRequest,
  PlacementReviewResult,
  SchedulingOptions,
} from "../scheduling-contracts";
import {
  createInstagramCopyRequestIdentity,
  type InstagramCopyRequestIdentity,
  InstagramCopyReview,
} from "./instagram-copy-review";
import { PublicationDelivery } from "./publication-delivery";
import { TikTokDirectReview } from "./tiktok-direct-review";

type Props = {
  creativeVersionId: string;
  caption: string;
  onScheduled?: (result: PlacementConfirmResult) => void;
  onBatchScheduled?: (result: PlacementBatchConfirmResult) => void;
};

type FormState = {
  mediaId: string;
  accountId: string;
  mode: PublishingMode | "";
  campaignId: string;
  caption: string;
  publicAcknowledged: boolean;
  madeForKids: "" | "yes" | "no";
  notifySubscribers: boolean;
  disclosures: string[];
  localDateTime: string;
  timeZone: string;
  chosenOffset: string;
  instagramHashtag: string;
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
  onBatchScheduled,
}: Props) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const workspaceId = workspace.id ?? "";
  const scopeKey = `${workspace.status}:${workspace.actorId ?? ""}:${workspaceId}:${workspace.generation}:${creativeVersionId}`;
  const liveScope = useRef(scopeKey);
  liveScope.current = scopeKey;
  const [open, setOpen] = useState(false);
  const [loadedOptions, setLoadedOptions] = useState<{
    scope: string;
    value: SchedulingOptions;
  } | null>(null);
  const options =
    loadedOptions?.scope === scopeKey ? loadedOptions.value : null;
  const [optionsState, setOptionsState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [error, setError] = useState("");
  const [freshInstagramReview, setFreshInstagramReview] = useState(false);
  const [riskWarning, setRiskWarning] = useState<{
      scope: string;
      context: string;
      digest: string;
      count: number;
    } | null>(null),
    [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [form, setForm] = useState<FormState>(() => ({
    mediaId: "",
    accountId: "",
    mode: "",
    campaignId: "",
    caption,
    publicAcknowledged: false,
    madeForKids: "",
    notifySubscribers: true,
    disclosures: [],
    localDateTime: "",
    timeZone: "UTC",
    chosenOffset: "",
    instagramHashtag: "",
  }));
  const [tiktokConsent, setTikTokConsent] = useState<
    TikTokDirectConsent | undefined
  >();
  const [review, setReview] = useState<PlacementReviewResult | null>(null);
  const [confirmed, setConfirmed] = useState<PlacementConfirmResult | null>(
    null,
  );
  const [retainedReviews, setRetainedReviews] = useState<
    PlacementReviewResult[]
  >([]);
  const [batchMode, setBatchMode] = useState(false);
  const [addingDestination, setAddingDestination] = useState(false);
  const [batchConsent, setBatchConsent] = useState(false);
  const [batchReviewRejected, setBatchReviewRejected] = useState(false);
  const [batchCaption, setBatchCaption] = useState(caption);
  const [batchConfirmed, setBatchConfirmed] =
    useState<PlacementBatchConfirmResult | null>(null);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removalNotice, setRemovalNotice] = useState("");
  const reviewEditLocked = useRef(false);
  reviewEditLocked.current = batchMode && Boolean(review);
  const confirmCommand = useRef<{
    scope: string;
    body: string;
    reviews: PlacementReviewResult[];
    batch: boolean;
  } | null>(null);
  const [confirmationLocked, setConfirmationLocked] = useState(false);
  const operationFlight = useRef(false);
  const retainedState = useRef({
    scope: scopeKey,
    batchMode,
    caption: batchCaption,
  });
  retainedState.current = { scope: scopeKey, batchMode, caption: batchCaption };
  const allReviews = [...retainedReviews, ...(review ? [review] : [])];
  const sourceCaptionChanged =
    batchMode && !batchConfirmed && batchCaption !== caption;
  const anyReviewExpired = allReviews.some(
    (item) =>
      !Number.isFinite(Date.parse(item.expiresAt)) ||
      Date.parse(item.expiresAt) <= Date.now(),
  );
  const [busy, setBusy] = useState<"review" | "confirm" | "">("");
  const keys = useRef<{ scope: string; review: string; confirm: string }>({
    scope: scopeKey,
    review: uuid(),
    confirm: uuid(),
  });
  const requestOrdinal = useRef(0);
  const copyRequests = useRef(new Map<string, InstagramCopyRequestIdentity>());
  function copyRequestFor(source: { id: string; assetVersion: string }) {
    const key = `${scopeKey}:${source.id}:${source.assetVersion}`;
    let identity = copyRequests.current.get(key);
    if (!identity) {
      identity = createInstagramCopyRequestIdentity();
      copyRequests.current.set(key, identity);
    }
    return identity;
  }

  const resetKeys = useCallback(() => {
    keys.current = { scope: scopeKey, review: uuid(), confirm: uuid() };
  }, [scopeKey]);
  const updateForm = useCallback(
    (changes: Partial<FormState>) => {
      if (
        confirmCommand.current?.scope === scopeKey ||
        reviewEditLocked.current
      )
        return;
      setBatchConsent(false);
      if (
        changes.mediaId !== undefined ||
        changes.accountId !== undefined ||
        changes.mode !== undefined
      ) {
        setRiskWarning(null);
        setRiskAcknowledged(false);
        setTikTokConsent(undefined);
      }
      setForm((current) => ({ ...current, ...changes }));
      setReview(null);
      setConfirmed(null);
      setError("");
      setFreshInstagramReview(false);
      resetKeys();
    },
    [resetKeys, scopeKey],
  );

  const updateTikTokConsent = useCallback(
    (
      consent: TikTokDirectConsent | undefined,
      commercial: readonly string[],
    ) => {
      if (
        confirmCommand.current?.scope === scopeKey ||
        reviewEditLocked.current
      )
        return;
      setBatchConsent(false);
      setTikTokConsent(consent);
      setForm((value) => ({
        ...value,
        disclosures: [
          ...value.disclosures.filter(
            (item) => !["brand_content", "brand_organic"].includes(item),
          ),
          ...commercial,
        ],
      }));
      setReview(null);
      setConfirmed(null);
      setError("");
      resetKeys();
    },
    [resetKeys, scopeKey],
  );
  useEffect(() => {
    if (
      keys.current.scope === scopeKey &&
      retainedState.current.scope === scopeKey &&
      (retainedState.current.batchMode ||
        confirmCommand.current?.scope === scopeKey)
    )
      return;
    requestOrdinal.current += 1;
    const ordinal = requestOrdinal.current;
    let active = true;
    if (!open)
      return () => {
        active = false;
      };
    setRetainedReviews([]);
    setBatchMode(false);
    setAddingDestination(false);
    setBatchReviewRejected(false);
    setBatchConsent(false);
    setBatchCaption(caption);
    setBatchConfirmed(null);
    setRemoveTarget(null);
    setRemovalNotice("");
    confirmCommand.current = null;
    setConfirmationLocked(false);
    operationFlight.current = false;
    setLoadedOptions(null);
    setRiskWarning(null);
    setRiskAcknowledged(false);
    setReview(null);
    setConfirmed(null);
    setBusy("");
    setError("");
    setOptionsState("loading");
    setFreshInstagramReview(false);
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
        setLoadedOptions({ scope: scopeKey, value: result });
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
  const effectiveCaption =
    form.mode === "instagram_reels" ? caption : form.caption;
  const instagramHashtags = [
    ...new Set(
      effectiveCaption
        .split(/\s+/u)
        .filter((value) => /^#[A-Za-z0-9_]{1,100}$/u.test(value)),
    ),
  ];
  const selectedMedia = eligibleMedia.find(
    (media) => media.id === form.mediaId,
  );
  const validTime = validFutureTime(
    form.localDateTime,
    form.timeZone,
    form.chosenOffset,
  );
  const incomplete =
    form.mode === "tiktok_inbox" ||
    (form.mode === "instagram_reels" &&
      (!selectedMedia?.derivedApprovalId ||
        !form.campaignId ||
        !instagramHashtags.includes(form.instagramHashtag) ||
        !selectedAccount?.revision ||
        freshInstagramReview)) ||
    !form.mediaId ||
    !selectedMedia ||
    !form.accountId ||
    !form.mode ||
    !form.publicAcknowledged ||
    options?.mandatoryDisclosures.some(
      (disclosure) => !form.disclosures.includes(disclosure),
    ) ||
    !validTime ||
    (form.mode === "tiktok_direct" && !tiktokConsent);
  const reviewExpired = Boolean(
    review && Date.parse(review.expiresAt) <= Date.now(),
  );

  const riskContext = `${form.mediaId}:${form.accountId}:${form.mode}`;
  const activeRiskWarning =
    riskWarning?.scope === scopeKey && riskWarning.context === riskContext
      ? riskWarning
      : null;
  function acceptRiskFields(cause: unknown) {
    const fields =
      cause && typeof cause === "object" && "fields" in cause
        ? (cause.fields as Record<string, string> | undefined)
        : undefined;
    if (!fields?.duplicateRisk) return false;
    const count = Number(fields.duplicateRiskCount),
      digest = fields.duplicateRiskDigest;
    if (
      fields.duplicateRisk === "required" &&
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 50 &&
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/u.test(digest)
    )
      setRiskWarning({ scope: scopeKey, context: riskContext, digest, count });
    else setRiskWarning(null);
    setRiskAcknowledged(false);
    setReview(null);
    resetKeys();
    return true;
  }
  async function requestReview() {
    if (
      !options ||
      operationFlight.current ||
      confirmCommand.current ||
      removeTarget !== null ||
      batchReviewRejected ||
      sourceCaptionChanged ||
      allReviews.length >= 20 ||
      api.isCurrent?.() === false ||
      workspace.status !== "ready" ||
      !selectedMedia ||
      incomplete ||
      busy ||
      (activeRiskWarning && !riskAcknowledged)
    )
      return;
    if (
      retainedReviews.some(
        (item) =>
          item.snapshot.accountId === form.accountId &&
          item.snapshot.mode === form.mode,
      )
    ) {
      setError(
        "This account and mode already have a reviewed destination. Choose another destination.",
      );
      return;
    }
    const scope = scopeKey;
    const ordinal = ++requestOrdinal.current;
    const valid = () =>
      liveScope.current === scope &&
      ordinal === requestOrdinal.current &&
      api.isCurrent?.() !== false;
    if (form.mode === "youtube_shorts" && !form.madeForKids) {
      setError("Choose whether this video is made for kids.");
      return;
    }
    operationFlight.current = true;
    setBusy("review");
    setError("");
    setReview(null);
    setConfirmed(null);
    const body: PlacementReviewRequest = {
      requestKey: keys.current.review,
      ...(activeRiskWarning && riskAcknowledged
        ? {
            duplicateRiskAcknowledgement: {
              warningDigest: activeRiskWarning.digest,
              acknowledged: true as const,
            },
          }
        : {}),
      ...(form.mode === "tiktok_direct" && tiktokConsent
        ? { tiktokDirectConsent: tiktokConsent }
        : {}),
      ...(form.mode === "instagram_reels" &&
      selectedMedia.derivedApprovalId &&
      selectedAccount?.revision
        ? {
            instagramReview: {
              derivedApprovalId: selectedMedia.derivedApprovalId,
              selectedHashtag: form.instagramHashtag,
              expectedAccountRevision: selectedAccount.revision,
            },
          }
        : {}),
      creativeVersionId,
      mediaId: form.mediaId,
      assetVersion: selectedMedia.assetVersion,
      campaignId: form.campaignId || null,
      accountId: form.accountId,
      mode: form.mode as PublishingMode,
      caption: effectiveCaption,
      audience: form.mode === "tiktok_inbox" ? "inbox_user_choice" : "public",
      disclosures: [...form.disclosures],
      providerOptions:
        form.mode === "youtube_shorts"
          ? {
              madeForKids: form.madeForKids === "yes",
              notifySubscribers: form.notifySubscribers,
            }
          : form.mode === "tiktok_direct" && tiktokConsent
            ? {
                disableComments: !tiktokConsent.allowComment,
                disableDuet: !tiktokConsent.allowDuet,
                disableStitch: !tiktokConsent.allowStitch,
              }
            : {},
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
        if (
          result.snapshot.creativeVersionId !== creativeVersionId ||
          result.snapshot.accountId !== body.accountId ||
          result.snapshot.mode !== body.mode ||
          result.snapshot.mediaId !== body.mediaId ||
          retainedReviews.some(
            (item) => item.placementId === result.placementId,
          )
        ) {
          setError(
            "The review response belongs to a different creative variant. Request a fresh review.",
          );
        } else {
          setReview(result);
          setAddingDestination(false);
          setBatchConsent(false);
          if (!result.duplicateRiskWarning) {
            setRiskWarning(null);
            setRiskAcknowledged(false);
          }
        }
      }
    } catch (cause) {
      if (valid() && !(cause instanceof Error && cause.name === "AbortError")) {
        if (
          cause &&
          typeof cause === "object" &&
          "fields" in cause &&
          cause.fields &&
          typeof cause.fields === "object" &&
          "instagramReview" in cause.fields &&
          cause.fields.instagramReview === "refresh_required"
        )
          setFreshInstagramReview(true);
        acceptRiskFields(cause);
        setError(message(cause));
      }
    } finally {
      if (valid()) {
        operationFlight.current = false;
        setBusy("");
      }
    }
  }

  function addDestination() {
    if (
      (!review && (!batchMode || addingDestination)) ||
      busy ||
      operationFlight.current ||
      confirmCommand.current ||
      removeTarget !== null ||
      batchReviewRejected ||
      sourceCaptionChanged ||
      allReviews.length >= 20 ||
      api.isCurrent?.() === false ||
      (review && Date.parse(review.expiresAt) <= Date.now())
    )
      return;
    if (!batchMode) setBatchCaption(caption);
    setBatchMode(true);
    setAddingDestination(true);
    if (review) setRetainedReviews([...retainedReviews, review]);
    setReview(null);
    setBatchConsent(false);
    setError("");
    setRiskWarning(null);
    setRiskAcknowledged(false);
    setTikTokConsent(undefined);
    setForm((current) => ({
      ...current,
      accountId: "",
      mode: "",
      campaignId: "",
      publicAcknowledged: false,
      madeForKids: "",
      notifySubscribers: true,
      disclosures: [],
      localDateTime: "",
      chosenOffset: "",
    }));
    resetKeys();
  }
  function discardReviews() {
    if (
      busy ||
      operationFlight.current ||
      batchConfirmed ||
      removeTarget !== null ||
      confirmCommand.current ||
      api.isCurrent?.() === false
    )
      return;
    setError("");
    setRemoveTarget(null);
    setRetainedReviews([]);
    setReview(null);
    setBatchMode(false);
    setAddingDestination(false);
    setBatchReviewRejected(false);
    setBatchConsent(false);
    setBatchCaption(caption);
    setForm((current) => ({ ...current, caption }));
    resetKeys();
    setRemovalNotice(
      "Removed review drafts remain unscheduled. Manage them in Calendar.",
    );
  }

  async function confirmSchedule() {
    if (
      operationFlight.current ||
      busy ||
      confirmed ||
      batchConfirmed ||
      removeTarget !== null ||
      api.isCurrent?.() === false ||
      workspace.status !== "ready"
    )
      return;
    let command = confirmCommand.current;
    if (!command) {
      const expired = allReviews.some(
        (item) =>
          !Number.isFinite(Date.parse(item.expiresAt)) ||
          Date.parse(item.expiresAt) <= Date.now(),
      );
      if (
        (!batchMode && !review) ||
        (batchMode && addingDestination) ||
        batchReviewRejected ||
        sourceCaptionChanged ||
        (!batchMode && incomplete) ||
        expired ||
        (batchMode &&
          (allReviews.length < 2 || allReviews.length > 20 || !batchConsent))
      ) {
        if (expired) {
          if (!batchMode) {
            setReview(null);
            resetKeys();
          }
          setError(
            "A review expired. Review every intended destination again before scheduling; nothing was omitted.",
          );
        }
        return;
      }
      const destinations = allReviews.map((item) => ({
        placementId: item.placementId,
        expectedRevision: item.revision,
        reviewDigest: item.digest,
      }));
      const identities = allReviews.map(
        (item) => `${item.snapshot.accountId}:${item.snapshot.mode}`,
      );
      if (
        new Set(identities).size !== identities.length ||
        new Set(destinations.map((item) => item.placementId)).size !==
          destinations.length ||
        allReviews.some(
          (item) => item.snapshot.creativeVersionId !== creativeVersionId,
        )
      ) {
        setError(
          "Every reviewed destination must be distinct and use this creative variant.",
        );
        return;
      }
      const first = destinations[0];
      if (!first) return;
      const body: PlacementConfirmRequest | PlacementBatchConfirmRequest =
        batchMode
          ? { requestKey: keys.current.confirm, consent: true, destinations }
          : { requestKey: keys.current.confirm, ...first };
      command = {
        scope: scopeKey,
        body: JSON.stringify(body),
        reviews: [...allReviews],
        batch: batchMode,
      };
      confirmCommand.current = command;
      setConfirmationLocked(true);
    }
    if (command.scope !== scopeKey) return;
    const retained = command;
    const scope = scopeKey;
    const ordinal = ++requestOrdinal.current;
    const valid = () =>
      liveScope.current === scope &&
      ordinal === requestOrdinal.current &&
      api.isCurrent?.() !== false;
    operationFlight.current = true;
    setBusy("confirm");
    setError("");
    try {
      const response = await api.request<
        PlacementConfirmResult | PlacementBatchConfirmResult
      >(`/api/publishing/workspaces/:workspaceId/placements/confirm`, {
        method: "POST",
        body: retained.body,
      });
      if (!valid()) return;
      const results = retained.batch
        ? (response as PlacementBatchConfirmResult)?.placements
        : [response as PlacementConfirmResult];
      if (
        !Array.isArray(results) ||
        results.length !== retained.reviews.length ||
        new Set(results.map((item) => item?.jobId)).size !== results.length ||
        results.some(
          (item, index) =>
            item?.state !== "scheduled" ||
            item.placementId !== retained.reviews[index]?.placementId ||
            !Number.isSafeInteger(item.revision) ||
            item.revision !== retained.reviews[index]?.revision ||
            typeof item.jobId !== "string" ||
            !item.jobId.trim() ||
            typeof item.scheduledAt !== "string" ||
            Date.parse(item.scheduledAt) !==
              Date.parse(retained.reviews[index].snapshot.scheduledAt),
        )
      ) {
        setError(
          "Confirmation did not match every reviewed destination. Retry this exact confirmation to check its stored result.",
        );
        return;
      }
      confirmCommand.current = null;
      setConfirmationLocked(false);
      if (retained.batch) {
        const result = { placements: results };
        setRemoveTarget(null);
        setBatchConsent(false);
        setBatchConfirmed(result);
        try {
          onBatchScheduled?.(result);
        } catch {
          setError(
            "Schedules were confirmed. Open Calendar to see every destination.",
          );
        }
      } else {
        const firstResult = results[0];
        if (!firstResult) return;
        setConfirmed(firstResult);
        try {
          onScheduled?.(firstResult);
        } catch {
          setError(
            "The schedule was confirmed. Open Calendar to see its status.",
          );
        }
      }
    } catch (cause) {
      if (valid()) {
        const text = message(cause);
        setError(
          retained.batch
            ? "Scheduling is not confirmed. Retry the exact entire batch to check its result."
            : text,
        );
        if (!retained.batch && acceptRiskFields(cause)) {
          confirmCommand.current = null;
          setConfirmationLocked(false);
          return;
        }
        // Only a definite response retires this receipt lookup. A transport
        // error may mention stale connections after a successful commit.
        const rejected =
          cause &&
          typeof cause === "object" &&
          "status" in cause &&
          ((cause.status === 409 && errorCode(cause) === "CONFLICT") ||
            (cause.status === 400 && errorCode(cause) === "VALIDATION_ERROR"));
        if (rejected) {
          confirmCommand.current = null;
          setConfirmationLocked(false);
          setBatchConsent(false);
          if (retained.batch) {
            setBatchReviewRejected(true);
            setError("");
          }
          if (!retained.batch) {
            setReview(null);
            resetKeys();
          }
        }
      }
    } finally {
      if (valid()) {
        operationFlight.current = false;
        setBusy("");
      }
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Schedule post</Button>
      {open && (
        <Modal
          title="Schedule post"
          onClose={() => {
            if (busy || operationFlight.current) return;
            if (batchConfirmed) {
              setBatchConfirmed(null);
              setLoadedOptions(null);
              setBatchMode(false);
              setRetainedReviews([]);
              setReview(null);
              resetKeys();
            }
            setOpen(false);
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
              {eligibleMedia.length > 0 &&
                !(batchMode && !addingDestination && !review) && (
                  <fieldset
                    disabled={
                      Boolean(busy) ||
                      Boolean(confirmed) ||
                      Boolean(batchConfirmed) ||
                      removeTarget !== null ||
                      confirmationLocked ||
                      sourceCaptionChanged ||
                      (batchMode && Boolean(review))
                    }
                  >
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
                          updateForm({
                            accountId: event.target.value,
                            mode: "",
                          })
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
                        {selectedAccount?.provider === "tiktok" && (
                          <option value="tiktok_inbox" disabled>
                            TikTok · Inbox — accounting rule pending
                          </option>
                        )}
                        {modes
                          .filter(
                            (mode) =>
                              mode !== "tiktok_inbox" &&
                              eligibleModes.includes(mode),
                          )
                          .map((mode) => (
                            <option key={mode} value={mode}>
                              {labels[mode]}
                            </option>
                          ))}
                      </select>
                    </label>
                    {options.campaigns.length > 0 && (
                      <label>
                        {form.mode === "instagram_reels"
                          ? "Approved campaign (required)"
                          : "Approved campaign (optional)"}
                        <select
                          aria-label={
                            form.mode === "instagram_reels"
                              ? "Approved campaign (required)"
                              : "Approved campaign (optional)"
                          }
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
                        value={effectiveCaption}
                        readOnly={form.mode === "instagram_reels"}
                        onChange={(event) =>
                          updateForm({ caption: event.target.value })
                        }
                      />
                    </label>
                    {form.mode === "instagram_reels" && (
                      <section aria-label="Instagram publication prerequisites">
                        <p>
                          Instagram uses the current Creative caption. Edit and
                          approve its annotation in Creative to change it.
                          Instagram requires an approved campaign and a new
                          compatible copy with its own approval. Select a
                          hashtag already present in the approved caption; no
                          hashtag is inserted automatically.
                        </p>
                        <label>
                          Existing approved caption hashtag
                          <select
                            aria-label="Existing approved caption hashtag"
                            value={form.instagramHashtag}
                            onChange={(event) =>
                              updateForm({
                                instagramHashtag: event.target.value,
                              })
                            }
                          >
                            <option value="">Choose an existing hashtag</option>
                            {instagramHashtags.map((tag) => (
                              <option key={tag} value={tag}>
                                {tag}
                              </option>
                            ))}
                          </select>
                        </label>
                        {selectedMedia && !selectedMedia.derivedApprovalId && (
                          <InstagramCopyReview
                            creativeVersionId={creativeVersionId}
                            source={selectedMedia}
                            requestIdentity={copyRequestFor(selectedMedia)}
                            onApproved={(media) => {
                              setLoadedOptions((value) =>
                                value?.scope === scopeKey
                                  ? {
                                      scope: scopeKey,
                                      value: {
                                        ...value.value,
                                        media: [
                                          ...value.value.media.filter(
                                            (item) => item.id !== media.id,
                                          ),
                                          media,
                                        ],
                                      },
                                    }
                                  : value,
                              );
                              updateForm({ mediaId: media.id });
                            }}
                          />
                        )}
                        {selectedMedia?.derivedApprovalId && (
                          <p>
                            The selected new copy has a distinct current
                            approval. Its provider prerequisites will be checked
                            during review.
                          </p>
                        )}
                      </section>
                    )}
                    {form.mode === "tiktok_direct" && selectedMedia && (
                      <section aria-label="Approved TikTok video preview">
                        {/* biome-ignore lint/a11y/useMediaCaption: The original approved media has no separately authored caption track. */}
                        <video
                          aria-label="Approved TikTok video"
                          controls
                          preload="metadata"
                          src={`/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(selectedMedia.id)}/preview?version=${encodeURIComponent(selectedMedia.assetVersion)}`}
                        />
                        <p>
                          TikTok may take a few minutes to process the video and
                          show it on your profile.
                        </p>
                      </section>
                    )}
                    {form.mode === "tiktok_direct" && selectedAccount && (
                      <TikTokDirectReview
                        accountId={selectedAccount.id}
                        accountRevision={selectedAccount.revision}
                        durationMs={selectedMedia?.durationMs}
                        mediaKey={`${creativeVersionId}:${form.mediaId}:${selectedMedia?.assetVersion}`}
                        onChange={updateTikTokConsent}
                      />
                    )}
                    {form.mode === "youtube_shorts" && (
                      <>
                        <p>
                          The first caption line is the YouTube title (1–100
                          characters); the full caption is the description.
                          YouTube determines Shorts eligibility.
                        </p>
                        <label>
                          Is this video made for kids?
                          <select
                            aria-label="Made for kids"
                            value={form.madeForKids}
                            onChange={(event) =>
                              updateForm({
                                madeForKids: event.target
                                  .value as FormState["madeForKids"],
                              })
                            }
                          >
                            <option value="">Choose an audience</option>
                            <option value="yes">Yes, made for kids</option>
                            <option value="no">No, not made for kids</option>
                          </select>
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={form.notifySubscribers}
                            onChange={(event) =>
                              updateForm({
                                notifySubscribers: event.target.checked,
                              })
                            }
                          />{" "}
                          Notify subscribers
                        </label>
                      </>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={form.publicAcknowledged}
                        onChange={(event) =>
                          updateForm({
                            publicAcknowledged: event.target.checked,
                          })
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
                        Choose a future local time that exists in this IANA
                        zone. If the time repeats, enter its UTC offset.
                      </p>
                    )}
                  </fieldset>
                )}
              {activeRiskWarning && !review && (
                <section aria-label="Duplicate delivery risk">
                  <p>
                    {activeRiskWarning.count} earlier{" "}
                    {activeRiskWarning.count === 1
                      ? "delivery is"
                      : "deliveries are"}{" "}
                    still open for this video and account. Another placement may
                    publish a duplicate if earlier work completes.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={riskAcknowledged}
                      onChange={(event) => {
                        setRiskAcknowledged(event.target.checked);
                        setError("");
                        resetKeys();
                      }}
                    />{" "}
                    I understand the duplicate risk and want a separate
                    placement.
                  </label>
                </section>
              )}
              {error && <p role="alert">{error}</p>}
              {freshInstagramReview && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    resetKeys();
                    setFreshInstagramReview(false);
                    setError("");
                  }}
                >
                  Start fresh Instagram review
                </button>
              )}
              {batchReviewRejected && (
                <p role="alert">
                  This batch needs fresh destination reviews. Discard these
                  reviews and review every intended destination again; no
                  partial confirmation was submitted.
                </p>
              )}
              {sourceCaptionChanged && !confirmationLocked && (
                <p role="alert">
                  The source caption changed. Discard these destination reviews
                  and review the current caption before scheduling.
                </p>
              )}
              {removalNotice && <p role="status">{removalNotice}</p>}
              {batchMode && !batchConfirmed && (
                <div>
                  <p>
                    Review every listed destination. Confirmation is all or
                    none; later delivery outcomes are independent.
                  </p>
                  <Button
                    disabled={
                      Boolean(busy) ||
                      confirmationLocked ||
                      removeTarget !== null
                    }
                    onClick={discardReviews}
                  >
                    Discard destination reviews
                  </Button>
                </div>
              )}
              {allReviews.map((item, index) => (
                <section
                  aria-label={
                    batchMode
                      ? `Review destination ${index + 1}`
                      : "Review snapshot"
                  }
                  key={item.placementId}
                >
                  <h3>
                    {batchMode ? `Destination ${index + 1}` : "Review snapshot"}
                  </h3>
                  <ReviewSnapshotDetails review={item} options={options} />
                  {batchMode && !batchConfirmed && (
                    <Button
                      disabled={
                        Boolean(busy) ||
                        confirmationLocked ||
                        removeTarget !== null
                      }
                      onClick={() => {
                        if (
                          operationFlight.current ||
                          confirmCommand.current ||
                          api.isCurrent?.() === false
                        )
                          return;
                        setBatchConsent(false);
                        setRemoveTarget(item.placementId);
                      }}
                    >
                      Remove destination {index + 1}
                    </Button>
                  )}
                  {!batchConfirmed &&
                    !confirmationLocked &&
                    removeTarget === item.placementId && (
                      <div role="alert">
                        <p>
                          Remove this destination from this confirmation? Its
                          already created draft stays unscheduled. Manage it in
                          Calendar.
                        </p>
                        <Button
                          disabled={Boolean(busy) || confirmationLocked}
                          onClick={() => {
                            if (
                              operationFlight.current ||
                              confirmCommand.current ||
                              api.isCurrent?.() === false
                            )
                              return;
                            setRetainedReviews((current) =>
                              current.filter(
                                (value) =>
                                  value.placementId !== item.placementId,
                              ),
                            );
                            if (review?.placementId === item.placementId) {
                              setReview(null);
                              setAddingDestination(true);
                            }
                            setBatchConsent(false);
                            setRemoveTarget(null);
                            setRemovalNotice(
                              "The removed draft stays unscheduled. Manage it in Calendar.",
                            );
                            // A different destination may already have an
                            // unacknowledged review. Keep that request intact.
                            if (addingDestination) {
                              keys.current = {
                                ...keys.current,
                                confirm: uuid(),
                              };
                            } else {
                              resetKeys();
                            }
                          }}
                        >
                          Remove from this confirmation
                        </Button>
                        <Button onClick={() => setRemoveTarget(null)}>
                          Keep destination
                        </Button>
                      </div>
                    )}
                  {!batchConfirmed &&
                    !confirmed &&
                    !confirmationLocked &&
                    Date.parse(item.expiresAt) <= Date.now() && (
                      <p role="alert">
                        This review expired. Request a fresh review before
                        scheduling.
                      </p>
                    )}
                  {!batchMode && !confirmed && (
                    <Button
                      onClick={() => {
                        if (confirmationLocked) return;
                        setReview(null);
                        setError("");
                        resetKeys();
                      }}
                      disabled={Boolean(busy) || confirmationLocked}
                    >
                      Request fresh review
                    </Button>
                  )}
                </section>
              ))}
              {(review || (batchMode && !addingDestination)) &&
                !confirmed &&
                !batchConfirmed && (
                  <Button
                    onClick={addDestination}
                    disabled={
                      Boolean(busy) ||
                      confirmationLocked ||
                      sourceCaptionChanged ||
                      reviewExpired ||
                      removeTarget !== null ||
                      batchReviewRejected ||
                      allReviews.length >= 20
                    }
                  >
                    Add another destination
                  </Button>
                )}
              {batchMode &&
                addingDestination &&
                retainedReviews.length >= 2 && (
                  <Button
                    disabled={
                      Boolean(busy) ||
                      confirmationLocked ||
                      removeTarget !== null
                    }
                    onClick={() => {
                      setAddingDestination(false);
                      setBatchConsent(false);
                      setError("");
                    }}
                  >
                    Cancel adding this unreviewed destination
                  </Button>
                )}
              {batchMode && !batchConfirmed && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={batchConsent}
                      disabled={
                        Boolean(busy) ||
                        confirmationLocked ||
                        batchReviewRejected ||
                        removeTarget !== null ||
                        addingDestination ||
                        sourceCaptionChanged ||
                        anyReviewExpired ||
                        allReviews.length < 2
                      }
                      onChange={(event) =>
                        setBatchConsent(event.target.checked)
                      }
                    />{" "}
                    I reviewed every listed destination and approve this exact
                    batch.
                  </label>
                  {allReviews.length < 2 && (
                    <p role="status">
                      Keep at least two reviewed destinations for this batch. No
                      destination will be silently scheduled alone.
                    </p>
                  )}
                  <Button
                    onClick={() => void confirmSchedule()}
                    disabled={
                      Boolean(busy) ||
                      removeTarget !== null ||
                      (!confirmationLocked &&
                        (!batchConsent ||
                          batchReviewRejected ||
                          addingDestination ||
                          allReviews.length < 2 ||
                          anyReviewExpired ||
                          sourceCaptionChanged))
                    }
                  >
                    {confirmationLocked && !busy
                      ? "Retry exact batch confirmation"
                      : "Approve and schedule all destinations"}
                  </Button>
                </>
              )}
              {!batchMode && review && !confirmed && (
                <Button
                  onClick={() => void confirmSchedule()}
                  disabled={
                    Boolean(busy) ||
                    (!confirmationLocked && (reviewExpired || incomplete))
                  }
                >
                  Approve and schedule
                </Button>
              )}
              {!review &&
                !confirmed &&
                !batchConfirmed &&
                (!batchMode || addingDestination) && (
                  <Button
                    onClick={() => void requestReview()}
                    disabled={
                      Boolean(busy) ||
                      confirmationLocked ||
                      sourceCaptionChanged ||
                      removeTarget !== null ||
                      batchReviewRejected ||
                      incomplete ||
                      Boolean(activeRiskWarning && !riskAcknowledged)
                    }
                  >
                    {busy === "review" ? "Reviewing…" : "Review schedule"}
                  </Button>
                )}
              {batchConfirmed && (
                <section role="status">
                  <p>
                    {batchConfirmed.placements.length} destinations scheduled.
                    This confirms schedules, not public delivery.
                  </p>
                  <Link href="/strategy/calendar">Open Calendar</Link>
                  {batchConfirmed.placements.map((result) => (
                    <section
                      key={result.placementId}
                      aria-label={`Scheduled destination ${result.placementId}`}
                    >
                      <p>
                        {result.placementId} · Scheduled for{" "}
                        {result.scheduledAt}.
                      </p>
                      <PublicationDelivery placementId={result.placementId} />
                    </section>
                  ))}
                </section>
              )}
              {confirmed && (
                <section role="status">
                  <p>Scheduled for {confirmed.scheduledAt}.</p>
                  <Link href="/strategy/calendar">Open Calendar</Link>
                  <PublicationDelivery placementId={confirmed.placementId} />
                </section>
              )}
            </>
          )}
        </Modal>
      )}
    </>
  );
}

function ReviewSnapshotDetails({
  review,
  options,
}: {
  review: PlacementReviewResult;
  options: SchedulingOptions;
}) {
  return (
    <dl>
      <dt>Destination</dt>
      <dd>
        {review.accountLabel} · {labels[review.snapshot.mode]}
      </dd>
      <dt>Audience</dt>
      <dd>{review.snapshot.audience}</dd>
      <dt>Caption</dt>
      <dd>{review.snapshot.caption}</dd>
      {review.snapshot.mode === "youtube_shorts" && (
        <>
          <dt>YouTube audience</dt>
          <dd>
            {review.snapshot.providerOptions.madeForKids
              ? "Made for kids"
              : "Not made for kids"}
          </dd>
          <dt>Subscriber notifications</dt>
          <dd>
            {review.snapshot.providerOptions.notifySubscribers
              ? "Enabled"
              : "Disabled"}
          </dd>
        </>
      )}
      <dt>Media</dt>
      <dd>
        {review.snapshot.mediaId} ·{" "}
        {review.snapshot.assetVersion
          ? `${review.snapshot.assetVersion} · `
          : ""}
        {review.snapshot.mediaContentType} · {review.snapshot.mediaBytes} bytes
      </dd>
      <dt>Scheduled time</dt>
      <dd>
        {review.snapshot.scheduledAt} ({review.snapshot.timeZone},{" "}
        {review.snapshot.chosenOffset})
      </dd>
      <dt>Disclosures</dt>
      <dd>
        {review.snapshot.disclosures.map(disclosureLabel).join(", ") || "None"}
      </dd>
      {review.duplicateRiskWarning && (
        <>
          <dt>Duplicate risk</dt>
          <dd>
            Acknowledged {review.duplicateRiskWarning.count} open{" "}
            {review.duplicateRiskWarning.count === 1
              ? "delivery"
              : "deliveries"}{" "}
            for this video and account. This is a separate placement; earlier
            work remains unchanged.
          </dd>
        </>
      )}
      <dt>Provider options</dt>
      <dd>{JSON.stringify(review.snapshot.providerOptions)}</dd>
      <dt>Exact review</dt>
      <dd>
        Placement {review.placementId} · revision {review.revision} · digest{" "}
        {review.digest} · expires {review.expiresAt}
      </dd>
      <dt>Creative version</dt>
      <dd>{review.snapshot.creativeVersionId}</dd>
      <dt>Account reference</dt>
      <dd>{review.snapshot.accountId}</dd>
      <dt>Media fingerprint</dt>
      <dd>
        {review.snapshot.mediaSha256}
        {review.snapshot.immutableObjectVersion
          ? ` · ${review.snapshot.immutableObjectVersion}`
          : ""}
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
  );
}
