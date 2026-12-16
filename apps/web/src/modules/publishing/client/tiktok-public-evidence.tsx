"use client";

import { tiktokPublicEvidencePageSchema } from "../application/publication-evidence-view";

export { tiktokPublicEvidencePageSchema } from "../application/publication-evidence-view";

/** The authenticated, generation-scoped delivery parent owns pagination and
 * clears pages on actor/workspace/version change.
 * This component has no network, media capability, publishing or quota action. */
export function TikTokPublicEvidence({
  page,
  loadingMore = false,
  onLoadMore,
}: {
  page: unknown;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  const parsed = tiktokPublicEvidencePageSchema.safeParse(page);
  if (!parsed.success)
    return (
      <p role="alert">
        Public video evidence is unavailable. Refresh delivery details.
      </p>
    );
  const evidence = parsed.data;
  return (
    <section aria-label="Known public TikTok videos">
      {evidence.cardinalityAttention && (
        <p role="alert">
          TikTok reported multiple public videos for this original direct
          delivery. New confirmations and content dispatch are blocked while it
          needs review.
        </p>
      )}
      {evidence.publicIds.length ? (
        <ul aria-label="Known public video IDs">
          {evidence.publicIds.map((id) => (
            <li key={id}>
              <code>{id}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p>No verified public video ID is currently available.</p>
      )}
      <p>
        {evidence.reservationState === "held"
          ? "The original pilot post unit remains held."
          : evidence.reservationState === "captured"
            ? "The original pilot post unit is already captured."
            : "The original pilot post unit is released."}
      </p>
      {evidence.hasMore && (
        <>
          <p>More known public video IDs remain to be shown.</p>
          <button
            type="button"
            disabled={loadingMore || !onLoadMore}
            onClick={onLoadMore}
          >
            {loadingMore
              ? "Loading known video IDs…"
              : "Load more known video IDs"}
          </button>
        </>
      )}
    </section>
  );
}
