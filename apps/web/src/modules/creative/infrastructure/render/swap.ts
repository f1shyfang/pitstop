/**
 * Creative-F07 `character-swap`: replace the original subject inside one
 * authorized original clip.
 *
 * The render contract already owns prompt and duration bounds, role
 * validation, layer order, cue timing, effect approval and the composed
 * bytes. This module adds only what the format needs: one pinned original
 * subject reference and one pinned original clip that the port has to
 * resolve, and one injected replacement adapter that returns the swapped clip
 * for exactly those revisions. The composed clip is the baseline the adapter
 * replaces inside the authorized window.
 *
 * Nothing here reads storage, opens a socket or decodes media: the port
 * resolves and composes, the adapter owns any provider call, and an absent
 * adapter fails closed before either is used.
 *
 * The request is snapshotted once, so validation, composition and the adapter
 * all see the same authorized values even if the caller keeps mutating its
 * record.
 */

import {
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceRole,
  type RenderTiming,
  type RenderVisualRole,
  render,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";

/** The catalog slugs this module renders, and nothing else. */
export const formatKeys = ["character-swap"] as const;

export type CharacterSwapFormatKey = (typeof formatKeys)[number];

/** One pinned revision: the canonical asset ID and its positive version. */
export type CharacterSwapPin = Readonly<{ assetId: string; version: number }>;

/**
 * The authorized original subject reference. Its visual role is part of the
 * pin because `RenderPort.resolve` authorizes the exact revision of the asset
 * registered under that role. The reference identifies who is replaced; it is
 * never composited, so it cannot also be one of the input sources.
 */
export type CharacterSwapSubject = CharacterSwapPin &
  Readonly<{ role: RenderVisualRole }>;

/** Half-open span of the clip the replacement may cover. */
export type CharacterSwapWindow = RenderTiming;

/** Everything one replacement adapter is allowed to know about the request. */
export type CharacterSwapAdapterInput = Readonly<{
  /** Authorized original clip revision. */
  clip: CharacterSwapPin;
  /** Authorized original subject reference revision. */
  subject: CharacterSwapPin;
  /** Span the adapter may replace; outside it the baseline is kept. */
  window: RenderTiming;
  /** Output duration the swapped clip must keep, in milliseconds. */
  durationMs: number;
  /** Trimmed creative direction from the contract input. */
  prompt: string;
  /** The composed clip for the same pins that the adapter replaces. */
  baseline: RenderOutput;
}>;

/** What an adapter returns. Only these fields are trusted, and checked. */
export type CharacterSwapResult = Readonly<{
  bytes: Uint8Array;
  mime: "video/mp4";
  durationMs: number;
  /** Identity the adapter claims to have replaced. */
  clip: CharacterSwapPin;
  subject: CharacterSwapPin;
}>;

/**
 * The injected replacement. It owns the provider call; this module never
 * fabricates that work. A workspace without an approved adapter renders
 * nothing.
 */
export interface CharacterSwapAdapter {
  swap(input: CharacterSwapAdapterInput): Promise<CharacterSwapResult>;
}

export type CharacterSwapRequest = Readonly<{
  subject: CharacterSwapSubject;
  /** Absent means no approved replacement capability is bound. */
  adapter?: CharacterSwapAdapter;
  /** Defaults to the whole clip. */
  window?: CharacterSwapWindow;
}>;

const assetIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function canonicalId(assetId: string): string {
  return assetId.trim().toLowerCase();
}

function isVisualRole(role: string): role is RenderVisualRole {
  return (
    typeof role === "string" &&
    Object.hasOwn(renderSourceRoles, role) &&
    renderSourceRoles[role as RenderSourceRole] === "visual"
  );
}

function requireFormatKey(formatKey: string): CharacterSwapFormatKey {
  const requested = typeof formatKey === "string" ? formatKey.trim() : "";
  const match = formatKeys.find((key) => key === requested);
  if (!match) {
    fail("UNSUPPORTED_FORMAT", "This module renders character swaps only.");
  }
  return match;
}

type AuthorizedPins = Readonly<{
  clip: RenderSource;
  subject: CharacterSwapSubject;
}>;

/**
 * Freeze the request once. Validation, the composed baseline and the adapter
 * must agree on the authorized prompt, duration and sources, so a caller that
 * keeps mutating its record cannot authorize one render and hand the adapter
 * another. A value that is not a list is carried across unchanged so the
 * contract still rejects it.
 */
function snapshotInput(input: RenderInput): RenderInput {
  const sources: readonly RenderSourceInput[] = Array.isArray(input.sources)
    ? input.sources.map((source) => ({
        assetId: source?.assetId,
        version: source?.version,
        role: source?.role,
      }))
    : input.sources;
  const captions: readonly RenderCaptionInput[] = Array.isArray(input.captions)
    ? input.captions.map((caption) => ({
        startMs: caption?.startMs,
        endMs: caption?.endMs,
        text: caption?.text,
      }))
    : input.captions;
  const snapshot: RenderInput = {
    formatKey: input.formatKey,
    prompt: input.prompt,
    durationMs: input.durationMs,
    sources,
    captions,
  };
  return Object.freeze(snapshot);
}

/**
 * Static request requirements from the catalog entry: one original source
 * video, one distinct authorized subject reference and a video duration.
 */
function authorizedPins(
  input: RenderInput,
  request: CharacterSwapRequest,
): AuthorizedPins {
  if (!request || typeof request !== "object" || !request.subject) {
    fail("INVALID_SOURCE", "A character swap needs an authorized subject.");
  }
  const { subject } = request;
  const subjectId =
    typeof subject.assetId === "string" ? canonicalId(subject.assetId) : "";
  if (!assetIdPattern.test(subjectId)) {
    fail("INVALID_SOURCE", "The subject needs an authorized asset revision.");
  }
  if (!Number.isSafeInteger(subject.version) || subject.version < 1) {
    fail(
      "INVALID_VERSION",
      "The subject reference needs a pinned positive revision.",
    );
  }
  if (!isVisualRole(subject.role)) {
    fail(
      "INVALID_ROLE",
      "The subject reference is pinned under a visual role.",
    );
  }
  const sources: readonly RenderSourceInput[] = Array.isArray(input.sources)
    ? input.sources
    : [];
  const scenes = sources.filter((source) => source?.role === "scene");
  if (scenes.length === 0) {
    fail("MISSING_LAYER", "A character swap needs one original clip.");
  }
  if (scenes.length > 1) {
    fail("INVALID_ROLE", "A character swap replaces one original clip.");
  }
  const [clip] = scenes;
  const clipId =
    typeof clip.assetId === "string" ? canonicalId(clip.assetId) : "";
  if (!assetIdPattern.test(clipId)) {
    fail("INVALID_SOURCE", "The clip needs an authorized asset revision.");
  }
  if (!Number.isSafeInteger(clip.version) || clip.version < 1) {
    fail("INVALID_VERSION", "The original clip needs a pinned revision.");
  }
  if (
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < renderLimits.minVideoDurationMs ||
    input.durationMs > renderLimits.maxVideoDurationMs
  ) {
    fail(
      "INVALID_DURATION",
      "A character swap renders a 1,000 to 60,000 millisecond video.",
    );
  }
  const composited = sources.some(
    (source) =>
      typeof source?.assetId === "string" &&
      canonicalId(source.assetId) === subjectId,
  );
  if (composited) {
    fail(
      "DUPLICATE_SOURCE",
      "The subject reference is never composited: it cannot be a source.",
    );
  }
  return {
    clip: { assetId: clipId, version: clip.version, role: "scene" },
    subject: {
      assetId: subjectId,
      version: subject.version,
      role: subject.role,
    },
  };
}

function swapWindow(
  durationMs: number,
  window: CharacterSwapWindow | undefined,
): RenderTiming {
  const span = window ?? { startMs: 0, endMs: durationMs };
  const whole =
    Number.isSafeInteger(span.startMs) && Number.isSafeInteger(span.endMs);
  if (
    !whole ||
    span.startMs < 0 ||
    span.endMs <= span.startMs ||
    span.endMs > durationMs
  ) {
    fail(
      "INVALID_TIMING",
      "The replacement window must be a half-open span inside the clip.",
    );
  }
  return { startMs: span.startMs, endMs: span.endMs };
}

/** Authorize one pin by resolving its exact asset, version and role. */
async function resolvePinned(
  port: RenderPort,
  pin: RenderSource,
): Promise<RenderResolvedSource> {
  const resolved = await port.resolve({ ...pin });
  const resolvedId =
    resolved && typeof resolved.assetId === "string"
      ? canonicalId(resolved.assetId)
      : "";
  if (resolvedId !== pin.assetId) {
    fail("UNRESOLVED_SOURCE", "The port did not resolve a pinned revision.");
  }
  if (resolved.version !== pin.version) {
    fail("INVALID_VERSION", "The port resolved a stale revision.");
  }
  if (resolved.role !== pin.role) {
    fail("INVALID_ROLE", "The port resolved a different role.");
  }
  if (!Number.isSafeInteger(resolved.byteLength) || resolved.byteLength < 1) {
    fail("UNRESOLVED_SOURCE", "The port resolved a revision without bytes.");
  }
  return resolved;
}

/**
 * A replacement result is accepted only when it keeps the authorized duration
 * and echoes the two authorized pins. A swapped clip of another length or
 * revision is not this request's output.
 */
function acceptResult(
  result: CharacterSwapResult,
  authorized: Readonly<{
    clip: CharacterSwapPin;
    subject: CharacterSwapPin;
    durationMs: number;
  }>,
): RenderOutput {
  if (!result || !(result.bytes instanceof Uint8Array)) {
    fail("INVALID_OUTPUT", "The replacement adapter returned no clip.");
  }
  if (result.bytes.byteLength === 0) {
    fail("INVALID_OUTPUT", "The replacement adapter returned no clip.");
  }
  if (result.mime !== "video/mp4") {
    fail("INVALID_OUTPUT", "A character replacement returns a video.");
  }
  if (
    !Number.isSafeInteger(result.durationMs) ||
    result.durationMs !== authorized.durationMs
  ) {
    fail(
      "INVALID_OUTPUT",
      "The replacement clip must keep the authorized duration.",
    );
  }
  for (const [name, pin, claimed] of [
    ["clip", authorized.clip, result.clip],
    ["subject", authorized.subject, result.subject],
  ] as const) {
    const claimedId =
      claimed && typeof claimed.assetId === "string"
        ? canonicalId(claimed.assetId)
        : "";
    if (claimedId !== pin.assetId) {
      fail(
        "UNRESOLVED_SOURCE",
        `The replacement clip did not use the authorized ${name}.`,
      );
    }
    if (claimed.version !== pin.version) {
      fail(
        "INVALID_VERSION",
        `The replacement clip used a stale ${name} revision.`,
      );
    }
  }
  return { bytes: result.bytes, mime: result.mime };
}

/**
 * Renders one `character-swap` request. Request problems and a missing
 * adapter are rejected before the port is asked to resolve or compose
 * anything. The port then authorizes both pinned revisions and composes the
 * ordered timeline, and only the injected adapter may replace the subject
 * inside the requested window.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  request: CharacterSwapRequest,
): Promise<RenderOutput> {
  const authorized = snapshotInput(input);
  requireFormatKey(authorized.formatKey);
  const pins = authorizedPins(authorized, request);
  const span = swapWindow(authorized.durationMs, request.window);
  const adapter = request.adapter;
  if (!adapter || typeof adapter.swap !== "function") {
    fail(
      "MISSING_CAPABILITY",
      "No approved character replacement adapter is bound.",
    );
  }
  const subject = await resolvePinned(port, { ...pins.subject });
  if (!subject.mime.startsWith("image/") && subject.mime !== "video/mp4") {
    fail(
      "INVALID_ROLE",
      "The subject reference resolves to a non-visual revision.",
    );
  }
  const clip = await resolvePinned(port, pins.clip);
  if (clip.mime !== "video/mp4") {
    fail("INVALID_SOURCE", "A character swap needs a source video.");
  }
  const baseline = await render(authorized, port);
  if (baseline.mime !== "video/mp4") {
    fail("INVALID_OUTPUT", "A character swap composes a video.");
  }
  const result = await adapter.swap({
    clip: { assetId: pins.clip.assetId, version: pins.clip.version },
    subject: { assetId: pins.subject.assetId, version: pins.subject.version },
    window: span,
    durationMs: authorized.durationMs,
    prompt: authorized.prompt.trim(),
    baseline,
  });
  return acceptResult(result, {
    clip: pins.clip,
    subject: pins.subject,
    durationMs: authorized.durationMs,
  });
}
