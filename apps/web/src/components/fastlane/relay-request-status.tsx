"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import {
  type RelayProposal,
  relayProposal,
} from "@/modules/planning/domain/relay-proposal";

export type RelayRequestStatus = {
  id: string;
  version: number;
  state: string;
  errorCode: string | null;
  cancellationPending: boolean;
  canCancel: boolean;
  proposal?: RelayProposal;
  proposalSelection?: {
    audienceName: string | null;
    angleNames: (string | null)[];
  };
};
export function relayRequestStatus(
  value: unknown,
  id: string,
): RelayRequestStatus {
  const row = value as Partial<RelayRequestStatus> | null;
  if (
    !row ||
    row.id !== id ||
    !Number.isSafeInteger(row.version) ||
    Number(row.version) < 1 ||
    ![
      "pending",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "denied",
      "unavailable",
    ].includes(String(row.state)) ||
    !(row.errorCode === null || typeof row.errorCode === "string") ||
    typeof row.canCancel !== "boolean" ||
    !(
      row.cancellationPending === undefined ||
      typeof row.cancellationPending === "boolean"
    )
  )
    throw new Error(
      "Request status could not be verified. Refresh its current status.",
    );
  const proposal =
    row.state === "succeeded" && row.proposal !== undefined
      ? relayProposal(row.proposal)
      : undefined;
  let proposalSelection: RelayRequestStatus["proposalSelection"];
  if (proposal?.state === "proposed" && proposal.draft.audienceId) {
    const selection = row.proposalSelection;
    const label = (value: unknown, max: number) =>
      typeof value === "string" && value.trim() && [...value].length <= max
        ? value
        : null;
    const ids = proposal.draft.angleIds ?? [];
    const names =
      Array.isArray(selection?.angleNames) &&
      selection.angleNames.length === ids.length
        ? selection.angleNames
        : [];
    proposalSelection = {
      audienceName: label(selection?.audienceName, 160),
      angleNames: ids.map((_, index) => label(names[index], 120)),
    };
  }
  return {
    id,
    version: Number(row.version),
    state: String(row.state),
    errorCode: row.errorCode,
    canCancel: row.canCancel,
    cancellationPending: row.cancellationPending === true,
    ...(proposal ? { proposal } : {}),
    ...(proposalSelection ? { proposalSelection } : {}),
  };
}
function unresolved(state: string, code?: string | null) {
  return (
    state === "pending" ||
    state === "running" ||
    (state === "failed" && code === "OUTCOME_UNKNOWN")
  );
}
function denied(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    [401, 403, 404].includes(Number(error.status))
  );
}
export function RelayRequestStatusPanel({
  requestId,
  threadId,
  initialState,
  initialError,
  knownStatus,
  pendingKey,
  blockedByThread = false,
  onKeyChange,
  onDenied,
  onStatus,
}: {
  requestId: string;
  threadId: string;
  initialState?: string;
  initialError?: string;
  knownStatus?: RelayRequestStatus;
  pendingKey?: string;
  blockedByThread?: boolean;
  onKeyChange?: (id: string, key: string | null) => void;
  onDenied?: (requestId: string) => void;
  onStatus: (status: RelayRequestStatus) => void;
}) {
  const identity = useWorkspace();
  const auth = useAuth();
  const request = usePlanningFetch("resource-denied");
  const ready =
    identity.status === "ready" &&
    Boolean(
      identity.actor?.id &&
        identity.selectedWorkspace?.id &&
        auth.isLoaded &&
        auth.isSignedIn &&
        auth.sessionId,
    );
  const scope = JSON.stringify([
    identity.status,
    identity.actor?.id,
    identity.selectedWorkspace?.id,
    identity.generation,
    identity.selectedWorkspace?.role,
    auth.sessionId,
    ready,
    threadId,
    requestId,
  ]);
  const live = useRef(scope);
  live.current = scope;
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const mounted = useRef(false);
  const callbacks = useRef({ request, onStatus, onDenied, onKeyChange });
  callbacks.current = { request, onStatus, onDenied, onKeyChange };
  const slot = useRef({
    scope,
    latest: knownStatus ?? (null as RelayRequestStatus | null),
    key: pendingKey ?? null,
    write: false,
    read: 0,
    reading: false,
    denied: false,
  });
  if (slot.current.scope !== scope)
    slot.current = {
      scope,
      latest: null,
      key: null,
      write: false,
      read: 0,
      reading: false,
      denied: false,
    };
  const frame = slot.current;
  const pendingDecision = useRef<{
    scope: string;
    id: string;
    version: number;
    action: "accept" | "reject";
    key: string;
  } | null>(null);
  const [view, setView] = useState<{
    scope: string;
    status: RelayRequestStatus | null;
    reading: boolean;
    writing: boolean;
    pending: boolean;
    blocked: boolean;
    proposalVerified: boolean;
    error: string;
  }>({
    scope,
    status: knownStatus ?? null,
    reading: true,
    writing: false,
    pending: Boolean(pendingKey),
    blocked: false,
    proposalVerified: false,
    error: "",
  });
  const current = view.scope === scope ? view : null;
  const valid = useCallback(() => {
    const captured = currentIdentity.current;
    const now = captured.current();
    return (
      mounted.current &&
      live.current === scope &&
      slot.current === frame &&
      ready &&
      now.status === "ready" &&
      now.actor?.id === captured.actor?.id &&
      now.selectedWorkspace?.id === captured.selectedWorkspace?.id &&
      now.generation === captured.generation &&
      now.selectedWorkspace?.role === captured.selectedWorkspace?.role
    );
  }, [frame, ready, scope]);
  const apply = useCallback(
    (status: RelayRequestStatus) => {
      if (!valid()) return;
      const latest = frame.latest;
      if (latest && status.version < latest.version) return;
      if (
        latest &&
        status.version === latest.version &&
        // Owner labels can change without a new Relay request version.
        JSON.stringify({ ...status, proposalSelection: undefined }) !==
          JSON.stringify({ ...latest, proposalSelection: undefined })
      )
        throw new Error(
          "The same request version returned conflicting status. Refresh current status.",
        );
      frame.latest = status;
      frame.denied = false;
      if (
        !unresolved(status.state, status.errorCode) &&
        !status.cancellationPending
      )
        frame.key = null;
      callbacks.current.onKeyChange?.(requestId, frame.key);
      setView((old) => ({
        ...old,
        scope,
        status,
        pending: frame.key !== null,
        blocked: false,
        proposalVerified: true,
        error: "",
      }));
      callbacks.current.onStatus(status);
    },
    [frame, scope, valid, requestId],
  );
  const read = useCallback(
    async (poll = false) => {
      // A timer already queued before effect cleanup must respect a denial.
      if (!valid() || frame.reading || frame.write || (poll && frame.denied))
        return;
      frame.reading = true;
      const sequence = ++frame.read;
      setView((old) => ({ ...old, scope, reading: true, error: "" }));
      try {
        const value = await callbacks.current.request<unknown>(
          `/api/planning/requests/${encodeURIComponent(requestId)}`,
        );
        if (valid() && frame.read === sequence)
          apply(relayRequestStatus(value, requestId));
      } catch (error) {
        if (valid() && frame.read === sequence) {
          if (denied(error)) {
            frame.denied = true;
            callbacks.current.onDenied?.(requestId);
          }
          setView((old) => ({
            ...old,
            scope,
            blocked: denied(error) || old.blocked,
            proposalVerified: false,
            error:
              error instanceof Error
                ? error.message
                : "Request status could not load.",
          }));
        }
      } finally {
        if (valid() && frame.read === sequence) {
          frame.reading = false;
          setView((old) => ({ ...old, reading: false }));
        }
      }
    },
    [apply, frame, requestId, scope, valid],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setView({
      scope,
      status: frame.latest,
      reading: true,
      writing: false,
      pending: frame.key !== null,
      blocked: false,
      proposalVerified: false,
      error: "",
    });
    void read();
  }, [frame, read, scope]);
  // A previously denied request may return through Load older. Its cached
  // row and retry key stay hidden until a fresh authorized response arrives.
  const accessBlocked = blockedByThread || current?.blocked === true;
  const status = current?.status;
  const active = status
    ? unresolved(status.state, status.errorCode) || status.cancellationPending
    : unresolved(initialState ?? "", initialError);
  useEffect(() => {
    if (!ready || !active || accessBlocked) return;
    const timer = setInterval(() => void read(true), 3000);
    return () => clearInterval(timer);
  }, [active, accessBlocked, read, ready]);
  async function cancel() {
    if (
      !valid() ||
      frame.write ||
      frame.denied ||
      accessBlocked ||
      (!frame.key && !frame.latest?.canCancel)
    )
      return;
    frame.key ??= idempotencyKey();
    callbacks.current.onKeyChange?.(requestId, frame.key);
    frame.write = true;
    ++frame.read;
    frame.reading = false;
    setView((old) => ({
      ...old,
      scope,
      writing: true,
      reading: false,
      pending: true,
      error: "",
    }));
    try {
      const result = await callbacks.current.request<unknown>(
        `/api/planning/requests/${encodeURIComponent(requestId)}/cancel`,
        {
          method: "POST",
          headers: { "Idempotency-Key": frame.key },
          body: "{}",
        },
      );
      if (valid()) apply(relayRequestStatus(result, requestId));
    } catch (error) {
      if (valid()) {
        if (denied(error)) {
          frame.denied = true;
          callbacks.current.onDenied?.(requestId);
        }
        setView((old) => ({
          ...old,
          blocked: denied(error) || old.blocked,
          error:
            error instanceof Error
              ? error.message
              : "Cancellation could not be verified. Retry the exact cancellation or refresh status.",
        }));
      }
    } finally {
      if (valid()) {
        frame.write = false;
        setView((old) => ({
          ...old,
          writing: false,
          pending: frame.key !== null,
        }));
      }
    }
  }
  const proposal = current?.proposalVerified ? status?.proposal : undefined;
  const selection =
    proposal?.state === "proposed" ? status?.proposalSelection : undefined;
  const missingSelection = Boolean(
    proposal?.draft.audienceId &&
      (!selection?.audienceName || selection.angleNames.includes(null)),
  );
  async function decide(action: "accept" | "reject") {
    if (
      !valid() ||
      frame.reading ||
      frame.write ||
      frame.denied ||
      accessBlocked ||
      !proposal ||
      proposal.state !== "proposed" ||
      (action === "accept" && missingSelection) ||
      frame.latest?.proposal !== proposal
    )
      return;
    const { id, version } = proposal;
    const pending = pendingDecision.current;
    const key =
      pending?.scope === scope &&
      pending.id === id &&
      pending.version === version &&
      pending.action === action
        ? pending.key
        : idempotencyKey();
    pendingDecision.current = { scope, id, version, action, key };
    frame.write = true;
    setView((old) => ({ ...old, writing: true, error: "" }));
    let refresh = false;
    try {
      await callbacks.current.request<unknown>(
        `/api/planning/proposals/${id}/${action}`,
        {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify({ expectedVersion: version }),
        },
      );
      // Load the authorized status again. The command receipt may be a replay.
      refresh = true;
    } catch (error) {
      if (!valid()) return;
      if (denied(error)) {
        frame.denied = true;
        callbacks.current.onDenied?.(requestId);
      }
      const code =
        error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : 0;
      setView((old) => ({
        ...old,
        blocked: denied(error) || old.blocked,
        proposalVerified: code !== 409 && !denied(error),
        error: denied(error)
          ? "This campaign proposal is unavailable."
          : code === 409
            ? "The proposal changed. Refresh request status to see the decision."
            : code === 422
              ? "The proposed audience or angles are no longer available."
              : code === 429
                ? "This workspace has reached its campaign limit."
                : "The proposal decision could not be confirmed. Refresh request status or retry.",
      }));
    } finally {
      if (valid()) {
        frame.write = false;
        setView((old) => ({ ...old, writing: false }));
        if (refresh) await read();
      }
    }
  }
  const errorCode = status ? status.errorCode : initialError;
  if (!ready || !current) return null;
  return (
    <section aria-label="Relay request status">
      {!accessBlocked && (
        <small role="status">
          {status?.state ?? initialState}
          {errorCode ? ` · ${errorCode}` : ""}
        </small>
      )}
      {!accessBlocked && proposal && (
        <section aria-label="Campaign proposal">
          <strong>Campaign proposal</strong>
          {proposal.draft.objectiveText && (
            <p>{proposal.draft.objectiveText}</p>
          )}
          {selection && (
            <dl>
              <dt>Audience</dt>
              <dd>{selection.audienceName ?? "Audience unavailable"}</dd>
              {selection.angleNames.length > 0 && (
                <>
                  <dt>Selected angles</dt>
                  <dd>
                    <ol>
                      {selection.angleNames.map((name, index) => (
                        <li key={proposal.draft.angleIds?.[index]}>
                          {name ?? "Angle unavailable"}
                        </li>
                      ))}
                    </ol>
                  </dd>
                </>
              )}
            </dl>
          )}
          {proposal.state === "proposed" ? (
            <>
              <p>
                {missingSelection
                  ? "Refresh request status to check unavailable selections before accepting."
                  : "Accepting creates one editable draft. You can review it before approval."}
              </p>
              <button
                type="button"
                disabled={
                  current.reading || current.writing || missingSelection
                }
                onClick={() => void decide("accept")}
              >
                Accept as draft
              </button>
              <button
                type="button"
                disabled={current.reading || current.writing}
                onClick={() => void decide("reject")}
              >
                Reject proposal
              </button>
            </>
          ) : proposal.state === "accepted" ? (
            <a href={`/strategy/campaign/${proposal.acceptedCampaignId}`}>
              Open campaign draft
            </a>
          ) : (
            <p>Proposal {proposal.state}.</p>
          )}
        </section>
      )}
      {!accessBlocked && status?.cancellationPending && (
        <p role="status">
          Cancellation requested. The outcome is unresolved and awaiting
          reconciliation.
        </p>
      )}
      {!accessBlocked && status?.state === "cancelled" && (
        <p role="status">
          The request was cancelled in Planning. A provider call already in
          progress may still finish externally.
        </p>
      )}
      {!accessBlocked && current.pending && !status?.cancellationPending && (
        <p role="status">
          Cancellation is not yet confirmed. Retry the exact cancellation or
          refresh status.
        </p>
      )}
      {current.error && <p role="alert">{current.error}</p>}
      {current.reading && <span role="status">Checking request status…</span>}
      <button
        type="button"
        disabled={current.reading || current.writing}
        onClick={() => void read()}
      >
        {current.error ? "Retry request status" : "Refresh request status"}
      </button>
      {!accessBlocked &&
        ((current.pending && !status?.cancellationPending) ||
          status?.canCancel) && (
          <button
            type="button"
            disabled={current.writing}
            onClick={() => void cancel()}
          >
            {current.pending ? "Retry exact cancellation" : "Cancel request"}
          </button>
        )}
    </section>
  );
}
