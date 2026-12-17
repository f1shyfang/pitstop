"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import type { CreativeWorkspaceApi } from "../client/workspace-scope";
import {
  hasExactSlideSelection,
  type SlideComposition,
  slideCompositionSchema,
  slideDraftImageMimeTypes,
} from "../domain/slideshow-draft";
import { ExactSourcePreview } from "./exact-source-preview";
export type SlideSources = {
  media: Array<{ assetId: string; version: number }>;
  sets: Array<{
    setId: string;
    version: number;
    members: Array<{ assetId: string; version: number }>;
  }>;
};
export type SlideDraft = {
  composition: SlideComposition;
  sources: SlideSources;
};
const capability = z.object({
  slideComposition: z.object({
    version: z.literal(1),
    maxSlides: z.literal(50),
    maxTextLength: z.literal(5000),
  }),
});
export const supportsSlideDraft = (value: unknown) =>
  capability.safeParse(value).success;
export function slideRequestProblem(command: unknown): string {
  return new TextEncoder().encode(JSON.stringify(command)).length > 224000
    ? "Draft exceeds 224000 UTF-8 bytes. Shorten the text; nothing was truncated."
    : "";
}
export function slideDraftProblem(value: SlideDraft): string {
  return !slideCompositionSchema.safeParse(value.composition).success ||
    !hasExactSlideSelection(value.composition, value.sources)
    ? "Use at most 50 exact selected images, once each, and at most 5000 plain text characters per card. Text and source choices are preserved."
    : slideRequestProblem({
        input: { ...value.sources, slideComposition: value.composition },
      });
}
export function appendSlideSources(
  draft: SlideDraft,
  sources: SlideSources,
): SlideDraft | null {
  const refs = [
    ...sources.media,
    ...sources.sets.flatMap((set) => set.members),
  ];
  if (
    draft.composition.slides.some(
      (slide) =>
        !refs.some(
          (ref) =>
            ref.assetId === slide.media.assetId &&
            ref.version === slide.media.version,
        ),
    )
  )
    return null;
  const old = new Set(
    draft.composition.slides.map((slide) => slide.media.assetId),
  );
  const next = {
    sources,
    composition: {
      version: 1 as const,
      slides: [
        ...draft.composition.slides,
        ...refs
          .filter((ref) => !old.has(ref.assetId))
          .map((media) => ({ media, text: "" })),
      ],
    },
  };
  return slideDraftProblem(next) ? null : next;
}
export function useSlideDiscovery(
  api: CreativeWorkspaceApi,
  scope: string,
  automatic: boolean,
) {
  const [state, setState] = useState<{
    loading: boolean;
    checked: boolean;
    supported: boolean;
    error: string;
  }>({ loading: false, checked: false, supported: false, error: "" });
  const alive = useRef(true),
    sequence = useRef(0),
    busy = useRef(false),
    owner = useRef(scope);
  owner.current = scope;
  const load = useCallback(async () => {
    if (!alive.current || busy.current || api.isCurrent?.() === false) return;
    busy.current = true;
    const ticket = ++sequence.current;
    setState((previous) => ({
      ...previous,
      loading: true,
      supported: false,
      error: "",
    }));
    try {
      const result = await api.request<{
        capabilities: Array<{
          formatKey: string;
          modeKey: string;
          draftInput?: unknown;
        }>;
      }>("/api/workspaces/:workspaceId/creative/capabilities", {
        cache: "no-store",
      });
      if (
        !alive.current ||
        ticket !== sequence.current ||
        api.isCurrent?.() === false
      )
        return;
      setState({
        loading: false,
        checked: true,
        supported: supportsSlideDraft(
          result.capabilities?.find(
            (row) =>
              row.formatKey === "slideshow" && row.modeKey === "slideshow",
          )?.draftInput,
        ),
        error: "",
      });
    } catch (cause) {
      if (
        alive.current &&
        ticket === sequence.current &&
        api.isCurrent?.() !== false
      )
        setState({
          loading: false,
          checked: true,
          supported: false,
          error:
            cause instanceof ApiError
              ? cause.message
              : "Slide authoring support could not be checked. Your draft is unchanged.",
        });
    } finally {
      if (ticket === sequence.current) busy.current = false;
    }
  }, [api]);
  useEffect(() => {
    if (owner.current !== scope) return;
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
      busy.current = false;
    };
  }, [scope]);
  useEffect(() => {
    if (automatic) void load();
  }, [automatic, load]);
  return { ...state, load };
}
export function SlideshowDraftEditor({
  api,
  draft,
  sources,
  supported,
  disabled,
  readOnly = false,
  onChange,
  onRetry,
  loading = false,
  error = "",
}: {
  api: CreativeWorkspaceApi;
  draft?: SlideDraft;
  sources: SlideSources;
  supported: boolean;
  disabled: boolean;
  readOnly?: boolean;
  onChange: (draft: SlideDraft) => void;
  onRetry?: () => void;
  loading?: boolean;
  error?: string;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [picker, setPicker] = useState<{
    open: boolean;
    loading: boolean;
    rows: Array<{ assetId: string; version: number }>;
    cursor: string | null;
    retryCursor?: string | null;
    error: string;
  }>({ open: false, loading: false, rows: [], cursor: null, error: "" });
  const pickerBusy = useRef(false),
    pickerSequence = useRef(0),
    pickerAlive = useRef(true);
  useEffect(() => {
    if (api.isCurrent?.() === false) return;
    pickerAlive.current = true;
    return () => {
      pickerAlive.current = false;
      pickerSequence.current++;
      pickerBusy.current = false;
    };
  }, [api]);
  const current = () => api.isCurrent?.() !== false;
  const editable = !readOnly && supported && !disabled && current();
  const refs = [
    ...sources.media,
    ...sources.sets.flatMap((set) => set.members),
  ];
  const apply = (value: SlideDraft) => {
    if (editable) {
      onChange(value);
      setConfirm(null);
    }
  };
  const remove = (assetId: string, whole = false) => {
    if (!draft) return;
    const set = draft.sources.sets.find((set) =>
      set.members.some((ref) => ref.assetId === assetId),
    );
    const removed = new Set(
      whole && set ? set.members.map((ref) => ref.assetId) : [assetId],
    );
    const selection = {
      media: draft.sources.media.filter((ref) => !removed.has(ref.assetId)),
      sets: draft.sources.sets.filter((value) => value !== set),
    };
    if (set && !whole)
      selection.media.push(
        ...set.members.filter((ref) => !removed.has(ref.assetId)),
      );
    if (selection.media.length > 10) return;
    apply({
      sources: selection,
      composition: {
        version: 1,
        slides: draft.composition.slides.filter(
          (slide) => !removed.has(slide.media.assetId),
        ),
      },
    });
  };
  async function loadImages(cursor: string | null = null) {
    if (!editable || pickerBusy.current) return;
    pickerBusy.current = true;
    const ticket = ++pickerSequence.current;
    setPicker((previous) => ({
      ...previous,
      open: true,
      loading: true,
      error: "",
      retryCursor: cursor,
    }));
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (cursor) query.set("cursor", cursor);
      const result = await api.request<{
        media: Array<{
          id: string;
          version: number;
          status: string;
          mediaType: string;
          mimeType: string;
        }>;
        nextCursor?: string | null;
      }>(`/api/workspaces/:workspaceId/creative/media?${query}`, {
        cache: "no-store",
      });
      if (
        !pickerAlive.current ||
        ticket !== pickerSequence.current ||
        !current()
      )
        return;
      if (
        !Array.isArray(result.media) ||
        (result.nextCursor != null && typeof result.nextCursor !== "string")
      )
        throw Error("Malformed image page");
      const rows = result.media.flatMap((row) => {
        if (
          row.status !== "ready" ||
          row.mediaType !== "image" ||
          !slideDraftImageMimeTypes.some((mime) => mime === row.mimeType)
        )
          return [];
        const ref = z
          .object({
            assetId: z.uuid().toLowerCase(),
            version: z.number().int().positive(),
          })
          .parse({ assetId: row.id, version: row.version });
        return [ref];
      });
      if (cursor && result.nextCursor === cursor)
        throw Error("Image page did not advance");
      setPicker((previous) => {
        const merged = new Map<string, { assetId: string; version: number }>();
        for (const row of [...(cursor ? previous.rows : []), ...rows]) {
          const earlier = merged.get(row.assetId);
          if (!earlier || row.version >= earlier.version)
            merged.set(row.assetId, row);
        }
        return {
          open: true,
          loading: false,
          error: "",
          cursor: result.nextCursor ?? null,
          rows: [...merged.values()],
        };
      });
    } catch (cause) {
      if (pickerAlive.current && ticket === pickerSequence.current && current())
        setPicker((previous) => ({
          ...previous,
          loading: false,
          error:
            cause instanceof ApiError
              ? cause.message
              : "Current images could not be checked. Retry this page; the slide draft is unchanged.",
        }));
    } finally {
      if (ticket === pickerSequence.current) pickerBusy.current = false;
    }
  }
  return (
    <section
      aria-label={readOnly ? "Saved slideshow draft" : "Slideshow draft editor"}
      className="surface field-list"
    >
      <h3>{readOnly ? "Saved slideshow draft" : "Slide sequence"}</h3>
      <p>
        Private input draft only. This does not render, generate, export or
        publish a carousel. Source versions and slide order stay exact.
      </p>
      {!readOnly && !supported && (
        <p role="status">
          Slide authoring unavailable
          {loading ? " while support is checked" : " for this server"}. Existing
          text, sources and legacy script are unchanged.
        </p>
      )}
      {!readOnly && onRetry && (
        <Button disabled={loading || disabled} onClick={onRetry}>
          {loading
            ? "Checking slide authoring…"
            : error
              ? "Retry slide authoring support"
              : "Check slide authoring support"}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      {!draft && !readOnly && supported && (
        <>
          <p>
            Initialize from {refs.length} selected images. The global script is
            kept separately; no card text is inferred.
          </p>
          <Button
            disabled={
              !editable || refs.length > 50 || sources.media.length > 10
            }
            onClick={() =>
              apply({
                sources,
                composition: {
                  version: 1,
                  slides: refs.map((media) => ({ media, text: "" })),
                },
              })
            }
          >
            Initialize slide sequence
          </Button>
          {sources.media.length > 10 && (
            <p role="alert">
              Deselect direct images until at most 10 remain before
              initializing. Uploaded images stay in the Library; no selection is
              truncated.
            </p>
          )}
          {refs.length > 50 && (
            <p role="alert">
              The selected set has more than 50 images. Choose a smaller
              complete set or selection; nothing will be truncated.
            </p>
          )}
        </>
      )}
      {draft && (
        <>
          {!readOnly && supported && (
            <>
              <Button
                disabled={!editable || picker.loading}
                onClick={() => void loadImages()}
              >
                Choose another workspace image
              </Button>
              {picker.open && (
                <section aria-label="Current workspace images">
                  <p>
                    Choose an exact ready image to append a blank card. Existing
                    text and order stay unchanged; an older version is never
                    replaced automatically.
                  </p>
                  {picker.rows.map((row) => {
                    const selected = [
                      ...draft.sources.media,
                      ...draft.sources.sets.flatMap((set) => set.members),
                    ].some((ref) => ref.assetId === row.assetId);
                    return (
                      <div key={`${row.assetId}:${row.version}`}>
                        <p>
                          Image {row.assetId} · version {row.version}
                        </p>
                        <Button
                          disabled={
                            !editable ||
                            picker.loading ||
                            Boolean(picker.error) ||
                            selected ||
                            draft.sources.media.length >= 10 ||
                            draft.composition.slides.length >= 50
                          }
                          onClick={() => {
                            if (
                              !editable ||
                              picker.loading ||
                              picker.error ||
                              selected ||
                              draft.sources.media.length >= 10 ||
                              draft.composition.slides.length >= 50
                            )
                              return;
                            const next = appendSlideSources(draft, {
                              ...draft.sources,
                              media: [...draft.sources.media, row],
                            });
                            if (next) apply(next);
                          }}
                        >
                          Add image {row.assetId} version {row.version}
                        </Button>
                      </div>
                    );
                  })}
                  {!picker.rows.length && !picker.loading && !picker.error && (
                    <p>No compatible ready images in this page.</p>
                  )}
                  {(draft.sources.media.length >= 10 ||
                    draft.composition.slides.length >= 50) && (
                    <p>
                      Use at most 10 direct images and 50 total cards. Choose a
                      smaller complete Library set when needed.
                    </p>
                  )}
                  {picker.error && <p role="alert">{picker.error}</p>}
                  {(picker.error || picker.cursor) && (
                    <Button
                      disabled={!editable || picker.loading}
                      onClick={() =>
                        void loadImages(
                          picker.error
                            ? (picker.retryCursor ?? null)
                            : picker.cursor,
                        )
                      }
                    >
                      {picker.error ? "Retry image page" : "Load more images"}
                    </Button>
                  )}
                  {picker.loading && (
                    <p role="status">Reading current images…</p>
                  )}
                  <Button
                    onClick={() => {
                      pickerSequence.current++;
                      pickerBusy.current = false;
                      setPicker((previous) => ({
                        ...previous,
                        open: false,
                        loading: false,
                      }));
                    }}
                  >
                    Close image choices
                  </Button>
                </section>
              )}
            </>
          )}

          {!readOnly && slideDraftProblem(draft) && (
            <p role="alert">{slideDraftProblem(draft)}</p>
          )}
          <ol
            aria-label={
              readOnly ? "Saved slide sequence" : "Editable slide sequence"
            }
          >
            {draft.composition.slides.map((slide, index) => {
              const sourceSet = draft.sources.sets.find((set) =>
                set.members.some((ref) => ref.assetId === slide.media.assetId),
              );
              const canDetach =
                !sourceSet ||
                draft.sources.media.length + sourceSet.members.length - 1 <= 10;
              return (
                <li key={`${slide.media.assetId}:${slide.media.version}`}>
                  <p>
                    Slide {index + 1} ·{" "}
                    {sourceSet
                      ? `Source set ${sourceSet.setId} version ${sourceSet.version} · member ${sourceSet.members.findIndex((ref) => ref.assetId === slide.media.assetId) + 1}`
                      : "Direct source"}
                  </p>
                  <ExactSourcePreview
                    api={api}
                    source={slide.media}
                    requiredType="image"
                    mimeTypes={slideDraftImageMimeTypes}
                  />
                  {readOnly || !supported ? (
                    <p style={{ whiteSpace: "pre-wrap" }}>
                      {slide.text || "No card text"}
                    </p>
                  ) : (
                    <label>
                      Slide {index + 1} text
                      <textarea
                        value={slide.text}
                        disabled={!editable}
                        maxLength={5000}
                        onChange={(event) =>
                          apply({
                            ...draft,
                            composition: {
                              version: 1,
                              slides: draft.composition.slides.map((value) =>
                                value === slide
                                  ? { ...value, text: event.target.value }
                                  : value,
                              ),
                            },
                          })
                        }
                      />
                    </label>
                  )}
                  {!readOnly && (
                    <>
                      <Button
                        disabled={!editable || index === 0}
                        onClick={() => {
                          if (!editable || index === 0) return;
                          const slides = [...draft.composition.slides];
                          [slides[index - 1], slides[index]] = [
                            slides[index],
                            slides[index - 1],
                          ];
                          apply({
                            ...draft,
                            composition: { version: 1, slides },
                          });
                        }}
                      >
                        Move slide {index + 1} up
                      </Button>
                      <Button
                        disabled={
                          !editable ||
                          index === draft.composition.slides.length - 1
                        }
                        onClick={() => {
                          if (
                            !editable ||
                            index === draft.composition.slides.length - 1
                          )
                            return;
                          const slides = [...draft.composition.slides];
                          [slides[index + 1], slides[index]] = [
                            slides[index],
                            slides[index + 1],
                          ];
                          apply({
                            ...draft,
                            composition: { version: 1, slides },
                          });
                        }}
                      >
                        Move slide {index + 1} down
                      </Button>
                      <Button
                        disabled={!editable}
                        onClick={() => {
                          if (editable) setConfirm(slide.media.assetId);
                        }}
                      >
                        Remove slide {index + 1}
                      </Button>
                      {confirm === slide.media.assetId && (
                        <div role="alert">
                          <p>
                            {sourceSet
                              ? canDetach
                                ? "Remove this card and its text, and detach the remaining exact set members into direct sources in this draft. The Library set stays unchanged."
                                : `This set cannot split into more than 10 direct sources. Removing the set removes all ${sourceSet.members.length} cards and their text from this draft; the Library set stays unchanged.`
                              : "Remove this image and its card text from this draft? Saved variants stay unchanged."}
                          </p>
                          <Button
                            disabled={!editable}
                            onClick={() =>
                              remove(
                                slide.media.assetId,
                                !!sourceSet && !canDetach,
                              )
                            }
                          >
                            {sourceSet && !canDetach
                              ? "Remove entire source set"
                              : sourceSet
                                ? "Remove slide and detach set"
                                : "Confirm remove slide"}
                          </Button>
                          <Button
                            disabled={disabled}
                            onClick={() => setConfirm(null)}
                          >
                            Keep slide
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ol>
          {!draft.composition.slides.length && (
            <p>Blank slide draft. No sources or card text selected.</p>
          )}
          {!readOnly && (
            <>
              <Button
                disabled={!editable}
                onClick={() => {
                  if (editable) setConfirm("clear");
                }}
              >
                Clear slide sequence and sources
              </Button>
              {confirm === "clear" && (
                <div role="alert">
                  <p>
                    Discard all card text and source selections from this draft?
                    Saved variants and Library sets stay unchanged.
                  </p>
                  <Button
                    disabled={!editable}
                    onClick={() =>
                      apply({
                        sources: { media: [], sets: [] },
                        composition: { version: 1, slides: [] },
                      })
                    }
                  >
                    Confirm clear slide draft
                  </Button>
                  <Button disabled={disabled} onClick={() => setConfirm(null)}>
                    Keep slide draft
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
