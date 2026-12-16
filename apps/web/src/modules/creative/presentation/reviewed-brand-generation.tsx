"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import type { CreativeWorkspaceApi } from "../client/workspace-scope";
import { brandImageInputRequirement } from "../domain/generation-input-requirements";
import { generationQuotePriceLabel } from "./generation-quote-price";
import {
  type BrandBuilderRecovery,
  type BrandRecoveryEntry,
  type BrandRecoveryScope,
  clearBrandRecovery,
  readBrandRecovery,
  retainBrandRecovery,
  setBrandRecoveryBusy,
  subscribeBrandRecovery,
} from "./reviewed-brand-recovery";

const requirementSchema = z.object({
  kind: z.literal("brand_image"),
  imageCount: z.literal(1),
  maxBytes: z.literal(brandImageInputRequirement.maxBytes),
  mimeTypes: z.tuple([
    z.literal("image/jpeg"),
    z.literal("image/png"),
    z.literal("image/webp"),
  ]),
  ordinaryMediaAllowed: z.literal(false),
  setsAllowed: z.literal(false),
});
const version = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const reviewSchema = z
  .object({
    formatKey: z.literal("ai"),
    modeKey: z.literal("ai:image"),
    model: z.string().min(1),
    capabilityVersion: z.string().min(1),
    requirement: requirementSchema,
    eligible: z.boolean(),
    reason: z.string().nullable(),
    brandRef: z.object({
      id: z.uuid(),
      version: z.string().regex(/^(0|[1-9]\d*)$/),
      contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    context: z.object({
      facts: z.array(
        z.object({
          key: z.string(),
          value: z.string(),
          source: z.enum(["user", "extraction"]).optional(),
        }),
      ),
      sellingMode: z.enum(["products", "service"]),
      products: z.array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          priceDisplay: z.string().optional(),
        }),
      ),
      rules: z.object({ do: z.array(z.string()), dont: z.array(z.string()) }),
      serviceDescription: z.string().optional(),
      promotion: z
        .object({ text: z.string(), lastDay: z.string().nullable() })
        .optional(),
      pronunciation: z
        .object({ text: z.string(), confirmed: z.literal(true) })
        .optional(),
    }),
    image: z
      .object({
        assetId: z.uuid(),
        version,
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
        measuredBytes: z
          .number()
          .int()
          .positive()
          .max(brandImageInputRequirement.maxBytes),
        usage: z.string(),
        productId: z.uuid().nullable(),
      })
      .nullable(),
  })
  .refine((value) => value.eligible === (value.image !== null));
type Review = z.infer<typeof reviewSchema>;
const quoteSchema = z.object({
  quoteId: z.uuid(),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  price: z.record(z.string(), z.unknown()),
  expiresAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
});
type Quote = z.infer<typeof quoteSchema>;
type Command = { key: string; body: string };
export type BrandGenerationDraft = {
  creativeId: string;
  variantId: string;
  prompt: string;
  options: Record<string, unknown>;
  media: Array<{ assetId: string; version: number }>;
  sets: Array<{
    setId: string;
    version: number;
    members: Array<{ assetId: string; version: number }>;
  }>;
};
const definitive = (error: unknown) =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.code !== "RECONCILIATION_PENDING";
const safeError = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/** Quote-time review only. Ordinary drafts never acquire an implicit Brand source. */
export function ReviewedBrandGeneration({
  api,
  scopeKey,
  recoveryScope,
  builder,
  workspaceId,
  model,
  formatKey,
  modeKey,
  requirement,
  draft,
  disabled,
  onPendingCommandChange,
  onJob,
}: {
  api: CreativeWorkspaceApi;
  scopeKey: string;
  recoveryScope: BrandRecoveryScope;
  builder: BrandBuilderRecovery | null;
  workspaceId: string;
  model: string;
  formatKey: string;
  modeKey: string;
  requirement: unknown;
  draft: BrandGenerationDraft | null;
  disabled: boolean;
  onPendingCommandChange: (kind: BrandRecoveryEntry["kind"] | null) => void;
  onJob: (job: { jobId: string; state: string }) => void;
}) {
  const recoveryRef = useRef<BrandRecoveryEntry | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [consent, setConsent] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState("");
  const [quoteCommand, setQuoteCommand] = useState<Command | null>(null);
  const [jobCommand, setJobCommand] = useState<Command | null>(null);
  const [sending, setSending] = useState(false);
  const [, tick] = useState(0);
  const quoteRef = useRef<Command | null>(null);
  const jobRef = useRef<Command | null>(null);
  const sendingRef = useRef(false);
  const readingRef = useRef(false);
  const alive = useRef(true);
  const sequence = useRef(0);
  const previewToken = useRef<object | null>(null);
  const recoveryScopeRef = useRef(recoveryScope);
  recoveryScopeRef.current = recoveryScope;
  const callbacks = useRef({ onPendingCommandChange, onJob });
  callbacks.current = { onPendingCommandChange, onJob };
  const owner = JSON.stringify([scopeKey, model, draft]);
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const current = useCallback(
    (captured = owner) =>
      alive.current &&
      ownerRef.current === captured &&
      api.isCurrent?.() !== false,
    [api, owner],
  );
  const displayedPreview = previewToken.current;
  const supported =
    formatKey === "ai" &&
    modeKey === "ai:image" &&
    requirementSchema.safeParse(requirement).success;
  const incompatible =
    !!draft && (draft.media.length > 0 || draft.sets.length > 0);
  const locked = !!quoteCommand || !!jobCommand;
  const price = quote ? generationQuotePriceLabel(quote.price) : "";
  const expired = !!quote && Date.parse(quote.expiresAt) <= Date.now();
  const resetReview = useCallback(() => {
    sequence.current++;
    previewToken.current = null;
    setReview(null);
    setAccepted(false);
    setInspecting(false);
    setPreviewReady(false);
    setPreviewError(false);
    setConsent(false);
    setReadError("");
  }, []);
  useEffect(() => {
    if (ownerRef.current !== owner) return;
    alive.current = true;
    resetReview();
    setQuote(null);
    setError("");
    setReading(false);
    quoteRef.current = null;
    jobRef.current = null;
    sendingRef.current = false;
    readingRef.current = false;
    setQuoteCommand(null);
    setJobCommand(null);
    setSending(false);
    const recovered = readBrandRecovery(recoveryScopeRef.current);
    recoveryRef.current = recovered;
    if (recoveryRef.current) {
      const entry = recoveryRef.current;
      const priorQuote = quoteSchema.safeParse(entry.quote);
      if (priorQuote.success) setQuote(priorQuote.data);
      if (entry.kind === "job") {
        jobRef.current = entry.command;
        setJobCommand(entry.command);
      } else {
        quoteRef.current = entry.command;
        setQuoteCommand(entry.command);
      }
      sendingRef.current = entry.busy;
      setSending(entry.busy);
      setError(
        "An earlier request is unconfirmed. Review its locked command and explicitly retry it; no new request was started.",
      );
    }
    callbacks.current.onPendingCommandChange(recoveryRef.current?.kind ?? null);
    const unsubscribe = subscribeBrandRecovery(() => {
      const entry = recoveryRef.current;
      if (!entry || !current()) return;
      sendingRef.current = entry.busy;
      setSending(entry.busy);
    });
    return () => {
      unsubscribe();
      alive.current = false;
      sequence.current++;
      callbacks.current.onPendingCommandChange(null);
    };
  }, [owner, resetReview, current]);
  useEffect(() => {
    if (!quote) return;
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [quote]);
  async function loadReview() {
    if (
      !current() ||
      readingRef.current ||
      !supported ||
      !draft ||
      disabled ||
      quoteRef.current ||
      jobRef.current ||
      sendingRef.current
    )
      return;
    resetReview();
    readingRef.current = true;
    setQuote(null);
    setError("");
    setReading(true);
    const ticket = sequence.current;
    try {
      const result = reviewSchema.parse(
        await api.request(
          `/api/workspaces/:workspaceId/creative/brand-reference?model=${encodeURIComponent(model)}`,
          { cache: "no-store" },
        ),
      );
      if (!current() || sequence.current !== ticket) return;
      if (result.model !== model || result.brandRef.id !== workspaceId)
        throw Error("Review scope mismatch");
      setReview(result);
    } catch (cause) {
      if (current() && sequence.current === ticket)
        setReadError(
          safeError(
            cause,
            "Brand input could not be verified. Retry this read; your saved draft is unchanged.",
          ),
        );
    } finally {
      if (current() && sequence.current === ticket) {
        readingRef.current = false;
        setReading(false);
      }
    }
  }
  async function sendQuote(command: Command) {
    if (!current() || sendingRef.current || jobRef.current) return;
    const captured = owner;
    if (recoveryRef.current?.busy) return;
    const existingRecovery = readBrandRecovery(recoveryScope);
    if (existingRecovery && existingRecovery.command !== command) return;
    recoveryRef.current = builder
      ? retainBrandRecovery(recoveryScope, {
          model,
          kind: "quote",
          command,
          builder,
          quote: null,
        })
      : null;
    setBrandRecoveryBusy(recoveryRef.current, true);
    quoteRef.current = command;
    setQuoteCommand(command);
    callbacks.current.onPendingCommandChange("quote");
    sendingRef.current = true;
    setSending(true);
    setError("");
    setQuote(null);
    try {
      const result = quoteSchema.parse(
        await api.request("/api/workspaces/:workspaceId/creative/quotes", {
          method: "POST",
          body: command.body,
          headers: { "Idempotency-Key": command.key },
        }),
      );
      if (!current(captured) || quoteRef.current !== command) return;
      clearBrandRecovery(recoveryRef.current);
      recoveryRef.current = null;
      setQuote(result);
      quoteRef.current = null;
      setQuoteCommand(null);
      callbacks.current.onPendingCommandChange(null);
      if (!generationQuotePriceLabel(result.price))
        setError(
          "Billing returned no displayable authoritative price; approval is disabled.",
        );
    } catch (cause) {
      if (!current(captured) || quoteRef.current !== command) return;
      if (definitive(cause)) {
        clearBrandRecovery(recoveryRef.current);
        recoveryRef.current = null;
        quoteRef.current = null;
        setQuoteCommand(null);
        callbacks.current.onPendingCommandChange(null);
        resetReview();
        setError(
          `${safeError(cause, "The quote was rejected.")} Review current Brand input before a new quote.`,
        );
      } else
        setError(
          "Quote outcome unconfirmed. Retry the exact request before making another change.",
        );
    } finally {
      setBrandRecoveryBusy(recoveryRef.current, false);
      if (current(captured)) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }
  function getQuote() {
    if (
      !current() ||
      disabled ||
      sendingRef.current ||
      quoteRef.current ||
      jobRef.current ||
      !supported ||
      !accepted ||
      !review?.eligible ||
      !draft ||
      incompatible
    )
      return;
    void sendQuote({
      key: crypto.randomUUID(),
      body: JSON.stringify({
        operation: "image",
        formatKey: "ai",
        modeKey: "ai:image",
        model,
        ...draft,
        inspiration: [],
        brandRef: review.brandRef,
      }),
    });
  }
  async function submit() {
    if (
      !current() ||
      sendingRef.current ||
      quoteRef.current ||
      (!jobRef.current &&
        (!quote || !price || !accepted || !supported || expired || disabled))
    )
      return;
    if (!jobRef.current && quote && Date.parse(quote.expiresAt) <= Date.now()) {
      tick((value) => value + 1);
      setError("This quote expired. Obtain a current quote before approval.");
      return;
    }
    if (recoveryRef.current?.busy) return;
    const command = jobRef.current ?? {
      key: crypto.randomUUID(),
      body: JSON.stringify({ quoteId: quote?.quoteId, approved: true }),
    };
    const captured = owner;
    const existingRecovery = readBrandRecovery(recoveryScope);
    if (existingRecovery && existingRecovery.command !== command) return;
    recoveryRef.current = builder
      ? retainBrandRecovery(recoveryScope, {
          model,
          kind: "job",
          command,
          builder,
          quote,
        })
      : recoveryRef.current;
    setBrandRecoveryBusy(recoveryRef.current, true);
    jobRef.current = command;
    setJobCommand(command);
    callbacks.current.onPendingCommandChange("job");
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      const result = z
        .object({ jobId: z.uuid(), state: z.string().min(1) })
        .parse(
          await api.request("/api/workspaces/:workspaceId/creative/jobs", {
            method: "POST",
            body: command.body,
            headers: { "Idempotency-Key": command.key },
          }),
        );
      if (!current(captured) || jobRef.current !== command) return;
      clearBrandRecovery(recoveryRef.current);
      recoveryRef.current = null;
      jobRef.current = null;
      setJobCommand(null);
      callbacks.current.onPendingCommandChange(null);
      setQuote(null);
      callbacks.current.onJob(result);
    } catch (cause) {
      if (!current(captured) || jobRef.current !== command) return;
      if (definitive(cause)) {
        clearBrandRecovery(recoveryRef.current);
        recoveryRef.current = null;
        jobRef.current = null;
        setJobCommand(null);
        callbacks.current.onPendingCommandChange(null);
        setQuote(null);
        resetReview();
        setError(
          `${safeError(cause, "The generation request was rejected.")} Review current input and obtain a new quote.`,
        );
      } else
        setError(
          "Generation outcome unconfirmed. Retry the exact generation request; it may already have been accepted.",
        );
    } finally {
      setBrandRecoveryBusy(recoveryRef.current, false);
      if (current(captured)) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }
  return (
    <section
      aria-label="Reviewed Brand image input"
      className="surface field-list"
    >
      <h3>Brand image input</h3>
      <p>
        This model requires one approved Brand image up to 750 KiB. Review its
        exact private image and the Brand context used for this quote. This
        choice is not saved in the ordinary draft; review again after reopening.
      </p>
      {!supported && (
        <p role="alert">
          This model's input requirement is not supported by this client. No
          quote will be requested.
        </p>
      )}
      {!draft && <p>Save the current draft before reviewing Brand input.</p>}
      {incompatible && (
        <p role="status">
          This Brand image contract cannot use ordinary media or sets. Your
          draft keeps those exact choices. Remove them explicitly and save the
          revised draft before quoting.
        </p>
      )}
      <Button
        disabled={!supported || !draft || disabled || reading || locked}
        onClick={() => void loadReview()}
      >
        {reading
          ? "Reading Brand input…"
          : readError
            ? "Retry Brand input read"
            : review
              ? "Refresh Brand input"
              : "Review Brand image input"}
      </Button>
      {readError && <p role="alert">{readError}</p>}
      {review && (
        <>
          <p>
            Brand revision {review.brandRef.version} · model {review.model} ·{" "}
            {review.capabilityVersion}
          </p>
          {review.context.facts.map((fact) => (
            <p key={fact.key}>
              <strong>{fact.key}</strong>: {fact.value} ·{" "}
              {fact.source === "extraction"
                ? "Approved website suggestion"
                : fact.source === "user"
                  ? "Customer supplied"
                  : "Saved Brand fact"}
            </p>
          ))}
          <p>Selling mode: {review.context.sellingMode}</p>
          {review.context.serviceDescription && (
            <p>{review.context.serviceDescription}</p>
          )}
          {review.context.products.map((product) => (
            <p key={JSON.stringify(product)}>
              {product.name} {product.description} {product.priceDisplay}
            </p>
          ))}
          {review.context.rules.do.map((rule) => (
            <p key={`do:${rule}`}>Do: {rule}</p>
          ))}
          {review.context.rules.dont.map((rule) => (
            <p key={`dont:${rule}`}>Avoid: {rule}</p>
          ))}
          {review.context.promotion && (
            <p>
              Offer: {review.context.promotion.text} ·{" "}
              {review.context.promotion.lastDay
                ? `through ${review.context.promotion.lastDay} (UTC)`
                : "no end date"}
            </p>
          )}
          {review.context.pronunciation && (
            <p>Confirmed pronunciation: {review.context.pronunciation.text}</p>
          )}
          {!review.eligible && (
            <p role="status">
              {review.reason ||
                "Current Brand input is not eligible for this image contract."}
            </p>
          )}
          {review.image && (
            <>
              <p>
                Image {review.image.assetId} · Version {review.image.version} ·{" "}
                {review.image.mimeType} · {review.image.measuredBytes} bytes ·{" "}
                {review.image.usage}
                {review.image.productId
                  ? ` · Product ${review.image.productId}`
                  : ""}
              </p>
              <Button
                disabled={locked || disabled || reading}
                onClick={() => {
                  if (
                    !current() ||
                    disabled ||
                    quoteRef.current ||
                    jobRef.current
                  )
                    return;
                  previewToken.current = {};
                  setQuote(null);
                  setInspecting(true);
                  setPreviewReady(false);
                  setPreviewError(false);
                  setConsent(false);
                  setAccepted(false);
                  setPreviewAttempt((value) => value + 1);
                }}
              >
                Inspect exact Brand image
              </Button>
              {inspecting && (
                <Image
                  key={`${sequence.current}:${previewAttempt}`}
                  src={`/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(review.image.assetId)}/preview?version=${encodeURIComponent(review.image.version)}`}
                  alt="Exact Brand reference image"
                  width={640}
                  height={640}
                  unoptimized
                  onLoad={() => {
                    if (
                      current() &&
                      previewToken.current === displayedPreview &&
                      !previewError
                    )
                      setPreviewReady(true);
                  }}
                  onError={() => {
                    if (
                      current() &&
                      previewToken.current === displayedPreview
                    ) {
                      setPreviewReady(false);
                      setPreviewError(true);
                      setConsent(false);
                      setAccepted(false);
                      if (!quoteRef.current && !jobRef.current) setQuote(null);
                    }
                  }}
                />
              )}
              {previewError && (
                <p role="alert">
                  The exact private image preview is unavailable. Inspect it
                  again to retry; no source is substituted.
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={!previewReady || locked || disabled}
                  onChange={(event) => {
                    if (
                      !previewReady ||
                      disabled ||
                      quoteRef.current ||
                      jobRef.current ||
                      !current()
                    )
                      return;
                    setConsent(event.target.checked);
                    setAccepted(false);
                    setQuote(null);
                  }}
                />
                I reviewed this exact Brand image and context
              </label>
              <Button
                disabled={!previewReady || !consent || locked || disabled}
                onClick={() => {
                  if (
                    current() &&
                    !disabled &&
                    previewReady &&
                    consent &&
                    !quoteRef.current &&
                    !jobRef.current
                  ) {
                    setAccepted(true);
                    setQuote(null);
                    setError("");
                  }
                }}
              >
                Use reviewed Brand input
              </Button>
              {accepted && (
                <p role="status">Exact Brand input reviewed for this quote.</p>
              )}
            </>
          )}
        </>
      )}
      <Button
        disabled={
          !supported ||
          !accepted ||
          !draft ||
          incompatible ||
          disabled ||
          locked ||
          reading
        }
        onClick={getQuote}
      >
        Get current quote
      </Button>
      {(quoteCommand || jobCommand) && recoveryRef.current && (
        <p>
          Original request model: {recoveryRef.current.model}. Retry reconciles
          only that locked command.
        </p>
      )}
      {quoteCommand && (
        <>
          <p role="status">
            The original quote request is locked until its outcome is confirmed.
          </p>
          <Button
            disabled={sending}
            onClick={() => void sendQuote(quoteCommand)}
          >
            {sending ? "Requesting quote…" : "Retry exact quote request"}
          </Button>
        </>
      )}
      {quote && (
        <div className="surface">
          <strong>Server quote</strong>
          <p>{price || "Price unavailable"}</p>
          <p>Expires {new Date(quote.expiresAt).toLocaleString()}</p>
          {expired && (
            <p role="status">
              {jobCommand
                ? "The original quote expired; retry only the earlier generation request."
                : "This quote expired. Obtain a current quote before approval."}
            </p>
          )}
          <Button
            disabled={
              !price ||
              (!jobCommand &&
                (!accepted || !supported || expired || disabled)) ||
              sending
            }
            onClick={() => void submit()}
          >
            {sending
              ? "Submitting…"
              : jobCommand
                ? "Retry exact generation request"
                : `Approve and generate · ${price || "price unavailable"}`}
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
