"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import {
  type InstagramEvidenceResponse,
  instagramEvidenceResponseSchema,
} from "../application/instagram-evidence-view";
import {
  type PublicationEvidenceResponse,
  publicationEvidenceResponseSchema,
} from "../application/publication-evidence-view";
import { InstagramOriginalEvidence } from "./instagram-original-evidence";
import { TikTokPublicEvidence } from "./tiktok-public-evidence";

type Delivery = {
  operationId: string;
  version: string;
  state: string;
  externalId: string | null;
  reason: string | null;
  canRecheck: boolean;
  canResume: boolean;
  accountingPending: boolean;
  publicEvidence?: PublicationEvidenceResponse | null;
  instagramEvidence?: InstagramEvidenceResponse;
};
/** Current workspace/member reads supply display facts. Every command repeats
 * genuine server authority; no client flag authorizes content or settlement. */
export function PublicationDelivery({
  placementId,
  refreshKey = "",
  optionalDelivery = false,
}: {
  placementId: string;
  refreshKey?: string | number;
  optionalDelivery?: boolean;
}) {
  const workspace = useWorkspace(),
    api = useWorkspaceApi(),
    readApi = useWorkspaceApi(
      optionalDelivery ? "resource-missing" : undefined,
    ),
    scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${placementId}:${refreshKey}`,
    latest = useRef(scope),
    ordinal = useRef(0);
  latest.current = scope;
  const [snapshot, setSnapshot] = useState<{
      scope: string;
      value: Delivery;
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState("");
  const command = useRef<{
    scope: string;
    kind: string;
    version: string;
    key: string;
  } | null>(null);
  const load = useCallback(async () => {
    const captured = scope,
      n = ++ordinal.current;
    setSnapshot(null);
    setBusy("load");
    try {
      const value = await readApi.request<Delivery>(
        `/api/publishing/workspaces/:workspaceId/placements/${placementId}/delivery`,
      );
      if (
        latest.current !== captured ||
        ordinal.current !== n ||
        readApi.isCurrent?.() === false
      )
        return;
      if (
        !value ||
        typeof value.operationId !== "string" ||
        typeof value.version !== "string" ||
        typeof value.state !== "string"
      )
        throw new Error("delivery_response_unavailable");
      if (value.publicEvidence) {
        value.publicEvidence = publicationEvidenceResponseSchema.parse(
          value.publicEvidence,
        );
        if (
          value.publicEvidence.page.operationId !== value.operationId ||
          value.publicEvidence.page.version !== value.version
        )
          throw new Error("delivery_evidence_changed");
      }
      if (value.instagramEvidence) {
        value.instagramEvidence = instagramEvidenceResponseSchema.parse(
          value.instagramEvidence,
        );
        if (
          value.instagramEvidence.page.operationId !== value.operationId ||
          value.instagramEvidence.page.version !== value.version
        )
          throw new Error("original_evidence_changed");
      }
      setSnapshot({ scope: captured, value });
      setError("");
    } catch {
      if (latest.current === captured && ordinal.current === n)
        setError("Delivery details are unavailable.");
    } finally {
      if (latest.current === captured && ordinal.current === n) setBusy("");
    }
  }, [readApi, scope, placementId]);
  useEffect(() => {
    setSnapshot(null);
    setError("");
    setBusy("");
    command.current = null;
    if (workspace.status === "ready") void load();
  }, [workspace.status, load]);
  const delivery = snapshot?.scope === scope ? snapshot.value : null;
  async function action(kind: "recheck" | "resume") {
    if (
      !delivery ||
      busy ||
      (kind === "recheck" ? !delivery.canRecheck : !delivery.canResume)
    )
      return;
    const captured = scope,
      n = ++ordinal.current;
    setBusy(kind);
    if (
      command.current?.scope !== scope ||
      command.current.version !== delivery.version ||
      command.current.kind !== kind
    )
      command.current = {
        scope,
        kind,
        version: delivery.version,
        key: crypto.randomUUID(),
      };
    try {
      await api.request(
        `/api/publishing/workspaces/:workspaceId/placements/${placementId}/${kind}`,
        {
          method: "POST",
          body: JSON.stringify({
            operationId: delivery.operationId,
            expectedVersion: delivery.version,
            requestKey: command.current.key,
          }),
          headers: { "Content-Type": "application/json" },
        },
      );
      if (latest.current === captured && ordinal.current === n) {
        setError("");
        await load();
      }
    } catch {
      if (latest.current === captured && ordinal.current === n)
        setError(
          "This delivery could not be queued for an observation. Refresh its details.",
        );
    } finally {
      if (latest.current === captured && ordinal.current === n) setBusy("");
    }
  }
  async function moreEvidence() {
    const previous = delivery?.publicEvidence;
    if (!delivery || !previous?.nextCursor || busy) return;
    const captured = scope,
      n = ++ordinal.current;
    setBusy("evidence");
    try {
      const next = publicationEvidenceResponseSchema.parse(
        await api.request(
          `/api/publishing/workspaces/:workspaceId/placements/${placementId}/delivery/evidence?${new URLSearchParams({ cursor: previous.nextCursor })}`,
        ),
      );
      if (
        latest.current !== captured ||
        ordinal.current !== n ||
        api.isCurrent?.() === false
      )
        return;
      if (
        next.page.operationId !== delivery.operationId ||
        next.page.version !== delivery.version
      )
        throw new Error("delivery_evidence_changed");
      const merged = {
        ...next,
        page: {
          ...next.page,
          publicIds: [
            ...new Set([...previous.page.publicIds, ...next.page.publicIds]),
          ],
        },
      };
      setSnapshot({
        scope: captured,
        value: {
          ...delivery,
          publicEvidence: publicationEvidenceResponseSchema.parse(merged),
        },
      });
      setError("");
    } catch {
      if (latest.current === captured && ordinal.current === n) {
        setSnapshot(null);
        setError(
          "Public evidence changed or could not load. Refresh delivery details to read it again.",
        );
      }
    } finally {
      if (latest.current === captured && ordinal.current === n) setBusy("");
    }
  }
  return (
    <section aria-label="Publication delivery">
      {delivery && (
        <>
          <p>Delivery: {delivery.state.replaceAll("_", " ")}.</p>
          {delivery.instagramEvidence && (
            <InstagramOriginalEvidence
              placementId={placementId}
              initial={delivery.instagramEvidence}
            />
          )}
          {delivery.publicEvidence ? (
            <TikTokPublicEvidence
              page={delivery.publicEvidence.page}
              loadingMore={busy === "evidence"}
              onLoadMore={() => void moreEvidence()}
            />
          ) : (
            delivery.externalId && (
              <p>Verified public video: {delivery.externalId}</p>
            )
          )}
          {delivery.accountingPending && (
            <p>
              Pilot post accounting is awaiting its original evidence
              settlement.
            </p>
          )}
          {delivery.reason && <p>{delivery.reason.replaceAll("_", " ")}</p>}
          {delivery.canRecheck && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void action("recheck")}
            >
              Check existing delivery
            </button>
          )}
          {delivery.canResume && (
            <p>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void action("resume")}
              >
                Continue approved upload
              </button>{" "}
              This sends the remaining bytes using the original reviewed video
              and upload session.
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={Boolean(busy)}
        onClick={() => void load()}
      >
        Refresh delivery
      </button>
    </section>
  );
}
