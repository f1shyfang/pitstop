"use client";

import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { UploadArea } from "@/components/fastlane/app";
import { type Format, formats } from "@/components/fastlane/data";
import { Button, Empty, PageHeader, Pills } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type CreativeMediaRecord,
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
  workspaceScopeKey,
} from "@/modules/creative/client/workspace-client";
import { generationCatalogEntry } from "../domain/generation-catalog";
import {
  hasUnsupportedVideoReferences,
  unsupportedVideoReferencesMessage,
} from "../domain/video-reference-support";
import { generationQuotePriceLabel } from "./generation-quote-price";
import {
  invalidateGenerationQuote,
  isQuoteResponseCurrent,
} from "./quote-state";
import { ReviewedBrandGeneration } from "./reviewed-brand-generation";
import {
  readBrandRecovery,
  useBrandRecoveryScope,
} from "./reviewed-brand-recovery";
import { matchesSlideAcknowledgement } from "./slide-draft-acknowledgement";
import { useSlideRecovery } from "./slide-refresh-recovery";
import {
  appendSlideSources,
  type SlideDraft,
  type SlideSources,
  SlideshowDraftEditor,
  slideDraftProblem,
  slideRequestProblem,
  supportsSlideDraft,
} from "./slideshow-draft-editor";
import {
  StaticTextBuilder,
  type StaticTextRecovery,
} from "./static-text-builder";
import { useDraftWritingLanguage } from "./use-draft-writing-language";

type Capability = {
  formatKey: string;
  modeKey: string;
  available: boolean;
  reason?: string;
  draftInput?: unknown;
  models?: {
    id?: string;
    key?: string;
    model?: string;
    label?: string;
    operation?: "image" | "video";
    inputRequirement?: unknown;
  }[];
  options?: string[];
};

type CreativeDraft = {
  id: string;
  title: string;
  formatKey: string;
  modeKey: string;
  version: number;
};
type VariantDraft = {
  id: string;
  creativeId: string;
  inputHash: string;
  supportedOptionKey?: string;
};
type MediaSet = {
  id: string;
  name: string;
  mediaType: "image" | "video";
  version: number;
  members: { mediaId: string; mediaVersion: number; position: number }[];
};
type Quote = {
  quoteId: string;
  price: Record<string, unknown>;
  expiresAt: string;
  inputHash: string;
};
type Job = {
  jobId?: string;
  id?: string;
  state?: string;
  executionState?: string;
  settlementState?: string;
  outputs?: {
    url: string;
    mime: string;
    byteSize: number;
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
    expiresInSeconds: number;
  }[];
};

function mergeMediaPages(
  current: CreativeMediaRecord[],
  incoming: CreativeMediaRecord[],
  preserveExactVersions = false,
) {
  const key = (item: CreativeMediaRecord) =>
    preserveExactVersions ? `${item.id}:${item.version}` : item.id;
  const byExactVersion = new Map(current.map((item) => [key(item), item]));
  for (const item of incoming) {
    const existing = byExactVersion.get(key(item));
    if (!existing || preserveExactVersions) byExactVersion.set(key(item), item);
  }
  return [...byExactVersion.values()];
}

export function StudioBuilder({
  slug,
  notify,
  onSaved,
}: {
  slug: string;
  notify: (message: string) => void;
  onSaved: () => void;
}) {
  const auth = useAuth();
  const workspace = useWorkspace();
  const query = useSearchParams();
  const queryTab = query.get("tab");
  const modeKey = getModeKey(slug, queryTab);
  const format = formats.find((entry) => {
    const catalog = generationCatalogEntry(entry.slug);
    return (
      catalog.formatKey === slug &&
      (slug !== "ai" || catalog.modeKey === modeKey)
    );
  });
  if (!format) {
    return (
      <Empty
        title="Format unavailable"
        description="This creative format is not in the current Studio catalog."
      />
    );
  }
  if (
    slug === "ai" &&
    queryTab &&
    queryTab !== "images" &&
    queryTab !== "videos"
  ) {
    return (
      <Empty
        title="AI mode unavailable"
        description="Choose the Images or Videos mode from AI Studio."
      />
    );
  }
  const Entry = slug === "wall-of-text" ? WallTextEntry : StudioBuilderForm;
  return (
    <Entry
      key={`${slug}:${modeKey}:${workspaceScopeKey(workspace)}:${auth.sessionId ?? ""}:${Boolean(auth.isLoaded && auth.isSignedIn)}`}
      slug={slug}
      format={format}
      modeKey={modeKey}
      notify={notify}
      onSaved={onSaved}
    />
  );
}

function WallTextEntry(props: Parameters<typeof StudioBuilderForm>[0]) {
  const api = useWorkspaceApi();
  const recovery = useSlideRecovery<StaticTextRecovery>(
    "builder:wall-of-text:image",
  );
  const [typed, setTyped] = useState(
    Boolean(recovery.restored || recovery.write),
  );
  const [epoch, setEpoch] = useState(0);
  return typed ? (
    <StaticTextBuilder
      key={epoch}
      api={api}
      recovery={recovery}
      restored={epoch === 0 ? recovery.restored : undefined}
      notify={props.notify}
      onSaved={props.onSaved}
      onLeave={() => {
        setTyped(false);
        setEpoch((value) => value + 1);
      }}
    />
  ) : (
    <>
      {recovery.unavailable && (
        <p role="alert">
          Earlier local static text could not be restored safely. Review saved
          drafts in the Library before deliberately starting another draft.
        </p>
      )}
      <StudioBuilderForm {...props} onStartStatic={() => setTyped(true)} />
    </>
  );
}

function StudioBuilderForm({
  onStartStatic,
  slug,
  format,
  modeKey,
  notify,
  onSaved,
}: {
  onStartStatic?: () => void;
  slug: string;
  format: Format;
  modeKey: "ai:image" | "ai:video" | "video" | "image" | "slideshow" | "custom";
  notify: (message: string) => void;
  onSaved: () => void;
}) {
  const [staticLeaveConfirm, setStaticLeaveConfirm] = useState(false);
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const auth = useAuth();
  const identityKey = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId ?? "",
    Boolean(auth.isLoaded && auth.isSignedIn),
    slug,
    modeKey,
  ]);
  const recoveryScope = useBrandRecoveryScope(`${slug}:${modeKey}`);
  const [restoredCommand] = useState(() => readBrandRecovery(recoveryScope));
  const slideRecovery = useSlideRecovery<{
    slideDraft: SlideDraft;
    title: string;
    prompt: string;
    duration: string;
    captionStyle: string;
    ratio: string;
    mentionBrand: string;
    language: string;
    savedSignature: string;
    creative: CreativeDraft | null;
    variant: VariantDraft | null;
    uncertain: boolean;
  }>(`builder:${slug}:${modeKey}`);
  const recoveredSlides =
    slug === "slideshow" ? slideRecovery.restored : undefined;
  const retireSlideRecovery = useRef(slideRecovery.retireDenied);
  retireSlideRecovery.current = slideRecovery.retireDenied;
  const restored = restoredCommand?.builder;
  const [consumedVariantId, setConsumedVariantId] = useState("");
  const operation =
    modeKey === "ai:image" || modeKey === "image" ? "image" : "video";
  const [title, setTitle] = useState(
    recoveredSlides?.title ?? restored?.title ?? `${format.name} draft`,
  );
  const [prompt, setPrompt] = useState(
    recoveredSlides?.prompt ?? restored?.prompt ?? "",
  );
  const [slideDraft, setSlideDraft] = useState<SlideDraft | undefined>(
    recoveredSlides?.slideDraft,
  );
  const [slideError, setSlideError] = useState("");
  const [slideSaveUncertain, setSlideSaveUncertain] = useState(
    Boolean(recoveredSlides?.uncertain || slideRecovery.write),
  );
  const capabilitySequence = useRef(0);
  const [savedSlideSignature, setSavedSlideSignature] = useState(
    recoveredSlides?.savedSignature ?? "",
  );
  const [slideRecoveryCheck, setSlideRecoveryCheck] = useState(
    recoveredSlides?.creative ? "checking" : "ready",
  );
  const [slideParentRead, setSlideParentRead] = useState(0);
  const slideParentSequence = useRef(0);
  const [leaveSlides, setLeaveSlides] = useState(false);
  const allowSlideLeave = useRef(false);
  const [duration, setDuration] = useState(
    recoveredSlides?.duration ?? restored?.duration ?? "15",
  );
  const [captionStyle, setCaptionStyle] = useState(
    recoveredSlides?.captionStyle ?? restored?.captionStyle ?? "Classic",
  );
  const [ratio, setRatio] = useState(
    recoveredSlides?.ratio ?? restored?.ratio ?? "9:16",
  );
  const [mentionBrand, setMentionBrand] = useState(
    recoveredSlides?.mentionBrand ?? restored?.mentionBrand ?? "Yes",
  );
  const [mediaReload, setMediaReload] = useState(0);
  const [mediaRecovery, setMediaRecovery] = useState(false);
  const [media, setMedia] = useState<CreativeMediaRecord[]>([]);
  const [mediaIdentity, setMediaIdentity] = useState("");
  const [mediaSets, setMediaSets] = useState<MediaSet[]>([]);
  const [setsNextCursor, setSetsNextCursor] = useState<string | null>(null);
  const [setsPageError, setSetsPageError] = useState("");
  const [mediaActionError, setMediaActionError] = useState("");
  const uploadBusy = useRef(false);
  const [mediaError, setMediaError] = useState("");
  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaNextCursor, setMediaNextCursor] = useState<string | null>(null);
  const [mediaPageLoading, setMediaPageLoading] = useState(false);
  const [mediaPageError, setMediaPageError] = useState("");
  const [customKind, setCustomKind] = useState<"image" | "video">("image");
  const [customSearch, setCustomSearch] = useState("");
  const [customNotes, setCustomNotes] = useState("");
  const [customSource, setCustomSource] = useState<{
    assetId: string;
    version: number;
    mediaType: "image" | "video";
  } | null>(null);
  const [draftIdentity, setDraftIdentity] = useState(0);
  const [selectedMedia, setSelectedMedia] = useState<string[]>(
    recoveredSlides?.slideDraft.sources.media.map((ref) => ref.assetId) ?? [],
  );
  const [selectedSets, setSelectedSets] = useState<string[]>(
    recoveredSlides?.slideDraft.sources.sets.map((ref) => ref.setId) ?? [],
  );
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const initialSlideBusy = useRef(false);
  const slideEditLocked = () =>
    initialSlideBusy.current ||
    Boolean(
      slideRecovery.write?.kind === "initial" && slideRecovery.write.busy,
    );
  const slideControlsLocked = Boolean(
    slideDraft && (savingDraft || slideEditLocked()),
  );
  const [savedCreative, setSavedCreative] = useState<CreativeDraft | null>(
    recoveredSlides?.creative ?? restored?.creative ?? null,
  );
  const [savedVariant, setSavedVariant] = useState<VariantDraft | null>(
    recoveredSlides?.variant ?? restored?.variant ?? null,
  );
  const [draftError, setDraftError] = useState("");
  const [capability, setCapability] = useState<Capability | null>(null);
  const [capabilityError, setCapabilityError] = useState("");
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [pendingBrandCommand, setPendingBrandCommand] = useState(
    restoredCommand?.kind ?? null,
  );
  const brandCommandLocked = pendingBrandCommand !== null;
  const brandLockRef = useRef(Boolean(restored));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [jobError, setJobError] = useState("");
  const [approving, setApproving] = useState(false);
  const [priceLabel, setPriceLabel] = useState("");
  const [jobIdempotencyKey, setJobIdempotencyKey] = useState("");
  const inputRevision = useRef(0);
  const operationSequence = useRef(0);
  const draftController = useRef<AbortController | null>(null);
  const pageSequence = useRef(0);
  const seenMediaCursors = useRef(new Set<string>());
  const seenSetCursors = useRef(new Set<string>());
  const pageController = useRef<AbortController | null>(null);
  const mediaPageErrorOwner = useRef("");
  const mounted = useRef(true);
  const currentIdentity = useRef(identityKey);
  currentIdentity.current = identityKey;
  const ownerKey = JSON.stringify([identityKey, draftIdentity]);
  const currentOwner = useRef(ownerKey);
  currentOwner.current = ownerKey;
  const customQueryKey = JSON.stringify([
    identityKey,
    customKind,
    customSearch,
    mediaReload,
  ]);
  const currentCustomQuery = useRef(customQueryKey);
  currentCustomQuery.current = customQueryKey;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      operationSequence.current++;
      draftController.current?.abort();
      pageSequence.current++;
      pageController.current?.abort();
    };
  }, []);

  const isOwnerCurrent = (captured: string, sequence: number) =>
    mounted.current &&
    currentOwner.current === captured &&
    operationSequence.current === sequence &&
    api.isCurrent?.() !== false;
  const sessionBoundApi = useMemo(() => {
    const capturedIdentity = identityKey;
    const isCurrent = () =>
      auth.isLoaded === true &&
      auth.isSignedIn === true &&
      Boolean(auth.sessionId) &&
      mounted.current &&
      currentIdentity.current === capturedIdentity &&
      api.isCurrent?.() !== false;
    return {
      signal: api.signal,
      isCurrent,
      async request<T>(path: string, init?: RequestInit): Promise<T> {
        if (!isCurrent())
          throw new DOMException("Creative session changed.", "AbortError");
        const result = await api.request<T>(path, init);
        if (!isCurrent())
          throw new DOMException("Creative session changed.", "AbortError");
        return result;
      },
    };
  }, [api, identityKey, auth.isLoaded, auth.isSignedIn, auth.sessionId]);

  const hasWritingLanguage = slug !== "custom" && modeKey !== "ai:image";
  const writingLanguage = useDraftWritingLanguage(
    sessionBoundApi,
    hasWritingLanguage,
  );
  const restoredSlideLanguage = useRef(false);
  useEffect(() => {
    if (recoveredSlides && !restoredSlideLanguage.current) {
      restoredSlideLanguage.current = true;
      writingLanguage.choose(recoveredSlides.language);
    }
  }, [recoveredSlides, writingLanguage.choose]);
  useEffect(() => {
    if (!recoveredSlides?.creative) return;
    const capturedRead = slideParentRead;
    let alive = true;
    setSlideRecoveryCheck("checking");
    const checkpoint = recoveredSlides.creative;
    void Promise.all([
      sessionBoundApi.request<{
        creative: CreativeDraft & { archivedAt?: string | null };
      }>(`/api/workspaces/:workspaceId/creative/creatives/${checkpoint.id}`, {
        cache: "no-store",
      }),
      sessionBoundApi.request<{
        variants: Array<{
          id: string;
          inputHash?: string;
          draftInputHash?: string;
          lifecycle: string;
        }>;
      }>(
        `/api/workspaces/:workspaceId/creative/creatives/${checkpoint.id}/variants`,
        { cache: "no-store" },
      ),
    ])
      .then(([detail, list]) => {
        if (
          !alive ||
          capturedRead !== slideParentSequence.current ||
          !sessionBoundApi.isCurrent()
        )
          return;
        const expected = recoveredSlides.variant;
        const matching = expected
          ? list.variants.find(
              (row) =>
                row.id === expected.id &&
                row.lifecycle !== "archived" &&
                (row.inputHash ?? row.draftInputHash) === expected.inputHash,
            )
          : true;
        if (
          detail.creative.id !== checkpoint.id ||
          detail.creative.archivedAt ||
          detail.creative.version !== checkpoint.version ||
          detail.creative.formatKey !== slug ||
          detail.creative.modeKey !== modeKey ||
          !matching
        )
          throw Error("changed");
        setSlideRecoveryCheck("ready");
      })
      .catch((cause: unknown) => {
        if (
          cause instanceof ApiError &&
          (cause.status === 401 || cause.status === 403)
        ) {
          retireSlideRecovery.current();
          if (
            alive &&
            capturedRead === slideParentSequence.current &&
            sessionBoundApi.isCurrent()
          )
            setSlideRecoveryCheck("denied");
        } else if (
          alive &&
          capturedRead === slideParentSequence.current &&
          sessionBoundApi.isCurrent()
        )
          setSlideRecoveryCheck("blocked");
      });
    return () => {
      alive = false;
    };
  }, [recoveredSlides, sessionBoundApi, slug, modeKey, slideParentRead]);
  useEffect(() => {
    if (slug !== "slideshow" || !slideDraft || slideRecoveryCheck === "denied")
      return;
    slideRecovery.put({
      slideDraft,
      title,
      prompt,
      duration,
      captionStyle,
      ratio,
      mentionBrand,
      language: writingLanguage.choice,
      savedSignature: savedSlideSignature,
      creative: savedCreative,
      variant: savedVariant,
      uncertain: slideSaveUncertain,
    });
  });
  const language = writingLanguage.language;
  const slideSignature = slideDraft
    ? JSON.stringify({
        slideDraft,
        title,
        prompt,
        duration,
        captionStyle,
        ratio,
        mentionBrand,
        language: writingLanguage.choice,
      })
    : "";
  const slideDirty = Boolean(
    slideDraft && slideSignature !== savedSlideSignature,
  );
  useEffect(() => {
    if (!slideDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!allowSlideLeave.current && sessionBoundApi.isCurrent()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [slideDirty, sessionBoundApi]);

  const invalidateQuote = () => {
    if (brandLockRef.current || slideEditLocked()) return;
    const invalidation = invalidateGenerationQuote({
      inputRevision: inputRevision.current,
      hasQuote: Boolean(quote),
      isQuoting: quoting,
      hasSavedVariant: Boolean(savedVariant),
    });
    inputRevision.current = invalidation.inputRevision;
    if (invalidation.clearQuote) setQuote(null);
    if (invalidation.clearPrice) setPriceLabel("");
    if (invalidation.clearIdempotencyKey) setJobIdempotencyKey("");
    if (invalidation.clearSavedVariant) {
      setSavedVariant(null);
      setDraftError(
        "Inputs changed. Save the updated draft before requesting a quote.",
      );
    }
    if (invalidation.message) setQuoteError(invalidation.message);
  };

  useEffect(() => {
    let alive = true;
    const mediaController = new AbortController();
    setMediaLoading(true);
    setMediaActionError("");
    setMediaIdentity("");
    setMedia([]);
    setMediaNextCursor(null);
    setSetsNextCursor(null);
    setSetsPageError("");
    setMediaPageLoading(false);
    seenSetCursors.current.clear();
    setMediaPageError("");
    mediaPageErrorOwner.current = customQueryKey;
    const capabilityTicket = ++capabilitySequence.current;
    setCapabilityLoading(slug !== "custom");
    if (slug === "slideshow")
      setCapability((previous) =>
        previous ? { ...previous, draftInput: undefined } : null,
      );
    const capturedIdentity = identityKey;
    const capturedQuery = customQueryKey;
    const mediaQuery = new URLSearchParams({ limit: "100" });
    if (slug === "custom" && customSearch.trim())
      mediaQuery.set("search", customSearch.trim());
    Promise.all([
      (slug === "custom" ? sessionBoundApi : api).request<{
        media: CreativeMediaRecord[];
        nextCursor?: string | null;
      }>(
        `/api/workspaces/:workspaceId/creative/media?${mediaQuery.toString()}`,
        { signal: mediaController.signal },
      ),
      slug === "custom"
        ? Promise.resolve({ sets: [] as MediaSet[], nextCursor: null })
        : api.request<{ sets: MediaSet[]; nextCursor?: string | null }>(
            "/api/workspaces/:workspaceId/creative/sets?limit=100",
            { signal: mediaController.signal },
          ),
    ])
      .then(([mediaResult, setResult]) => {
        if (
          !alive ||
          currentIdentity.current !== capturedIdentity ||
          (slug === "custom" && currentCustomQuery.current !== capturedQuery) ||
          api.isCurrent?.() === false
        )
          return;
        const rows =
          slug === "custom"
            ? mergeMediaPages([], mediaResult.media ?? [], true)
            : (mediaResult.media ?? []);
        setMedia(rows);
        setMediaIdentity(slug === "custom" ? capturedQuery : capturedIdentity);
        setMediaNextCursor(mediaResult.nextCursor ?? null);
        seenMediaCursors.current = new Set();
        setMediaSets(setResult.sets ?? []);
        setSetsNextCursor(setResult.nextCursor ?? null);
        setMediaRecovery(false);
        setMediaError("");
      })
      .catch((error) => {
        if (
          !alive ||
          currentIdentity.current !== capturedIdentity ||
          (slug === "custom" && currentCustomQuery.current !== capturedQuery) ||
          api.isCurrent?.() === false
        )
          return;
        setMedia([]);
        setMediaIdentity(slug === "custom" ? capturedQuery : capturedIdentity);
        setMediaSets([]);
        setMediaError(apiMessage(error));
      })
      .finally(() => {
        if (
          alive &&
          currentIdentity.current === capturedIdentity &&
          (slug !== "custom" || currentCustomQuery.current === capturedQuery) &&
          api.isCurrent?.() !== false
        )
          setMediaLoading(false);
      });
    if (slug === "custom") {
      setCapability(null);
      setCapabilityError("");
      setCapabilityLoading(false);
    } else
      api
        .request<{ capabilities: Capability[] }>(
          "/api/workspaces/:workspaceId/creative/capabilities",
        )
        .then((result) => {
          if (
            !alive ||
            capabilityTicket !== capabilitySequence.current ||
            currentIdentity.current !== capturedIdentity ||
            api.isCurrent?.() === false
          )
            return;
          setCapability(
            result.capabilities?.find(
              (entry) => entry.formatKey === slug && entry.modeKey === modeKey,
            ) ?? null,
          );
          setCapabilityError("");
        })
        .catch((error) => {
          if (
            alive &&
            capabilityTicket === capabilitySequence.current &&
            currentIdentity.current === capturedIdentity &&
            api.isCurrent?.() !== false
          ) {
            setCapability(null);
            setCapabilityError(apiMessage(error));
          }
        })
        .finally(() => {
          if (
            alive &&
            capabilityTicket === capabilitySequence.current &&
            currentIdentity.current === capturedIdentity &&
            api.isCurrent?.() !== false
          )
            setCapabilityLoading(false);
        });
    return () => {
      alive = false;
      mediaController.abort();
      pageSequence.current++;
      pageController.current?.abort();
      pageController.current = null;
    };
  }, [
    api,
    sessionBoundApi,
    slug,
    modeKey,
    identityKey,
    customQueryKey,
    customSearch,
  ]);

  useEffect(() => {
    if (slug !== "custom") return;
    pageSequence.current++;
    pageController.current?.abort();
    pageController.current = null;
    seenMediaCursors.current = new Set();
    setCustomSource(null);
    setSelectedMedia([]);
    setMediaNextCursor(null);
    setMediaPageLoading(false);
    setMediaPageError("");
    mediaPageErrorOwner.current = customQueryKey;
  }, [slug, customQueryKey]);

  const activeJobId = job?.jobId || job?.id;
  useEffect(() => {
    if (!activeJobId) return;
    let alive = true;
    // Compare completed responses. A slower network can leave the next
    // request in flight every time a useful response arrives.
    let issued = 0,
      applied = 0,
      latestError = 0;
    const terminal = new Set(["output_verified", "failed", "cancelled"]);
    const timer = setInterval(() => {
      const ticket = ++issued;
      sessionBoundApi
        .request<{ job?: Job }>(
          `/api/workspaces/:workspaceId/creative/jobs/${encodeURIComponent(activeJobId)}`,
        )
        .then((result) => {
          if (!alive || ticket <= applied || !sessionBoundApi.isCurrent())
            return;
          const incoming = result.job;
          if (incoming && (incoming.jobId || incoming.id) === activeJobId) {
            applied = ticket;
            if (ticket > latestError) setJobError("");
            setJob((current) => {
              if (!current || (current.jobId || current.id) !== activeJobId)
                return current;
              if (
                terminal.has(current.executionState ?? "") &&
                !terminal.has(incoming.executionState ?? "")
              )
                return current;
              if (
                current.executionState === "output_verified" &&
                incoming.executionState !== "output_verified"
              )
                return current;
              if (
                current.settlementState === "captured" &&
                incoming.settlementState !== "captured"
              )
                return current;
              return incoming;
            });
          }
        })
        .catch((error) => {
          if (
            alive &&
            ticket > applied &&
            ticket > latestError &&
            sessionBoundApi.isCurrent()
          ) {
            latestError = ticket;
            setJobError(apiMessage(error));
          }
        });
    }, 3_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [sessionBoundApi, activeJobId]);

  const modelOptions = capability?.models ?? [];
  const selectedModel = modelOptions.find(
    (model) => model.operation === operation,
  );
  const hasAdvertisedRequirement =
    selectedModel?.inputRequirement !== undefined;
  const modelKey =
    selectedModel?.key ?? selectedModel?.id ?? selectedModel?.model ?? "";
  const supportsOption = (key: string) =>
    Boolean(capability?.options?.includes(key));
  const supportedOptionKey = [...(capability?.options ?? [])].sort().join(",");
  const savedVariantMatchesCapability =
    Boolean(savedVariant) &&
    savedVariant?.id !== consumedVariantId &&
    savedVariant?.supportedOptionKey === supportedOptionKey;
  const requiredMediaType: "image" | "video" | undefined = format.needs
    ? format.needs.toLowerCase().includes("video")
      ? "video"
      : "image"
    : undefined;
  const requiresMedia =
    Boolean(format.needs) || slug === "slideshow" || slug === "custom";
  const savedMedia = useMemo(
    () =>
      media.filter(
        (item) =>
          mediaIdentity ===
            (slug === "custom" ? customQueryKey : identityKey) &&
          item.status === "ready" &&
          (slug === "custom"
            ? item.mediaType === customKind
            : requiredMediaType
              ? item.mediaType === requiredMediaType
              : modeKey.startsWith("ai:") || slug === "slideshow"
                ? item.mediaType === "image"
                : true),
      ),
    [
      media,
      mediaIdentity,
      identityKey,
      customQueryKey,
      customKind,
      modeKey,
      requiredMediaType,
      slug,
    ],
  );
  const loadMore = async (collection: "media" | "sets") => {
    const isMedia = collection === "media";
    const cursor = isMedia ? mediaNextCursor : setsNextCursor;
    if (!cursor || mediaPageLoading || pageController.current) return;
    const seen = isMedia ? seenMediaCursors.current : seenSetCursors.current;
    const setError = isMedia ? setMediaPageError : setSetsPageError;
    const setCursor = isMedia ? setMediaNextCursor : setSetsNextCursor;
    const capturedQuery = customQueryKey;
    const capturedIdentity = identityKey;
    const pageId = ++pageSequence.current;
    const valid = () =>
      mounted.current &&
      currentIdentity.current === capturedIdentity &&
      currentCustomQuery.current === capturedQuery &&
      pageSequence.current === pageId &&
      api.isCurrent?.() !== false &&
      sessionBoundApi.isCurrent?.() === true;
    if (!valid()) return;
    const controller = new AbortController();
    pageController.current = controller;
    setMediaPageLoading(true);
    setError("");
    mediaPageErrorOwner.current = capturedQuery;
    try {
      const query = new URLSearchParams({ limit: "100", cursor });
      if (isMedia && slug === "custom" && customSearch.trim())
        query.set("search", customSearch.trim());
      const result = await sessionBoundApi.request<{
        media?: CreativeMediaRecord[];
        sets?: MediaSet[];
        nextCursor?: string | null;
      }>(`/api/workspaces/:workspaceId/creative/${collection}?${query}`, {
        signal: controller.signal,
      });
      if (!valid()) return;
      seen.add(cursor);
      if (isMedia) {
        setMedia((current) =>
          mergeMediaPages(current, result.media ?? [], slug === "custom"),
        );
      } else {
        setMediaSets((current) => {
          const byId = new Map(current.map((set) => [set.id, set]));
          for (const set of result.sets ?? [])
            if (!byId.has(set.id)) byId.set(set.id, set);
          return [...byId.values()];
        });
      }
      const next = result.nextCursor ?? null;
      if (next && seen.has(next)) {
        setError(
          `The ${collection} list returned a repeated cursor. Load more is stopped.`,
        );
        setCursor(null);
      } else setCursor(next);
    } catch (error) {
      if (
        valid() &&
        !(error instanceof DOMException && error.name === "AbortError")
      )
        setError(apiMessage(error));
    } finally {
      if (valid()) setMediaPageLoading(false);
      controller.abort();
      if (pageController.current === controller) pageController.current = null;
    }
  };
  const supportedSets = useMemo(
    () =>
      mediaSets.filter((set) =>
        requiredMediaType
          ? set.mediaType === requiredMediaType
          : modeKey.startsWith("ai:") || slug === "slideshow"
            ? set.mediaType === "image"
            : true,
      ),
    [mediaSets, modeKey, requiredMediaType, slug],
  );
  const modeAvailable = Boolean(capability?.available && modelKey);
  const visibleSetSnapshots = selectedSets.flatMap((setId) => {
    const set = supportedSets.find((candidate) => candidate.id === setId);
    return set
      ? [
          {
            setId: set.id,
            version: set.version,
            members: set.members.map((member) => ({
              assetId: member.mediaId,
              version: member.mediaVersion,
            })),
          },
        ]
      : [];
  });
  const visibleDirectMedia = selectedMedia.flatMap((mediaId) => {
    const item = savedMedia.find((candidate) => candidate.id === mediaId);
    return item ? [{ assetId: item.id, version: item.version }] : [];
  });
  const selectedSetSnapshots = slideDraft?.sources.sets ?? visibleSetSnapshots;
  const directMedia = slideDraft?.sources.media ?? visibleDirectMedia;
  const slideSupported = supportsSlideDraft(capability?.draftInput);
  const changeSlideDraft = (next: SlideDraft) => {
    if (
      savingDraft ||
      slideEditLocked() ||
      brandLockRef.current ||
      !sessionBoundApi.isCurrent() ||
      !slideSupported
    )
      return;
    if (JSON.stringify(next.sources) !== JSON.stringify(slideDraft?.sources))
      setMediaRecovery(false);
    setSlideDraft(next);
    setSelectedMedia(next.sources.media.map((ref) => ref.assetId));
    setSelectedSets(next.sources.sets.map((set) => set.setId));
    setSlideError("");
    invalidateQuote();
  };
  const addSlideSources = (sources: SlideSources) => {
    if (!slideDraft) return false;
    const next = appendSlideSources(slideDraft, sources);
    if (!next) {
      setSlideError(
        "Keep existing card text and order. Use sequence removal controls before changing an exact source, and choose at most 50 images.",
      );
      return true;
    }
    changeSlideDraft(next);
    return true;
  };
  const retrySlideCapability = async () => {
    if (capabilityLoading || savingDraft || !sessionBoundApi.isCurrent())
      return;
    const ticket = ++capabilitySequence.current;
    setCapability((previous) =>
      previous ? { ...previous, draftInput: undefined } : null,
    );
    setCapabilityLoading(true);
    try {
      const result = await sessionBoundApi.request<{
        capabilities: Capability[];
      }>("/api/workspaces/:workspaceId/creative/capabilities", {
        cache: "no-store",
      });
      if (!sessionBoundApi.isCurrent() || ticket !== capabilitySequence.current)
        return;
      setCapability(
        result.capabilities.find(
          (row) => row.formatKey === slug && row.modeKey === modeKey,
        ) ?? null,
      );
      setCapabilityError("");
    } catch (cause) {
      if (sessionBoundApi.isCurrent() && ticket === capabilitySequence.current)
        setCapabilityError(apiMessage(cause));
    } finally {
      if (sessionBoundApi.isCurrent() && ticket === capabilitySequence.current)
        setCapabilityLoading(false);
    }
  };
  const unsupportedVideoReferences = hasUnsupportedVideoReferences(
    operation,
    modeKey,
    { media: directMedia, sets: selectedSetSnapshots },
  );
  const directIds = new Set(directMedia.map((item) => item.assetId));
  const selectedSetMembers = new Set(
    selectedSetSnapshots.flatMap((set) =>
      set.members.map((item) => item.assetId),
    ),
  );
  const canSelectSet = (set: MediaSet) => {
    if (selectedSets.includes(set.id)) return true;
    const ids = set.members.map((member) => member.mediaId);
    return (
      selectedSets.length < 10 &&
      ids.length > 0 &&
      ids.length <= 100 &&
      new Set(ids).size === ids.length &&
      ids.every((id) => !directIds.has(id) && !selectedSetMembers.has(id))
    );
  };
  const canSelectMedia = (id: string) =>
    selectedMedia.includes(id) ||
    (selectedMedia.length < 10 && !selectedSetMembers.has(id));
  const reloadMediaChoices = () => {
    if (
      brandLockRef.current ||
      savingDraft ||
      uploadBusy.current ||
      mediaLoading
    )
      return;
    if (!slideDraft) {
      setSelectedMedia([]);
      setSelectedSets([]);
    }
    if (slug === "custom") setCustomSource(null);
    setPreviewUrls({});
    invalidateQuote();
    setSavedVariant(null);
    setDraftError("");
    setMediaReload((value) => value + 1);
  };
  const hasRequiredMedia =
    directMedia.length > 0 ||
    selectedSetSnapshots.some((set) => set.members.length > 0);
  const uploadContext =
    modeKey === "slideshow"
      ? "slideshow_member"
      : modeKey.startsWith("ai:")
        ? "ai_reference"
        : format.needs?.toLowerCase().includes("demo video")
          ? "demo_video"
          : format.needs?.toLowerCase().includes("product image") ||
              format.needs?.toLowerCase().includes("app")
            ? "product_image"
            : "custom";
  const mediaAccept =
    slug === "custom"
      ? customKind === "image"
        ? "image/jpeg,image/png,image/webp"
        : "video/mp4,video/quicktime,.mov"
      : modeKey.startsWith("ai:")
        ? "image/jpeg,image/png,image/webp"
        : requiredMediaType === "video"
          ? "video/mp4,video/quicktime,.mov"
          : requiredMediaType === "image"
            ? "image/jpeg,image/png,image/webp"
            : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,.mov";
  const options = {
    ...(supportsOption("aspectRatio") && modeKey.startsWith("ai:")
      ? { aspectRatio: ratio }
      : {}),
    ...(supportsOption("durationSeconds") && modeKey !== "slideshow"
      ? { durationSeconds: Number(duration) }
      : {}),
    ...(hasWritingLanguage && language && supportsOption("language")
      ? { language }
      : {}),
    ...(supportsOption("captionStyle") ? { captionStyle } : {}),
    ...(supportsOption("mentionBrand")
      ? { mentionBrand: mentionBrand === "Yes" }
      : {}),
  };

  const changeCustomKind = (kind: "image" | "video") => {
    if (kind === customKind) return;
    operationSequence.current++;
    draftController.current?.abort();
    draftController.current = null;
    pageSequence.current++;
    inputRevision.current++;
    setSavingDraft(false);
    setCustomKind(kind);
    setCustomSource(null);
    setCustomNotes("");
    setDraftError("");
    if (!savedCreative) setDraftIdentity((current) => current + 1);
    setDraftError("");
  };

  const changeCustomSearch = (value: string) => {
    if (value === customSearch) return;
    operationSequence.current++;
    draftController.current?.abort();
    draftController.current = null;
    pageSequence.current++;
    pageController.current?.abort();
    pageController.current = null;
    setSavingDraft(false);
    setCustomSource(null);
    setMediaPageLoading(false);
    setDraftError("");
    setCustomSearch(value);
  };

  const startNewCustomDraft = () => {
    operationSequence.current++;
    draftController.current?.abort();
    draftController.current = null;
    inputRevision.current++;
    setDraftIdentity((current) => current + 1);
    setSavedCreative(null);
    setSavedVariant(null);
    setCustomSource(null);
    setSelectedMedia([]);
    setCustomNotes("");
    setTitle(`${format.name} draft`);
    setSavingDraft(false);
    setDraftError("");
    setQuote(null);
    setQuoteError("");
    setPriceLabel("");
    setJob(null);
    setJobError("");
  };

  const saveCustomDraft = async () => {
    if (slug !== "custom") return;
    if (draftController.current || uploadBusy.current) return;
    if (savedCreative && savedCreative.modeKey !== customKind) {
      setDraftError(
        "This saved draft is locked to its original media type. Start a new draft to switch image or video.",
      );
      return;
    }
    const selected = customSource;
    const sourceRecord = selected
      ? media.find(
          (item) =>
            item.id === selected.assetId &&
            item.version === selected.version &&
            item.mediaType === selected.mediaType &&
            item.status === "ready",
        )
      : undefined;
    if (!selected || selected.mediaType !== customKind || !sourceRecord) {
      setDraftError(
        `Select a ready ${customKind} source before saving this draft.`,
      );
      return;
    }
    const capturedOwner = ownerKey;
    const sequence = ++operationSequence.current;
    const controller = new AbortController();
    draftController.current = controller;
    const revision = inputRevision.current;
    const capturedSource = { ...selected };
    const valid = () =>
      isOwnerCurrent(capturedOwner, sequence) &&
      sessionBoundApi.isCurrent?.() === true &&
      inputRevision.current === revision &&
      customSource?.assetId === capturedSource.assetId &&
      customSource.version === capturedSource.version &&
      customKind === capturedSource.mediaType;
    const requestOptions: RequestInit = { signal: controller.signal };
    setSavingDraft(true);
    setDraftError("");
    try {
      let creative = savedCreative;
      if (!creative) {
        if (!valid()) return;
        const result = await sessionBoundApi.request<{
          creative: CreativeDraft;
        }>("/api/workspaces/:workspaceId/creative/creatives", {
          ...requestOptions,
          method: "POST",
          body: JSON.stringify({
            title: title.trim(),
            formatKey: "custom",
            modeKey: customKind,
            origin: { source: "studio" },
          }),
        });
        if (!valid()) return;
        creative = result.creative;
        if (creative.modeKey !== customKind) {
          setDraftError(
            "The saved creative mode did not match the selected source type. Start a new draft before continuing.",
          );
          return;
        }
        setSavedCreative(creative);
      } else if (creative.title !== title.trim()) {
        if (!valid()) return;
        const result = await sessionBoundApi.request<{
          creative: CreativeDraft;
        }>(
          `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}`,
          {
            ...requestOptions,
            method: "PATCH",
            body: JSON.stringify({
              expectedVersion: creative.version,
              title: title.trim(),
            }),
          },
        );
        if (!valid()) return;
        creative = result.creative;
        if (creative.modeKey !== customKind) {
          setDraftError(
            "The saved creative mode changed. Start a new draft before continuing.",
          );
          return;
        }
        setSavedCreative(creative);
      }
      if (!valid()) return;
      const variantResult = await sessionBoundApi.request<{
        variant: VariantDraft;
      }>(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}/variants`,
        {
          ...requestOptions,
          method: "POST",
          body: JSON.stringify({
            input: {
              formatKey: "custom",
              modeKey: customKind,
              media: [
                {
                  assetId: capturedSource.assetId,
                  version: capturedSource.version,
                },
              ],
              notes: customNotes.trim() || null,
            },
          }),
        },
      );
      if (!valid()) return;
      setSavedVariant(variantResult.variant);
      notify(
        "Custom source draft saved to the active workspace. It is not a generated or published result.",
      );
      onSaved();
    } catch (error) {
      if (valid()) setDraftError(apiMessage(error));
    } finally {
      if (draftController.current === controller)
        draftController.current = null;
      if (valid()) setSavingDraft(false);
    }
  };

  const saveDraft = async () => {
    if (staticLeaveConfirm) return;
    if (
      brandLockRef.current ||
      initialSlideBusy.current ||
      (slideDraft && slideRecovery.hasInitialWrite()) ||
      slideSaveUncertain ||
      (slideDraft && slideRecoveryCheck !== "ready")
    )
      return;
    if (slug === "custom") return saveCustomDraft();
    if (
      mediaRecovery ||
      mediaLoading ||
      uploadBusy.current ||
      savingDraft ||
      !writingLanguage.ready
    )
      return;
    if (
      directMedia.length !== selectedMedia.length ||
      selectedSetSnapshots.length !== selectedSets.length
    ) {
      setMediaRecovery(true);
      setDraftError(
        "A selected source is unavailable. Reload media choices before saving.",
      );
      return;
    }
    const chosenIds = [
      ...directMedia.map((item) => item.assetId),
      ...selectedSetSnapshots.flatMap((set) =>
        set.members.map((item) => item.assetId),
      ),
    ];
    if (
      directMedia.length > 10 ||
      selectedSetSnapshots.length > 10 ||
      selectedSetSnapshots.some(
        (set) => !set.members.length || set.members.length > 100,
      ) ||
      new Set(chosenIds).size !== chosenIds.length
    ) {
      setDraftError(
        "Select each asset once, with up to 10 media and 10 nonempty sets.",
      );
      return;
    }
    if (slideDraft) {
      const issue =
        capabilityLoading || !slideSupported
          ? "Slide authoring support must be verified before saving. Text and sources are unchanged."
          : slideDraftProblem(slideDraft) ||
            slideRequestProblem({
              input: {
                formatKey: slug,
                modeKey,
                prompt: prompt.trim(),
                options,
                media: directMedia,
                sets: selectedSetSnapshots,
                slideComposition: slideDraft.composition,
              },
              script: prompt.trim(),
              ...writingLanguage.payload,
            });
      if (issue) {
        setSlideError(issue);
        return;
      }
    }
    if (
      slideDraft &&
      !slideRecovery.put({
        slideDraft,
        title,
        prompt,
        duration,
        captionStyle,
        ratio,
        mentionBrand,
        language: writingLanguage.choice,
        savedSignature: savedSlideSignature,
        creative: savedCreative,
        variant: savedVariant,
        uncertain: slideSaveUncertain,
      })
    ) {
      setSlideError(
        "Page recovery is full or unavailable. Resolve the earlier slide save before starting another request.",
      );
      return;
    }
    const capturedOwner = currentOwner.current;
    const sequence = ++operationSequence.current;
    const valid = () =>
      isOwnerCurrent(capturedOwner, sequence) && sessionBoundApi.isCurrent();
    let savingLinkedVariant = false;
    let knownParent = Boolean(savedCreative?.id);
    let variantDispatched = false;
    const slideTransport = slideDraft
      ? slideRecovery.hold("initial")
      : undefined;
    if (slideTransport && !slideTransport.admitted) {
      setSlideError(
        "Resolve the earlier slide save before starting another request.",
      );
      return;
    }
    if (slideDraft) initialSlideBusy.current = true;
    if (savedCreative) slideTransport?.parentKnown(savedCreative.id);
    const requestRevision = inputRevision.current;
    setSavingDraft(true);
    setDraftError("");
    setQuote(null);
    setQuoteError("");
    setJobIdempotencyKey("");
    try {
      let creative = savedCreative;
      if (!creative) {
        const result = await sessionBoundApi.request<{
          creative: CreativeDraft;
        }>("/api/workspaces/:workspaceId/creative/creatives", {
          method: "POST",
          body: JSON.stringify({
            title: title.trim(),
            formatKey: slug,
            modeKey,
            origin: { source: "studio" },
          }),
        });
        if (!valid()) return;
        creative = result.creative;
        knownParent = Boolean(creative?.id);
        if (creative?.id) slideTransport?.parentKnown(creative.id);
        setSavedCreative(creative);
      } else if (creative.title !== title.trim()) {
        const result = await sessionBoundApi.request<{
          creative: CreativeDraft;
        }>(
          `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              expectedVersion: creative.version,
              title: title.trim(),
            }),
          },
        );
        if (!valid()) return;
        creative = result.creative;
        knownParent = Boolean(creative?.id);
        if (creative?.id) slideTransport?.parentKnown(creative.id);
        setSavedCreative(creative);
      }
      if (
        !valid() ||
        !isQuoteResponseCurrent(requestRevision, inputRevision.current)
      )
        return;
      savingLinkedVariant =
        directMedia.length > 0 || selectedSetSnapshots.length > 0;
      const variantCommand = {
        input: {
          formatKey: slug,
          modeKey,
          prompt: prompt.trim(),
          options,
          media: directMedia,
          sets: selectedSetSnapshots,
          ...(slideDraft ? { slideComposition: slideDraft.composition } : {}),
        },
        ...(modeKey.startsWith("ai:") ? {} : { script: prompt.trim() }),
        ...writingLanguage.payload,
      };
      variantDispatched = true;
      slideTransport?.variantSent();
      const variantResult = await sessionBoundApi.request<{
        variant: VariantDraft;
      }>(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}/variants`,
        {
          method: "POST",
          body: JSON.stringify(variantCommand),
        },
      );
      if (
        !valid() ||
        !isQuoteResponseCurrent(requestRevision, inputRevision.current)
      )
        return;
      if (
        slideDraft &&
        !(await matchesSlideAcknowledgement(
          variantResult.variant,
          creative.id,
          variantCommand,
        ))
      ) {
        if (!valid()) return;
        setSlideSaveUncertain(true);
        setSlideError(
          "The saved slide result could not be verified. Your text is preserved. Check the Studio Library before making another copy; this outcome is uncertain.",
        );
        return;
      }
      if (!valid()) return;
      setSavedVariant({
        ...variantResult.variant,
        supportedOptionKey,
      });
      if (slideDraft) {
        slideRecovery.put({
          slideDraft,
          title,
          prompt,
          duration,
          captionStyle,
          ratio,
          mentionBrand,
          language: writingLanguage.choice,
          savedSignature: slideSignature,
          creative,
          variant: { ...variantResult.variant, supportedOptionKey },
          uncertain: false,
        });
        setSavedSlideSignature(slideSignature);
        slideRecovery.acknowledge();
      }
      notify("Draft saved to the active workspace.");
      onSaved();
    } catch (error) {
      if (!valid()) return;
      if (slideTransport) {
        if (!variantDispatched && knownParent) slideRecovery.acknowledge();
        else if (
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408
        )
          slideRecovery.acknowledge();
        else {
          setSlideSaveUncertain(true);
          setSlideError(
            "The slide save outcome is uncertain. Your text is preserved. Check the Studio Library before making another copy.",
          );
        }
      }
      const languageConflict =
        hasWritingLanguage &&
        error instanceof ApiError &&
        error.status === 409 &&
        error.message === "Workspace writing language changed.";
      if (languageConflict && writingLanguage.choice === "workspace") {
        writingLanguage.rejectDefault();
        invalidateQuote();
      }
      if (
        !languageConflict &&
        savingLinkedVariant &&
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === "CONFLICT" &&
        isQuoteResponseCurrent(requestRevision, inputRevision.current)
      ) {
        setMediaRecovery(true);
        setSavedVariant(null);
        invalidateQuote();
      }
      setDraftError(apiMessage(error));
    } finally {
      slideTransport?.finish();
      initialSlideBusy.current = false;
      if (valid()) setSavingDraft(false);
    }
  };

  const getQuote = async () => {
    if (slideDraft || hasAdvertisedRequirement || brandLockRef.current) return;
    if (!savedCreative || !savedVariant) {
      setQuoteError("Save a draft before requesting a quote.");
      return;
    }
    if (!savedVariantMatchesCapability) {
      setQuoteError(
        "Format settings changed. Save the draft again before requesting a quote.",
      );
      return;
    }
    if (unsupportedVideoReferences) {
      setQuoteError(unsupportedVideoReferencesMessage);
      return;
    }
    if (!modeAvailable) {
      setQuoteError(
        capabilityError ||
          capability?.reason ||
          "No configured model supports this format and mode.",
      );
      return;
    }
    if (requiresMedia && !hasRequiredMedia) {
      setQuoteError(
        requiredMediaType
          ? `Select verified ${requiredMediaType} media before requesting a quote.`
          : "Select verified media before requesting a quote.",
      );
      return;
    }
    if (!prompt.trim()) {
      setQuoteError("Add a prompt or script before requesting a quote.");
      return;
    }
    setQuoting(true);
    setQuoteError("");
    setQuote(null);
    setJobIdempotencyKey("");
    const requestRevision = inputRevision.current;
    try {
      const result = await api.request<Quote>(
        "/api/workspaces/:workspaceId/creative/quotes",
        {
          method: "POST",
          body: JSON.stringify({
            operation,
            creativeId: savedCreative.id,
            variantId: savedVariant.id,
            formatKey: slug,
            modeKey,
            model: modelKey,
            prompt: prompt.trim(),
            options,
            inspiration: [],
            media: directMedia,
            sets: selectedSetSnapshots,
          }),
        },
      );
      if (!isQuoteResponseCurrent(requestRevision, inputRevision.current))
        return;
      setQuote(result);
      setPriceLabel(generationQuotePriceLabel(result.price));
      setJobIdempotencyKey(crypto.randomUUID());
      if (!generationQuotePriceLabel(result.price))
        setQuoteError(
          "Billing returned no displayable authoritative price; approval is disabled.",
        );
    } catch (error) {
      if (isQuoteResponseCurrent(requestRevision, inputRevision.current)) {
        setQuoteError(apiMessage(error));
        setQuote(null);
      }
    } finally {
      setQuoting(false);
    }
  };

  const approveAndGenerate = async () => {
    if (slideDraft || hasAdvertisedRequirement || brandLockRef.current) return;
    if (!quote || !priceLabel || !jobIdempotencyKey) return;
    setApproving(true);
    setQuoteError("");
    try {
      const result = await api.request<{ jobId: string; state: string }>(
        "/api/workspaces/:workspaceId/creative/jobs",
        {
          method: "POST",
          headers: { "Idempotency-Key": jobIdempotencyKey },
          body: JSON.stringify({ quoteId: quote.quoteId, approved: true }),
        },
      );
      setJob({ jobId: result.jobId, executionState: result.state });
      setJobError("");
      notify(
        "Generation request submitted. Status will update from the workspace job record.",
      );
    } catch (error) {
      setJobError(apiMessage(error));
    } finally {
      setApproving(false);
    }
  };

  const onUpload = async (files: File[]) => {
    if (staticLeaveConfirm) return;
    if (
      brandLockRef.current ||
      slideEditLocked() ||
      mediaLoading ||
      mediaRecovery ||
      uploadBusy.current ||
      savingDraft
    )
      return;
    uploadBusy.current = true;
    const capturedOwner = ownerKey;
    const uploadSequence = ++operationSequence.current;
    setUploading(true);
    setMediaActionError("");
    try {
      for (const file of files) {
        try {
          const item = await uploadCreativeMedia(
            sessionBoundApi,
            file,
            uploadContext,
          );
          if (!isOwnerCurrent(capturedOwner, uploadSequence)) return;
          invalidateQuote();
          setMedia((current) =>
            mergeMediaPages(current, [item], slug === "custom"),
          );
          if (slug === "custom") {
            if (item.mediaType !== customKind) {
              setMediaActionError(
                `Choose a ${customKind} file for this Custom source draft.`,
              );
              continue;
            }
            setMediaIdentity(customQueryKey);
            setCustomSource({
              assetId: item.id,
              version: item.version,
              mediaType: item.mediaType,
            });
            inputRevision.current++;
          } else if (!slideDraft) {
            setSelectedMedia((current) => [...new Set([...current, item.id])]);
          }
        } catch (error) {
          if (isOwnerCurrent(capturedOwner, uploadSequence))
            setMediaActionError(apiMessage(error));
          break;
        }
      }
    } finally {
      uploadBusy.current = false;
      if (mounted.current) setUploading(false);
    }
  };

  const showPreview = async (item: CreativeMediaRecord) => {
    try {
      const access = await api.request<{ url: string }>(
        `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(item.id)}/access?version=${encodeURIComponent(String(item.version))}`,
      );
      setMediaActionError("");
      setPreviewUrls((current) => ({ ...current, [item.id]: access.url }));
    } catch (error) {
      setMediaActionError(apiMessage(error));
    }
  };

  const status = job?.executionState ?? job?.state ?? "";
  const result = job?.outputs?.[0];
  const resultUrl = result?.url;
  const resultMediaType = result?.mime.startsWith("image/") ? "image" : "video";
  if (slideRecoveryCheck === "denied" || slideRecovery.denied)
    return (
      <section>
        <p role="alert">
          Access to the saved slide draft is unavailable. Recovered private text
          was cleared from page recovery.
        </p>
        <Button href="/studio/create">Studio</Button>
      </section>
    );

  return (
    <>
      {onStartStatic && (
        <>
          <Button
            disabled={
              savingDraft ||
              uploading ||
              brandCommandLocked ||
              staticLeaveConfirm
            }
            onClick={() => setStaticLeaveConfirm(true)}
          >
            Start separate static text draft
          </Button>
          {staticLeaveConfirm && (
            <div role="dialog" aria-label="Start static text draft">
              <p>
                Start a separate blank static text draft? Current prompt and
                sources will not be copied. Saved variants stay unchanged.
              </p>
              <Button onClick={() => setStaticLeaveConfirm(false)}>
                Keep legacy prompt draft
              </Button>
              <Button
                disabled={savingDraft || uploading}
                onClick={() => {
                  if (
                    sessionBoundApi.isCurrent?.() === true &&
                    !savingDraft &&
                    !uploading &&
                    !brandCommandLocked
                  )
                    onStartStatic();
                }}
              >
                Start blank static text draft
              </Button>
            </div>
          )}
        </>
      )}
      {slideRecoveryCheck === "blocked" && (
        <Button
          onClick={() => {
            slideParentSequence.current++;
            setSlideParentRead(slideParentSequence.current);
          }}
        >
          Retry recovered slide parent readback
        </Button>
      )}
      {slideRecovery.unavailable && (
        <p role="alert">
          The earlier local slide draft could not be restored safely. Check the
          Studio Library for any earlier save before deliberately starting
          another draft.
        </p>
      )}
      {recoveredSlides && (
        <p role="status">
          Recovered slide draft from this page session. Nothing was submitted
          automatically.
        </p>
      )}
      {slideRecoveryCheck !== "ready" && (
        <p role="alert">
          {slideRecoveryCheck === "checking"
            ? "Checking the saved slide draft before further saves."
            : "The saved slide draft could not be verified or changed. Recovered text stays on this page; review the Studio Library before saving another copy."}
        </p>
      )}
      {slug === "slideshow" &&
        (slideSaveUncertain || slideRecovery.write?.kind === "initial") && (
          <p role="alert">
            An earlier slide save may still complete. Check the Studio Library;
            another copy is blocked.
          </p>
        )}
      <div className="builder-top">
        {brandCommandLocked ? (
          <span>Resolve the original request before leaving this draft.</span>
        ) : slideDirty ? (
          <Button
            disabled={slideControlsLocked}
            onClick={() => setLeaveSlides(true)}
          >
            ‹ Studio
          </Button>
        ) : (
          <Button href="/studio/create">‹ Studio</Button>
        )}
        <span className="muted">
          Workspace drafts are saved only when you choose Save draft.
        </span>
      </div>
      <PageHeader
        title={slug === "ai" ? "AI Studio" : format.name}
        description={`${format.description}.`}
      />
      {leaveSlides && (
        <div role="alert">
          <p>
            Leave this unsaved slide draft? Its current card text and order will
            be discarded.
          </p>
          <a
            className="button"
            href="/studio/create"
            onClick={(event) => {
              if (
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                slideRecovery.clear();
                allowSlideLeave.current = true;
              }
            }}
          >
            Leave without saving slides
          </a>
          <Button onClick={() => setLeaveSlides(false)}>
            Keep editing slides
          </Button>
        </div>
      )}
      <div className="builder-layout">
        <div className="builder-form">
          <section className="form-panel">
            <fieldset
              disabled={
                brandCommandLocked || slideControlsLocked || staticLeaveConfirm
              }
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
              <label>
                Draft title
                <input
                  value={title}
                  maxLength={200}
                  onChange={(event) => {
                    if (brandLockRef.current || slideEditLocked()) return;
                    if (slug === "custom") {
                      operationSequence.current++;
                      draftController.current?.abort();
                      draftController.current = null;
                      setSavingDraft(false);
                      setDraftError("");
                      inputRevision.current++;
                    }
                    setTitle(event.target.value);
                  }}
                />
              </label>
              {slug === "custom" ? (
                <>
                  <p className="control-label">Source type</p>
                  <Pills
                    items={["image", "video"]}
                    value={customKind}
                    onChange={(value) =>
                      changeCustomKind(value as "image" | "video")
                    }
                  />
                  {savedCreative && savedCreative.modeKey !== customKind && (
                    <div className="inline-notice" role="alert">
                      This saved draft is locked to {savedCreative.modeKey}.
                      Choose Start new draft to switch source type.
                    </div>
                  )}
                  {savedCreative && (
                    <Button onClick={startNewCustomDraft}>
                      Start new draft
                    </Button>
                  )}
                  <label>
                    Optional notes
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={customNotes}
                      onChange={(event) => {
                        if (brandLockRef.current || slideEditLocked()) return;
                        operationSequence.current++;
                        draftController.current?.abort();
                        draftController.current = null;
                        setSavingDraft(false);
                        setDraftError("");
                        setCustomNotes(event.target.value);
                        inputRevision.current++;
                      }}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    {modeKey.startsWith("ai:") ? "Prompt" : "Script or prompt"}
                    <textarea
                      rows={5}
                      maxLength={10_000}
                      value={prompt}
                      onChange={(event) => {
                        if (brandLockRef.current || slideEditLocked()) return;
                        setPrompt(event.target.value);
                        invalidateQuote();
                      }}
                      placeholder={
                        modeKey.startsWith("ai:")
                          ? "Describe the image or video you want"
                          : "Write your script or describe your idea"
                      }
                    />
                  </label>
                  {supportsOption("aspectRatio") &&
                    modeKey.startsWith("ai:") && (
                      <>
                        <p className="control-label">Aspect ratio</p>
                        <Pills
                          items={["9:16", "1:1", "16:9"]}
                          value={ratio}
                          onChange={(value) => {
                            if (brandLockRef.current || slideEditLocked())
                              return;
                            setRatio(value);
                            invalidateQuote();
                          }}
                        />
                      </>
                    )}
                  {hasWritingLanguage && (
                    <label>
                      Language
                      <select
                        value={writingLanguage.choice}
                        onChange={(event) => {
                          if (brandLockRef.current || slideEditLocked()) return;
                          writingLanguage.choose(event.target.value);
                          invalidateQuote();
                        }}
                      >
                        <option value="workspace">Use workspace default</option>
                        <option value="en">English</option>
                        <option value="es">Spanish</option>
                        <option value="fr">French</option>
                        <option value="de">German</option>
                      </select>
                    </label>
                  )}
                  {hasWritingLanguage && (
                    <div className="muted">
                      {writingLanguage.loading ? (
                        <p>Loading writing language…</p>
                      ) : (
                        writingLanguage.preference && (
                          <p>
                            Workspace default {writingLanguage.preference.name}
                          </p>
                        )
                      )}
                      {writingLanguage.preference &&
                        !writingLanguage.preference.language && (
                          <p>
                            Choose a supported writing language for this draft.
                          </p>
                        )}
                      {writingLanguage.error && (
                        <p role="alert">{writingLanguage.error}</p>
                      )}
                      {(writingLanguage.error ||
                        writingLanguage.review === "reload") && (
                        <Button
                          disabled={writingLanguage.loading || savingDraft}
                          onClick={() => {
                            invalidateQuote();
                            writingLanguage.reload();
                          }}
                        >
                          Reload writing language
                        </Button>
                      )}
                      {writingLanguage.choice === "workspace" &&
                        writingLanguage.review === "confirm" && (
                          <Button
                            disabled={
                              writingLanguage.loading ||
                              !writingLanguage.preference?.language
                            }
                            onClick={() => {
                              invalidateQuote();
                              writingLanguage.confirm();
                            }}
                          >
                            Use current workspace default
                          </Button>
                        )}
                    </div>
                  )}
                  {supportsOption("durationSeconds") &&
                    modeKey !== "slideshow" && (
                      <label>
                        Duration
                        <select
                          value={duration}
                          onChange={(event) => {
                            if (brandLockRef.current || slideEditLocked())
                              return;
                            setDuration(event.target.value);
                            invalidateQuote();
                          }}
                        >
                          <option value="15">15 seconds</option>
                          <option value="30">30 seconds</option>
                          <option value="60">60 seconds</option>
                        </select>
                      </label>
                    )}
                  {supportsOption("captionStyle") && (
                    <label>
                      Caption style
                      <select
                        value={captionStyle}
                        onChange={(event) => {
                          if (brandLockRef.current || slideEditLocked()) return;
                          setCaptionStyle(event.target.value);
                          invalidateQuote();
                        }}
                      >
                        <option>Classic</option>
                        <option>Outline</option>
                        <option>Yellow Pop</option>
                        <option>Off</option>
                      </select>
                    </label>
                  )}
                  {supportsOption("mentionBrand") && (
                    <>
                      <p className="control-label">Mention brand</p>
                      <Pills
                        items={["Yes", "No"]}
                        value={mentionBrand}
                        onChange={(value) => {
                          if (brandLockRef.current || slideEditLocked()) return;
                          setMentionBrand(value);
                          invalidateQuote();
                        }}
                      />
                    </>
                  )}
                  {!capabilityLoading && !capability?.options?.length && (
                    <p className="muted small">
                      No generation options are configured for this format.
                    </p>
                  )}
                </>
              )}
            </fieldset>
          </section>
          <section className="form-panel">
            <fieldset
              disabled={
                brandCommandLocked || slideControlsLocked || staticLeaveConfirm
              }
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
              <h3 className="label">
                {slug === "custom" ? "Choose a source" : "Verified media"}
              </h3>
              <p>
                {slug === "custom"
                  ? "Select one ready image or video from this workspace. The saved draft keeps that exact source reference."
                  : "Select actual workspace media. Unsupported or unverified files are not generation inputs."}
              </p>
              <fieldset
                disabled={
                  mediaLoading || mediaRecovery || uploading || savingDraft
                }
                style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
              >
                <UploadArea
                  label={
                    uploading ? "Uploading and verifying…" : "Upload media"
                  }
                  accept={mediaAccept}
                  onFiles={onUpload}
                />
              </fieldset>
              {mediaActionError && (
                <div className="inline-notice" role="alert">
                  {mediaActionError}
                </div>
              )}
              {slug === "custom" && (
                <label>
                  Find in workspace media
                  <input
                    type="search"
                    value={customSearch}
                    onChange={(event) => changeCustomSearch(event.target.value)}
                  />
                </label>
              )}
              {(slug !== "custom" || mediaIdentity === customQueryKey) &&
                mediaError && (
                  <div className="inline-notice" role="alert">
                    {mediaError}
                    <p>
                      Retrying the lists clears current selections. Uploaded
                      files remain saved.
                    </p>
                    <Button
                      disabled={mediaLoading || uploading || savingDraft}
                      onClick={reloadMediaChoices}
                    >
                      Retry media choices
                    </Button>
                  </div>
                )}
              {mediaLoading ||
              (slug === "custom" && mediaIdentity !== customQueryKey) ? (
                <p role="status">Loading verified media…</p>
              ) : savedMedia.length ? (
                <div className="list-surface">
                  {savedMedia.map((item) => (
                    <div
                      className="info-row"
                      key={`${item.id}:${item.version}`}
                    >
                      {slug === "custom" ? (
                        <input
                          type="radio"
                          aria-label={`Select ${item.mediaType} source version ${item.version}`}
                          name="custom-source"
                          checked={
                            customSource?.assetId === item.id &&
                            customSource.version === item.version
                          }
                          onChange={() => {
                            operationSequence.current++;
                            draftController.current?.abort();
                            draftController.current = null;
                            setSavingDraft(false);
                            setDraftError("");
                            setCustomSource({
                              assetId: item.id,
                              version: item.version,
                              mediaType: item.mediaType as "image" | "video",
                            });
                            inputRevision.current++;
                          }}
                        />
                      ) : (
                        <input
                          type="checkbox"
                          aria-label={`Select media ${item.id} version ${item.version}`}
                          disabled={
                            mediaLoading ||
                            mediaRecovery ||
                            !canSelectMedia(item.id)
                          }
                          checked={
                            slideDraft
                              ? directMedia.some(
                                  (ref) =>
                                    ref.assetId === item.id &&
                                    ref.version === item.version,
                                )
                              : selectedMedia.includes(item.id)
                          }
                          onChange={(event) => {
                            if (brandLockRef.current || slideEditLocked())
                              return;
                            if (
                              event.target.checked &&
                              !canSelectMedia(item.id)
                            )
                              return;
                            if (slideDraft) {
                              if (!event.target.checked) {
                                setSlideError(
                                  "Use Remove slide to review discarding this card text.",
                                );
                                return;
                              }
                              if (
                                directMedia.some(
                                  (ref) => ref.assetId === item.id,
                                )
                              ) {
                                setSlideError(
                                  "Remove the saved exact source before selecting a revised version.",
                                );
                                return;
                              }
                              addSlideSources({
                                media: [
                                  ...directMedia,
                                  { assetId: item.id, version: item.version },
                                ],
                                sets: selectedSetSnapshots,
                              });
                              return;
                            }
                            invalidateQuote();
                            setSelectedMedia((current) =>
                              event.target.checked
                                ? [...new Set([...current, item.id])]
                                : current.filter((id) => id !== item.id),
                            );
                          }}
                        />
                      )}
                      <span>
                        {item.mediaType} · {item.mimeType} ·{" "}
                        {item.bytes.toLocaleString()} bytes
                      </span>
                      {slug !== "custom" && (
                        <Button onClick={() => void showPreview(item)}>
                          Preview
                        </Button>
                      )}
                      {slug !== "custom" &&
                        previewUrls[item.id] &&
                        (item.mediaType === "image" ? (
                          <Image
                            src={previewUrls[item.id]}
                            alt={`Workspace media ${item.id}`}
                            width={600}
                            height={600}
                            unoptimized
                          />
                        ) : (
                          <CreativeVideo src={previewUrls[item.id]} />
                        ))}
                    </div>
                  ))}
                </div>
              ) : !mediaError ? (
                <Empty
                  title={
                    slug === "custom"
                      ? "No ready workspace sources"
                      : "No verified media"
                  }
                  description={
                    slug === "custom"
                      ? "Select a ready image or video from the active workspace to save a source draft."
                      : "Upload or select verified workspace media before using it in a quote."
                  }
                />
              ) : null}
              {mediaIdentity ===
                (slug === "custom" ? customQueryKey : identityKey) &&
                mediaNextCursor && (
                  <Button
                    onClick={() => void loadMore("media")}
                    disabled={mediaPageLoading}
                  >
                    {mediaPageLoading ? "Loading more…" : "Load more"}
                  </Button>
                )}
              {mediaPageErrorOwner.current === customQueryKey &&
                mediaPageError && (
                  <div className="inline-notice" role="alert">
                    {mediaPageError}
                    {mediaNextCursor && (
                      <Button
                        disabled={mediaPageLoading}
                        onClick={() => void loadMore("media")}
                      >
                        Retry page
                      </Button>
                    )}
                  </div>
                )}
              {slug !== "custom" && (
                <p className="muted small">
                  Select each asset once. Choose up to 10 media and 10 nonempty
                  sets.
                </p>
              )}
              {supportedSets.length > 0 && (
                <>
                  <h3 className="label">Saved sets</h3>
                  <div className="list-surface">
                    {supportedSets.map((set) => (
                      <label className="info-row" key={set.id}>
                        <input
                          type="checkbox"
                          disabled={
                            mediaLoading || mediaRecovery || !canSelectSet(set)
                          }
                          checked={
                            slideDraft
                              ? selectedSetSnapshots.some(
                                  (ref) =>
                                    ref.setId === set.id &&
                                    ref.version === set.version,
                                )
                              : selectedSets.includes(set.id)
                          }
                          onChange={(event) => {
                            if (brandLockRef.current || slideEditLocked())
                              return;
                            if (event.target.checked && !canSelectSet(set))
                              return;
                            if (slideDraft) {
                              if (!event.target.checked) {
                                setSlideError(
                                  "Use sequence removal controls to review discarding source-set cards and text.",
                                );
                                return;
                              }
                              if (
                                selectedSetSnapshots.some(
                                  (ref) => ref.setId === set.id,
                                )
                              ) {
                                setSlideError(
                                  "Remove the old exact source set before selecting a revised version.",
                                );
                                return;
                              }
                              addSlideSources({
                                media: directMedia,
                                sets: [
                                  ...selectedSetSnapshots,
                                  {
                                    setId: set.id,
                                    version: set.version,
                                    members: set.members.map((ref) => ({
                                      assetId: ref.mediaId,
                                      version: ref.mediaVersion,
                                    })),
                                  },
                                ],
                              });
                              return;
                            }
                            invalidateQuote();
                            setSelectedSets((current) =>
                              event.target.checked
                                ? [...new Set([...current, set.id])]
                                : current.filter((id) => id !== set.id),
                            );
                          }}
                        />
                        <span>
                          {set.name} · version {set.version} · {set.mediaType} ·{" "}
                          {set.members.length} items
                        </span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {setsPageError && (
                <div className="inline-notice" role="alert">
                  {setsPageError}
                </div>
              )}
              {setsNextCursor && (
                <Button
                  disabled={mediaPageLoading}
                  onClick={() => void loadMore("sets")}
                >
                  {setsPageError ? "Retry sets" : "Load more sets"}
                </Button>
              )}
            </fieldset>
          </section>
          {slug === "slideshow" && (
            <SlideshowDraftEditor
              api={sessionBoundApi}
              draft={slideDraft}
              sources={{ media: directMedia, sets: selectedSetSnapshots }}
              supported={slideSupported}
              disabled={
                slideControlsLocked ||
                savingDraft ||
                uploading ||
                mediaLoading ||
                capabilityLoading
              }
              loading={capabilityLoading}
              onRetry={() => void retrySlideCapability()}
              error={slideError || capabilityError}
              onChange={changeSlideDraft}
            />
          )}
          <section className="form-panel">
            <h3 className="label">
              {slug === "custom" ? "Save source draft" : "Save and generate"}
            </h3>
            {slug === "custom" ? (
              <>
                <p>
                  This saves the selected ready source as a draft. It does not
                  generate or publish media.
                </p>
                <Button
                  className="dark"
                  disabled={
                    savingDraft ||
                    uploading ||
                    !title.trim() ||
                    !customSource ||
                    Boolean(
                      savedCreative && savedCreative.modeKey !== customKind,
                    )
                  }
                  onClick={() => void saveCustomDraft()}
                >
                  {savingDraft
                    ? "Saving draft…"
                    : savedVariant
                      ? "Save a new draft revision"
                      : "Save draft"}
                </Button>
                {savedCreative && (
                  <p className="muted">
                    Saved draft {savedCreative.id} · {savedCreative.modeKey}
                  </p>
                )}
                {draftError && (
                  <div className="inline-notice" role="alert">
                    {draftError}
                  </div>
                )}
              </>
            ) : (
              <>
                <p>
                  Saving a draft does not create a charge. Generation requires a
                  current server quote and your explicit approval.
                </p>
                <Button
                  className="dark"
                  disabled={
                    staticLeaveConfirm ||
                    brandCommandLocked ||
                    slideSaveUncertain ||
                    Boolean(slideDraft && slideRecovery.hasInitialWrite()) ||
                    (Boolean(slideDraft) && slideRecoveryCheck !== "ready") ||
                    savingDraft ||
                    !writingLanguage.ready ||
                    uploading ||
                    mediaRecovery ||
                    mediaLoading ||
                    !title.trim() ||
                    Boolean(
                      slideDraft &&
                        (capabilityLoading ||
                          !slideSupported ||
                          slideDraftProblem(slideDraft)),
                    )
                  }
                  onClick={() => void saveDraft()}
                >
                  {savingDraft
                    ? "Saving draft…"
                    : savedVariant
                      ? "Save a new draft revision"
                      : "Save draft"}
                </Button>
                {savedCreative && (
                  <p className="muted">
                    Saved draft {savedCreative.id} · version{" "}
                    {savedCreative.version}
                  </p>
                )}
                {draftError && (
                  <div className="inline-notice" role="alert">
                    {draftError}
                  </div>
                )}
                {mediaRecovery && (
                  <div className="inline-notice">
                    <p>
                      Selected media or sets changed. Reload choices to clear
                      selections, then select current inputs and save again.
                    </p>
                    <Button
                      disabled={savingDraft || mediaLoading}
                      onClick={reloadMediaChoices}
                    >
                      Reload media choices
                    </Button>
                  </div>
                )}
                {unsupportedVideoReferences && (
                  <p role="status">{unsupportedVideoReferencesMessage}</p>
                )}
                {hasAdvertisedRequirement ||
                (brandCommandLocked && restoredCommand) ? (
                  <>
                    {!modeAvailable && (
                      <p role="status">
                        {capabilityError ||
                          capability?.reason ||
                          "Generation is unavailable for this configured model."}
                      </p>
                    )}
                    <ReviewedBrandGeneration
                      key={`${identityKey}:${brandCommandLocked && restoredCommand ? restoredCommand.model : modelKey}`}
                      api={sessionBoundApi}
                      scopeKey={identityKey}
                      recoveryScope={recoveryScope}
                      builder={
                        savedCreative && savedVariant
                          ? {
                              title,
                              prompt,
                              ratio,
                              duration,
                              captionStyle,
                              mentionBrand,
                              creative: savedCreative,
                              variant: savedVariant,
                            }
                          : null
                      }
                      workspaceId={workspace.id ?? ""}
                      model={
                        brandCommandLocked && restoredCommand
                          ? restoredCommand.model
                          : modelKey
                      }
                      formatKey={slug}
                      modeKey={modeKey}
                      requirement={selectedModel?.inputRequirement}
                      disabled={
                        savingDraft ||
                        uploading ||
                        mediaRecovery ||
                        mediaLoading ||
                        capabilityLoading ||
                        !modeAvailable
                      }
                      draft={
                        savedCreative &&
                        savedVariant &&
                        savedVariantMatchesCapability
                          ? {
                              creativeId: savedCreative.id,
                              variantId: savedVariant.id,
                              prompt: prompt.trim(),
                              options,
                              media: directMedia,
                              sets: selectedSetSnapshots,
                            }
                          : null
                      }
                      onPendingCommandChange={(kind) => {
                        brandLockRef.current = kind !== null;
                        setPendingBrandCommand(kind);
                      }}
                      onJob={(result) => {
                        if (!sessionBoundApi.isCurrent()) return;
                        setConsumedVariantId(savedVariant?.id ?? "");
                        setJob({
                          jobId: result.jobId,
                          executionState: result.state,
                        });
                        setJobError("");
                        notify(
                          "Generation request submitted. Status will update from the workspace job record.",
                        );
                      }}
                    />
                  </>
                ) : (
                  <>
                    <Button
                      disabled={
                        Boolean(slideDraft) ||
                        unsupportedVideoReferences ||
                        !savedVariantMatchesCapability ||
                        !modeAvailable ||
                        quoting ||
                        (requiresMedia && !hasRequiredMedia)
                      }
                      onClick={() => void getQuote()}
                    >
                      {quoting ? "Requesting quote…" : "Get current quote"}
                    </Button>
                    {capabilityError ? (
                      <div className="inline-notice">
                        Generation availability is unavailable.{" "}
                        {capabilityError}
                      </div>
                    ) : (
                      !modeAvailable && (
                        <div className="inline-notice">
                          {slug === "wall-of-text"
                            ? "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled."
                            : capability?.reason ||
                              "No configured provider model is available for this format and mode."}
                        </div>
                      )
                    )}
                    {quote && (
                      <div className="surface">
                        <strong>Server quote</strong>
                        <p>{priceLabel || "Price unavailable"}</p>
                        <p>Expires {formatDate(quote.expiresAt)}</p>
                        <Button
                          className="dark"
                          disabled={!priceLabel || approving}
                          onClick={() => void approveAndGenerate()}
                        >
                          {approving
                            ? "Submitting…"
                            : `Approve and generate · ${priceLabel || "price unavailable"}`}
                        </Button>
                      </div>
                    )}
                    {quoteError && (
                      <div className="inline-notice" role="alert">
                        {quoteError}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </div>
        <section className="builder-preview form-panel">
          <div className="split-heading">
            <div>
              <h2>Your result</h2>
              <small>
                Verified output is shown after the worker commits it.
              </small>
            </div>
          </div>
          {pendingBrandCommand === "job" ? (
            <div className="surface" role="status">
              <strong>Generation request unconfirmed</strong>
              <p>
                Check the original request above before starting another
                generation.
              </p>
            </div>
          ) : job ? (
            <>
              <div className="surface" role="status">
                <strong>Job {job.jobId ?? job.id}</strong>
                <p>{status || "Queued"}</p>
                {job.settlementState && (
                  <p>Settlement · {job.settlementState}</p>
                )}
              </div>
              {jobError && (
                <div className="inline-notice" role="alert">
                  Job status refresh is unavailable: {jobError}
                </div>
              )}
              {resultUrl ? (
                <div className="post-preview">
                  {resultMediaType === "image" ? (
                    <Image
                      src={resultUrl}
                      alt="Verified generated result"
                      width={900}
                      height={900}
                      unoptimized
                    />
                  ) : (
                    <CreativeVideo src={resultUrl} />
                  )}
                  <a
                    className="button"
                    href={resultUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open verified result
                  </a>
                  {result && (
                    <small>
                      Private result link expires in {result.expiresInSeconds}{" "}
                      seconds.
                    </small>
                  )}
                </div>
              ) : (
                <Empty
                  title="No verified result yet"
                  description="Provider acceptance is progress only. Ready requires verified, durable output and settled billing."
                />
              )}
            </>
          ) : (
            <Empty
              title="No generation job"
              description={
                slug === "custom"
                  ? "This is a saved source draft. No generation job or generated output was created."
                  : "Save your inputs, request a quote, and approve its current price to create a job."
              }
            />
          )}
        </section>
      </div>
    </>
  );
}

function getModeKey(
  slug: string,
  queryTab: string | null,
): "ai:image" | "ai:video" | "video" | "image" | "slideshow" | "custom" {
  if (slug === "wall-of-text") return "image";
  if (slug === "slideshow") return "slideshow";
  if (slug === "custom") return "custom";
  if (slug === "ai") return queryTab === "videos" ? "ai:video" : "ai:image";
  return "video";
}

function apiMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Creative API request failed.";
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "date unavailable"
    : date.toLocaleString();
}

function CreativeVideo({ src }: { src: string }) {
  // biome-ignore lint/a11y/useMediaCaption: The workspace media API has no transcript or caption resource.
  return <video src={src} controls />;
}
