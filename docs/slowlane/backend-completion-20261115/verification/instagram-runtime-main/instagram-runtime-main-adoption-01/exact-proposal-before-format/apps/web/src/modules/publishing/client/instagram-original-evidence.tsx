"use client";
import { useRef, useState } from "react";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import {
  instagramEvidenceResponseSchema,
  type InstagramEvidenceResponse,
} from "../application/instagram-evidence-view";
export function InstagramOriginalEvidence({
  placementId,
  initial,
}: {
  placementId: string;
  initial: InstagramEvidenceResponse;
}) {
  const api = useWorkspaceApi(),
    workspace = useWorkspace(),
    scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${placementId}:${initial.page.operationId}:${initial.page.version}:${initial.page.evidenceRevision}`,
    live = useRef(scope);
  live.current = scope;
  const [saved, setSaved] = useState<{
      scope: string;
      value: InstagramEvidenceResponse;
    } | null>(null),
    [pending, setPending] = useState(""),
    [failed, setFailed] = useState("");
  const value = saved?.scope === scope ? saved.value : initial,
    busy = pending === scope;
  async function more() {
    if (!value.nextCursor || busy) return;
    const original = scope;
    setPending(scope);
    setFailed("");
    try {
      const next = instagramEvidenceResponseSchema.parse(
        await api.request(
          `/api/publishing/workspaces/:workspaceId/placements/${placementId}/instagram-evidence?cursor=${encodeURIComponent(value.nextCursor)}`,
        ),
      );
      if (live.current !== original || api.isCurrent?.() === false) return;
      if (
        next.page.operationId !== initial.page.operationId ||
        next.page.version !== initial.page.version ||
        next.page.evidenceRevision !== initial.page.evidenceRevision ||
        next.page.state !== initial.page.state ||
        next.page.reservationState !== initial.page.reservationState
      )
        throw new Error("Original evidence changed. Refresh delivery details.");
      const media = [...value.page.media, ...next.page.media];
      if (
        new Set(media.map((item) => item.id)).size !== media.length ||
        media.length > 20000
      )
        throw new Error("Original evidence changed. Refresh delivery details.");
      setSaved({
        scope: original,
        value: instagramEvidenceResponseSchema.parse({
          page: { ...next.page, media },
          nextCursor: next.nextCursor,
        }),
      });
    } catch {
      if (live.current === original) setFailed(original);
    } finally {
      if (live.current === original) setPending("");
    }
  }
  return (
    <section aria-label="Original Instagram evidence">
      <h4>Original Instagram evidence</h4>
      <p>
        {value.page.state === "original_locator_conflict"
          ? "Conflicting original provider IDs require manual attention. Recorded accounting is preserved; no replacement content will be sent."
          : value.page.state === "public_observed"
            ? "An exact original media ID was observed on the permitted public-only source."
            : "Public delivery has not been confirmed. A returned media ID alone does not prove public delivery."}
      </p>
      <p>
        {value.page.reservationState === "held"
          ? "The original post unit remains pending."
          : value.page.reservationState === "captured"
            ? "The original post unit is recorded as used."
            : "The original post unit is recorded as released."}
      </p>
      <ul>
        {value.page.media.map((item) => (
          <li key={item.id}>
            {item.id} ·{" "}
            {item.publicObserved
              ? "public evidence recorded"
              : "public evidence unconfirmed"}
          </li>
        ))}
      </ul>
      {value.nextCursor && (
        <button type="button" disabled={busy} onClick={() => void more()}>
          Load more original media IDs
        </button>
      )}
      {failed === scope && (
        <p role="alert">
          Evidence changed or became unavailable. Refresh delivery details.
        </p>
      )}
    </section>
  );
}
