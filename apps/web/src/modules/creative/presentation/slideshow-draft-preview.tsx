"use client";

import Image from "next/image";
import { useState } from "react";
import { useWorkspace } from "../client/workspace-client";
import { createVariantSchema } from "../domain/contracts";

export function SlideshowDraftPreview({
  input,
  caption,
}: {
  input: Record<string, unknown>;
  caption?: string;
}) {
  const workspace = useWorkspace();
  const [index, setIndex] = useState(0);
  if (workspace.status !== "ready" || !workspace.id) return null;
  const parsed = createVariantSchema.safeParse({ input });
  if (
    !parsed.success ||
    input.formatKey !== "slideshow" ||
    input.modeKey !== "slideshow"
  )
    return <p role="alert">The saved slide selection is invalid.</p>;

  // Preserve the saved order. Resolving a set again would substitute the
  // current membership or asset versions for those the author selected.
  const { media = [], sets = [] } = parsed.data.input;
  const slides = [...media, ...sets.flatMap((set) => set.members)];
  const current = slides[index];
  if (!current) return <p>This draft has no saved slides.</p>;
  const label = `Draft slide ${index + 1} of ${slides.length}`;
  const src = `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/media/${current.assetId}/preview?version=${current.version}`;
  return (
    <section aria-label="Slideshow draft preview" className="slide-preview">
      <p aria-live="polite" className="muted small">
        {label}
      </p>
      <figure style={{ margin: "8px 0" }}>
        <PrivateSlide key={src} src={src} label={label} />
        {caption && (
          <figcaption
            style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
          >
            {caption}
          </figcaption>
        )}
      </figure>
      {slides.length > 1 && (
        <div className="inline wrap">
          <button
            type="button"
            className="button"
            aria-label="Previous slide"
            disabled={index === 0}
            onClick={() => setIndex(index - 1)}
          >
            Previous
          </button>
          <button
            type="button"
            className="button"
            aria-label="Next slide"
            disabled={index === slides.length - 1}
            onClick={() => setIndex(index + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

function PrivateSlide({ src, label }: { src: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <div className="inline-notice" role="alert">
        <p>This saved image is unavailable.</p>
        <button
          type="button"
          className="button"
          onClick={() => setFailed(false)}
        >
          Retry slide
        </button>
      </div>
    );
  return (
    <Image
      unoptimized
      src={src}
      width={900}
      height={900}
      style={{
        width: "100%",
        height: "auto",
        maxHeight: "50vh",
        objectFit: "contain",
      }}
      alt={label}
      onError={() => setFailed(true)}
    />
  );
}
