"use client";

import { z } from "zod";

/** Display facts from the original operation's immutable evidence. The pending
 * server projection must derive these facts; a client flag grants no authority. */
export const tiktokPublicEvidencePageSchema = z
  .strictObject({
    protocol: z.literal("tiktok_public_evidence_view_v1"),
    operationId: z.uuid(),
    version: z.string().regex(/^[1-9][0-9]{0,15}$/u),
    publicIds: z.array(z.string().regex(/^[0-9]{1,20}$/u)).max(100),
    cardinalityAttention: z.boolean(),
    reservationState: z.enum(["held", "captured", "released"]),
    hasMore: z.boolean(),
  })
  .superRefine((page, context) => {
    if (new Set(page.publicIds).size !== page.publicIds.length)
      context.addIssue({ code: "custom", message: "Duplicate public IDs." });
    if (!page.cardinalityAttention && page.publicIds.length > 1)
      context.addIssue({
        code: "custom",
        message: "Multiple direct public IDs require actual attention facts.",
      });
  });
export type TikTokPublicEvidencePage = z.infer<
  typeof tiktokPublicEvidencePageSchema
>;

/** Unmounted successor component. The authenticated, generation-scoped delivery
 * parent will own pagination and clear pages on actor/workspace/version change.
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
