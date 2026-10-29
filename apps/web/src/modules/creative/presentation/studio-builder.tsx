"use client";

import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { UploadArea } from "@/components/fastlane/app";
import { type Format, formats } from "@/components/fastlane/data";
import { Button, Empty, PageHeader, Pills } from "@/components/fastlane/ui";
import {
  type CreativeMediaRecord,
  uploadCreativeMedia,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import {
  invalidateGenerationQuote,
  isQuoteResponseCurrent,
} from "./quote-state";

type Capability = {
  formatKey: string;
  modeKey: string;
  available: boolean;
  reason?: string;
  models?: {
    id?: string;
    key?: string;
    model?: string;
    label?: string;
    operation?: "image" | "video";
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

export function StudioBuilder({
  slug,
  notify,
  onSaved,
}: {
  slug: string;
  notify: (message: string) => void;
  onSaved: () => void;
}) {
  const query = useSearchParams();
  const queryTab = query.get("tab");
  const format = formats.find((entry) => entry.slug.split("?")[0] === slug);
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
  const modeKey = getModeKey(slug, queryTab);
  return (
    <StudioBuilderForm
      key={`${slug}:${modeKey}`}
      slug={slug}
      format={format}
      modeKey={modeKey}
      notify={notify}
      onSaved={onSaved}
    />
  );
}

function StudioBuilderForm({
  slug,
  format,
  modeKey,
  notify,
  onSaved,
}: {
  slug: string;
  format: Format;
  modeKey: "ai:image" | "ai:video" | "video" | "slideshow";
  notify: (message: string) => void;
  onSaved: () => void;
}) {
  const api = useWorkspaceApi();
  const operation = modeKey === "ai:image" ? "image" : "video";
  const [title, setTitle] = useState(`${format.name} draft`);
  const [prompt, setPrompt] = useState("");
  const [language, setLanguage] = useState("en");
  const [duration, setDuration] = useState("15");
  const [captionStyle, setCaptionStyle] = useState("Classic");
  const [ratio, setRatio] = useState("9:16");
  const [mentionBrand, setMentionBrand] = useState("Yes");
  const [media, setMedia] = useState<CreativeMediaRecord[]>([]);
  const [mediaSets, setMediaSets] = useState<MediaSet[]>([]);
  const [mediaError, setMediaError] = useState("");
  const [mediaLoading, setMediaLoading] = useState(true);
  const [selectedMedia, setSelectedMedia] = useState<string[]>([]);
  const [selectedSets, setSelectedSets] = useState<string[]>([]);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [savedCreative, setSavedCreative] = useState<CreativeDraft | null>(
    null,
  );
  const [savedVariant, setSavedVariant] = useState<VariantDraft | null>(null);
  const [draftError, setDraftError] = useState("");
  const [capability, setCapability] = useState<Capability | null>(null);
  const [capabilityError, setCapabilityError] = useState("");
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [jobError, setJobError] = useState("");
  const [approving, setApproving] = useState(false);
  const [priceLabel, setPriceLabel] = useState("");
  const [jobIdempotencyKey, setJobIdempotencyKey] = useState("");
  const inputRevision = useRef(0);

  const invalidateQuote = () => {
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
    setMediaLoading(true);
    setCapabilityLoading(true);
    Promise.all([
      api.request<{ media: CreativeMediaRecord[] }>(
        "/api/workspaces/:workspaceId/creative/media?limit=100",
      ),
      api.request<{ sets: MediaSet[] }>(
        "/api/workspaces/:workspaceId/creative/sets?limit=100",
      ),
    ])
      .then(([mediaResult, setResult]) => {
        if (!alive) return;
        setMedia(mediaResult.media ?? []);
        setMediaSets(setResult.sets ?? []);
        setMediaError("");
      })
      .catch((error) => {
        if (!alive) return;
        setMedia([]);
        setMediaSets([]);
        setMediaError(apiMessage(error));
      })
      .finally(() => {
        if (alive) setMediaLoading(false);
      });
    api
      .request<{ capabilities: Capability[] }>(
        "/api/workspaces/:workspaceId/creative/capabilities",
      )
      .then((result) => {
        if (!alive) return;
        setCapability(
          result.capabilities?.find(
            (entry) => entry.formatKey === slug && entry.modeKey === modeKey,
          ) ?? null,
        );
        setCapabilityError("");
      })
      .catch((error) => {
        if (alive) {
          setCapability(null);
          setCapabilityError(apiMessage(error));
        }
      })
      .finally(() => {
        if (alive) setCapabilityLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [api, slug, modeKey]);

  useEffect(() => {
    if (!job?.jobId && !job?.id) return;
    const jobId = job.jobId || job.id;
    if (!jobId) return;
    let alive = true;
    const timer = setInterval(() => {
      api
        .request<{ job?: Job }>(
          `/api/workspaces/:workspaceId/creative/jobs/${encodeURIComponent(jobId)}`,
        )
        .then((result) => {
          if (!alive) return;
          if (result.job) setJob(result.job);
          setJobError("");
        })
        .catch((error) => {
          if (alive) setJobError(apiMessage(error));
        });
    }, 3_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, job?.jobId, job?.id]);

  const modelOptions = capability?.models ?? [];
  const selectedModel = modelOptions.find(
    (model) => model.operation === operation,
  );
  const modelKey =
    selectedModel?.key ?? selectedModel?.id ?? selectedModel?.model ?? "";
  const supportsOption = (key: string) =>
    Boolean(capability?.options?.includes(key));
  const supportedOptionKey = [...(capability?.options ?? [])].sort().join(",");
  const savedVariantMatchesCapability =
    Boolean(savedVariant) &&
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
          item.status === "ready" &&
          (requiredMediaType
            ? item.mediaType === requiredMediaType
            : modeKey.startsWith("ai:") || slug === "slideshow"
              ? item.mediaType === "image"
              : true),
      ),
    [media, modeKey, requiredMediaType, slug],
  );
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
  const selectedSetSnapshots = selectedSets.flatMap((setId) => {
    const set = mediaSets.find((candidate) => candidate.id === setId);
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
  const directMedia = selectedMedia.flatMap((mediaId) => {
    const item = media.find((candidate) => candidate.id === mediaId);
    return item ? [{ assetId: item.id, version: item.version }] : [];
  });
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
  const mediaAccept = modeKey.startsWith("ai:")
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
    ...(supportsOption("language") ? { language } : {}),
    ...(supportsOption("captionStyle") ? { captionStyle } : {}),
    ...(supportsOption("mentionBrand")
      ? { mentionBrand: mentionBrand === "Yes" }
      : {}),
  };

  const saveDraft = async () => {
    const requestRevision = inputRevision.current;
    setSavingDraft(true);
    setDraftError("");
    setQuote(null);
    setQuoteError("");
    setJobIdempotencyKey("");
    try {
      let creative = savedCreative;
      if (!creative) {
        const result = await api.request<{ creative: CreativeDraft }>(
          "/api/workspaces/:workspaceId/creative/creatives",
          {
            method: "POST",
            body: JSON.stringify({
              title: title.trim(),
              formatKey: slug,
              modeKey,
              origin: { source: "studio" },
            }),
          },
        );
        creative = result.creative;
        setSavedCreative(creative);
      } else if (creative.title !== title.trim()) {
        const result = await api.request<{ creative: CreativeDraft }>(
          `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              expectedVersion: creative.version,
              title: title.trim(),
            }),
          },
        );
        creative = result.creative;
        setSavedCreative(creative);
      }
      if (!isQuoteResponseCurrent(requestRevision, inputRevision.current))
        return;
      const variantResult = await api.request<{ variant: VariantDraft }>(
        `/api/workspaces/:workspaceId/creative/creatives/${encodeURIComponent(creative.id)}/variants`,
        {
          method: "POST",
          body: JSON.stringify({
            input: {
              formatKey: slug,
              modeKey,
              prompt: prompt.trim(),
              options,
              media: directMedia,
              sets: selectedSetSnapshots,
            },
            ...(modeKey.startsWith("ai:") ? {} : { script: prompt.trim() }),
            language,
          }),
        },
      );
      if (!isQuoteResponseCurrent(requestRevision, inputRevision.current))
        return;
      setSavedVariant({
        ...variantResult.variant,
        supportedOptionKey,
      });
      notify("Draft saved to the active workspace.");
      onSaved();
    } catch (error) {
      setDraftError(apiMessage(error));
    } finally {
      setSavingDraft(false);
    }
  };

  const getQuote = async () => {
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
      setPriceLabel(quotePrice(result.price));
      setJobIdempotencyKey(crypto.randomUUID());
      if (!quotePrice(result.price))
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
    setUploading(true);
    setMediaError("");
    for (const file of files) {
      try {
        const item = await uploadCreativeMedia(api, file, uploadContext);
        invalidateQuote();
        setMedia((current) => [
          ...current.filter((existing) => existing.id !== item.id),
          item,
        ]);
        setSelectedMedia((current) => [...new Set([...current, item.id])]);
      } catch (error) {
        setMediaError(apiMessage(error));
        break;
      }
    }
    setUploading(false);
  };

  const showPreview = async (item: CreativeMediaRecord) => {
    try {
      const access = await api.request<{ url: string }>(
        `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(item.id)}/access?version=${encodeURIComponent(String(item.version))}`,
      );
      setPreviewUrls((current) => ({ ...current, [item.id]: access.url }));
    } catch (error) {
      setMediaError(apiMessage(error));
    }
  };

  const status = job?.executionState ?? job?.state ?? "";
  const result = job?.outputs?.[0];
  const resultUrl = result?.url;
  const resultMediaType = result?.mime.startsWith("image/") ? "image" : "video";

  return (
    <>
      <div className="builder-top">
        <Button href="/studio/create">‹ Studio</Button>
        <span className="muted">
          Workspace drafts are saved only when you choose Save draft.
        </span>
      </div>
      <PageHeader
        title={slug === "ai" ? "AI Studio" : format.name}
        description={`${format.description}.`}
      />
      <div className="builder-layout">
        <div className="builder-form">
          <section className="form-panel">
            <label>
              Draft title
              <input
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              {modeKey.startsWith("ai:") ? "Prompt" : "Script or prompt"}
              <textarea
                rows={5}
                maxLength={10_000}
                value={prompt}
                onChange={(event) => {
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
            {supportsOption("aspectRatio") && modeKey.startsWith("ai:") && (
              <>
                <p className="control-label">Aspect ratio</p>
                <Pills
                  items={["9:16", "1:1", "16:9"]}
                  value={ratio}
                  onChange={(value) => {
                    setRatio(value);
                    invalidateQuote();
                  }}
                />
              </>
            )}
            {supportsOption("language") && (
              <label>
                Language
                <select
                  value={language}
                  onChange={(event) => {
                    setLanguage(event.target.value);
                    invalidateQuote();
                  }}
                >
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  <option value="de">German</option>
                </select>
              </label>
            )}
            {supportsOption("durationSeconds") && modeKey !== "slideshow" && (
              <label>
                Duration
                <select
                  value={duration}
                  onChange={(event) => {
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
          </section>
          <section className="form-panel">
            <h3 className="label">Verified media</h3>
            <p>
              Select actual workspace media. Unsupported or unverified files are
              not generation inputs.
            </p>
            <UploadArea
              label={uploading ? "Uploading and verifying…" : "Upload media"}
              accept={mediaAccept}
              onFiles={onUpload}
            />
            {mediaError && (
              <div className="inline-notice" role="alert">
                {mediaError}
              </div>
            )}
            {mediaLoading ? (
              <p role="status">Loading verified media…</p>
            ) : mediaError ? null : savedMedia.length ? (
              <div className="list-surface">
                {savedMedia.map((item) => (
                  <div className="info-row" key={item.id}>
                    <input
                      type="checkbox"
                      checked={selectedMedia.includes(item.id)}
                      onChange={(event) => {
                        invalidateQuote();
                        setSelectedMedia((current) =>
                          event.target.checked
                            ? [...new Set([...current, item.id])]
                            : current.filter((id) => id !== item.id),
                        );
                      }}
                    />
                    <span>
                      {item.mediaType} · {item.mimeType} ·{" "}
                      {item.bytes.toLocaleString()} bytes
                    </span>
                    <Button onClick={() => void showPreview(item)}>
                      Preview
                    </Button>
                    {previewUrls[item.id] &&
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
            ) : (
              <Empty
                title="No verified media"
                description="Upload or select verified workspace media before using it in a quote."
              />
            )}
            {supportedSets.length > 0 && (
              <>
                <h3 className="label">Saved sets</h3>
                <div className="list-surface">
                  {supportedSets.map((set) => (
                    <label className="info-row" key={set.id}>
                      <input
                        type="checkbox"
                        checked={selectedSets.includes(set.id)}
                        onChange={(event) => {
                          invalidateQuote();
                          setSelectedSets((current) =>
                            event.target.checked
                              ? [...new Set([...current, set.id])]
                              : current.filter((id) => id !== set.id),
                          );
                        }}
                      />
                      <span>
                        {set.name} · {set.mediaType} · {set.members.length}{" "}
                        items
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </section>
          <section className="form-panel">
            <h3 className="label">Save and generate</h3>
            <p>
              Saving a draft does not create a charge. Generation requires a
              current server quote and your explicit approval.
            </p>
            <Button
              className="dark"
              disabled={savingDraft || !title.trim()}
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
                Saved draft {savedCreative.id} · version {savedCreative.version}
              </p>
            )}
            {draftError && (
              <div className="inline-notice" role="alert">
                {draftError}
              </div>
            )}
            <Button
              disabled={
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
                Generation availability is unavailable. {capabilityError}
              </div>
            ) : (
              !modeAvailable && (
                <div className="inline-notice">
                  {capability?.reason ||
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
          {job ? (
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
              description="Save your inputs, request a quote, and approve its current price to create a job."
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
): "ai:image" | "ai:video" | "video" | "slideshow" {
  if (slug === "slideshow") return "slideshow";
  if (slug === "ai") return queryTab === "videos" ? "ai:video" : "ai:image";
  return "video";
}

function quotePrice(price: Record<string, unknown>) {
  if (typeof price.credits === "number" && Number.isFinite(price.credits))
    return `${price.credits} credits`;
  if (typeof price.amount === "number" && typeof price.currency === "string")
    return `${price.currency} ${price.amount}`;
  return "";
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
