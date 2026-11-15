"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";

type Delivery = {
  operationId: string;
  version: string;
  state: string;
  externalId: string | null;
  reason: string | null;
  canRecheck: boolean;
  canResume: boolean;
  accountingPending: boolean;
};
/** Current workspace/member routes return display facts and allowed action.
 * No provider IDs, client state or response flag authorizes a publication. */
export function PublicationDelivery({ placementId }: { placementId: string }) {
  const workspace = useWorkspace(),
    api = useWorkspaceApi(),
    scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${placementId}`,
    latest = useRef(scope);
  latest.current = scope;
  const [snapshot, setSnapshot] = useState<{
      scope: string;
      value: Delivery;
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const command = useRef<{
    scope: string;
    kind: string;
    version: string;
    key: string;
  } | null>(null);
  const load = useCallback(async () => {
    const captured = scope;
    try {
      const result = await api.request<Delivery>(
        `/api/publishing/workspaces/${workspace.id}/placements/${placementId}/delivery`,
      );
      if (latest.current !== captured) return;
      if (
        !result ||
        typeof result.operationId !== "string" ||
        typeof result.version !== "string" ||
        typeof result.state !== "string"
      )
        throw new Error("delivery_response_unavailable");
      setSnapshot({ scope: captured, value: result });
      setError("");
    } catch {
      if (latest.current === captured)
        setError("Delivery details are unavailable.");
    }
  }, [api, scope, workspace.id, placementId]);
  useEffect(() => {
    setSnapshot(null);
    setError("");
    setBusy(false);
    command.current = null;
    if (workspace.status === "ready") void load();
  }, [workspace.status, load]);
  const delivery = snapshot?.scope === scope ? snapshot.value : null;
  async function action(kind: "recheck" | "resume") {
    if (
      !delivery ||
      (kind === "recheck" ? !delivery.canRecheck : !delivery.canResume)
    )
      return;
    const captured = scope;
    setBusy(true);
    const prior = command.current;
    if (
      !prior ||
      prior.scope !== scope ||
      prior.version !== delivery.version ||
      prior.kind !== kind
    )
      command.current = {
        scope,
        kind,
        version: delivery.version,
        key: crypto.randomUUID(),
      };
    try {
      await api.request(
        `/api/publishing/workspaces/${workspace.id}/placements/${placementId}/${kind}`,
        {
          method: "POST",
          body: JSON.stringify({
            operationId: delivery.operationId,
            expectedVersion: delivery.version,
            requestKey: command.current!.key,
          }),
          headers: { "Content-Type": "application/json" },
        },
      );
      if (latest.current === captured) {
        setError("");
        await load();
      }
    } catch {
      if (latest.current === captured)
        setError(
          "This delivery could not be queued for an observation. Refresh its details.",
        );
    } finally {
      if (latest.current === captured) setBusy(false);
    }
  }
  return (
    <section aria-label="Publication delivery">
      {delivery && (
        <>
          <p>Delivery: {delivery.state.replaceAll("_", " ")}.</p>
          {delivery.externalId && (
            <p>Verified public video: {delivery.externalId}</p>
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
              onClick={() => void action("recheck")}
              disabled={busy}
            >
              Check existing delivery
            </button>
          )}
        </>
      )}
      {delivery?.canResume && (
        <p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void action("resume")}
          >
            Continue approved upload
          </button>{" "}
          This sends the remaining bytes using the original reviewed video and
          upload session.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={() => void load()} disabled={busy}>
        Refresh delivery
      </button>
    </section>
  );
}
