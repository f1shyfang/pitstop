"use client";

import { useAuth } from "@clerk/nextjs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { idempotencyKey, usePlanningFetch } from "../client/api";

type CampaignIdentity = {
  id: string;
  version: number;
  state: "draft" | "review" | "approved" | "archived";
};
type Research = {
  campaignId: string;
  campaignVersion: number;
  researchEpoch: number;
  use: null | {
    version: number;
    opportunityId: string;
    opportunityVersion: number;
    insightId: string;
    insightVersion: number;
    audienceId: string;
    audienceVersion: number;
    state: "current" | "stale" | "revoked";
    available: boolean;
  };
};
export type ResearchReadiness = {
  campaignId: string;
  version: number;
  audienceId: string | null;
  owner: boolean;
  isCurrent: () => boolean;
  readAfterSave: (version: number, audienceId: string) => Promise<boolean>;
};
type Intent = { key: string; body: string; expectedVersion: number };
function checked(value: Research, id: string): Research {
  if (
    !value ||
    value.campaignId !== id ||
    !Number.isSafeInteger(value.campaignVersion) ||
    value.campaignVersion < 1 ||
    !Number.isSafeInteger(value.researchEpoch) ||
    value.researchEpoch < 0 ||
    (value.use !== null &&
      (!value.use ||
        !["current", "stale", "revoked"].includes(value.use.state) ||
        typeof value.use.available !== "boolean" ||
        ![
          value.use.version,
          value.use.opportunityVersion,
          value.use.insightVersion,
          value.use.audienceVersion,
        ].every((n) => Number.isSafeInteger(n) && n > 0) ||
        ![
          value.use.opportunityId,
          value.use.insightId,
          value.use.audienceId,
        ].every((id) => typeof id === "string" && id.length > 0)))
  )
    throw new Error("Research readback did not match this campaign.");
  return value;
}
function statusOf(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error
    ? Number(error.status)
    : 0;
}
export function CampaignResearchPanel<T extends CampaignIdentity>({
  campaign,
  recoverChoices,
  dirty,
  blocked,
  onLockChange,
  onReadinessChange,
  onDetached,
  onReload,
}: {
  campaign: T;
  recoverChoices?: boolean;
  dirty: boolean;
  blocked: boolean;
  onLockChange: (locked: boolean) => void;
  onReadinessChange?: (readiness: ResearchReadiness | null) => void;
  onDetached: (version: number) => void;
  onReload: (current: T, keepChoices?: boolean) => void;
}) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const request = usePlanningFetch();
  const ready =
    workspace.status === "ready" &&
    Boolean(
      workspace.actor?.id &&
        workspace.selectedWorkspace?.id &&
        auth.isLoaded &&
        auth.isSignedIn &&
        auth.sessionId,
    );
  const scope = JSON.stringify([
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.generation,
    workspace.selectedWorkspace?.role,
    auth.sessionId,
    ready,
    campaign.id,
  ]);
  const owner = ready && workspace.selectedWorkspace?.role === "owner";
  const live = useRef(scope);
  live.current = scope;
  const identity = useRef(workspace);
  identity.current = workspace;
  const mounted = useRef(false);
  const sequence = useRef(0);
  const flight = useRef(false);
  const command = useRef<Intent | null>(null);
  const props = useRef({
    campaign,
    dirty,
    blocked,
    onLockChange,
    onDetached,
    onReload,
  });
  props.current = {
    campaign,
    dirty,
    blocked,
    onLockChange,
    onDetached,
    onReload,
  };
  const requestRef = useRef(request);
  requestRef.current = request;
  const [result, setResult] = useState<{
    scope: string;
    value: Research;
  } | null>(null);
  const [stateScope, setStateScope] = useState(scope);
  const [loading, setLoading] = useState(false);
  const [writing, setWriting] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"detach" | "reload" | null>(null);
  const path = `/api/planning/campaigns/${encodeURIComponent(campaign.id)}`;
  const valid = useCallback(() => {
    const captured = identity.current;
    const current = captured.current?.() ?? captured;
    return (
      mounted.current &&
      live.current === scope &&
      props.current.campaign.id === campaign.id &&
      current.status === "ready" &&
      current.actor?.id === captured.actor?.id &&
      current.generation === captured.generation &&
      current.selectedWorkspace?.id === captured.selectedWorkspace?.id &&
      current.selectedWorkspace?.role === captured.selectedWorkspace?.role
    );
  }, [scope, campaign.id]);
  // A review save and the panel must use the same readback for that version.
  const postSave = useRef<{
    scope: string;
    version: number;
    response: Promise<Research>;
  } | null>(null);
  const readAfterSave = useCallback(
    async (version: number, audienceId: string) => {
      if (!valid() || flight.current || command.current) return false;
      try {
        const response = requestRef.current<Research>(`${path}/research`);
        postSave.current = { scope, version, response };
        const fresh = checked(await response, campaign.id);
        return (
          valid() &&
          fresh.campaignVersion === version &&
          (!fresh.use ||
            (fresh.use.state === "current" &&
              fresh.use.available &&
              fresh.use.audienceId === audienceId))
        );
      } catch {
        // The panel displays the read failure. A missing result cannot authorize submission.
        return false;
      }
    },
    [valid, path, scope, campaign.id],
  );
  const read = useCallback(async () => {
    if (!ready || !valid() || flight.current || command.current) return;
    const seq = ++sequence.current;
    flight.current = true;
    setLoading(true);
    setError("");
    try {
      const pendingRead = postSave.current;
      postSave.current = null;
      const value = checked(
        await (pendingRead?.scope === scope &&
        pendingRead.version === campaign.version
          ? pendingRead.response
          : requestRef.current<Research>(`${path}/research`)),
        campaign.id,
      );
      if (valid() && seq === sequence.current) {
        if (
          value.campaignVersion < campaign.version ||
          value.campaignVersion < props.current.campaign.version
        )
          throw new Error(
            "Research readback is older than the saved campaign. Retry the current read.",
          );
        setResult({ scope, value });
      }
    } catch (cause) {
      if (valid() && seq === sequence.current) {
        setResult(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "Research use could not load.",
        );
      }
    } finally {
      if (valid() && seq === sequence.current) {
        flight.current = false;
        setLoading(false);
      }
    }
  }, [ready, valid, path, campaign.id, campaign.version, scope]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, []);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current === scope && command.current) return;
    if (previousScope.current !== scope) {
      setNotice("");
      previousScope.current = scope;
    }
    setStateScope(scope);
    sequence.current++;
    command.current = null;
    flight.current = false;
    setResult(null);
    setPending(false);
    setWriting(false);
    setConfirm(null);
    props.current.onLockChange(false);
    void read();
  }, [read, scope]);
  const value =
    result?.scope === scope && result.value.campaignId === campaign.id
      ? result.value
      : null;
  const matches = value?.campaignVersion === campaign.version;
  const canReview =
    ready &&
    (owner || workspace.selectedWorkspace?.role === "member") &&
    matches &&
    !error &&
    !loading &&
    !writing &&
    !pending &&
    (!value.use || (value.use.state === "current" && value.use.available));
  const linkedAudience = value?.use?.audienceId ?? null;
  useLayoutEffect(() => {
    onReadinessChange?.(
      canReview
        ? {
            campaignId: campaign.id,
            version: campaign.version,
            owner,
            audienceId: linkedAudience,
            isCurrent: valid,
            readAfterSave,
          }
        : null,
    );
    return () => onReadinessChange?.(null);
  }, [
    canReview,
    campaign.id,
    campaign.version,
    owner,
    linkedAudience,
    valid,
    readAfterSave,
    onReadinessChange,
  ]);
  function unlock() {
    command.current = null;
    setPending(false);
    props.current.onLockChange(false);
  }
  async function detach() {
    if (!owner || !valid() || flight.current) return;
    if (!command.current) {
      if (
        props.current.blocked ||
        props.current.dirty ||
        props.current.campaign.state !== "draft" ||
        !matches ||
        !value?.use ||
        loading
      )
        return;
      command.current = {
        key: idempotencyKey(),
        expectedVersion: campaign.version,
        body: JSON.stringify({
          action: "detach",
          expectedCampaignVersion: campaign.version,
        }),
      };
    }
    const intent = command.current;
    flight.current = true;
    const writeSequence = ++sequence.current;
    setLoading(false);
    props.current.onLockChange(true);
    setPending(true);
    setWriting(true);
    setError("");
    setNotice("");
    setConfirm(null);
    try {
      const current = checked(
        await requestRef.current<Research>(`${path}/research`, {
          method: "POST",
          headers: { "Idempotency-Key": intent.key },
          body: intent.body,
        }),
        campaign.id,
      );
      if (!valid()) return;
      if (
        current.use !== null ||
        current.campaignVersion !== intent.expectedVersion + 1 ||
        props.current.campaign.version !== intent.expectedVersion
      ) {
        setError(
          "The command returned a newer campaign. Check the current campaign before continuing.",
        );
        return;
      }
      setResult({ scope, value: current });
      unlock();
      props.current.onDetached(current.campaignVersion);
      setNotice(
        "Research detached. Earlier brief snapshots are unchanged; submit a fresh review before approval.",
      );
    } catch (cause) {
      if (!valid()) return;
      const status = statusOf(cause);
      if ([400, 401, 403, 404, 409, 413, 415, 422, 429].includes(status)) {
        unlock();
        setResult(null);
      }
      setError(
        status === 409
          ? "The campaign changed. Reload the current campaign and review before trying again."
          : cause instanceof Error
            ? cause.message
            : "The detach outcome is unknown. Retry the exact command or check the current campaign.",
      );
    } finally {
      if (valid() && sequence.current === writeSequence) {
        flight.current = false;
        setWriting(false);
      }
    }
  }
  async function reloadCurrent(keepChoices = false) {
    if (
      !ready ||
      !valid() ||
      flight.current ||
      (props.current.blocked && !command.current)
    )
      return;
    flight.current = true;
    const seq = ++sequence.current;
    props.current.onLockChange(true);
    setLoading(true);
    setError("");
    setConfirm(null);
    try {
      const [current, research] = await Promise.all([
        requestRef.current<T>(path),
        requestRef.current<Research>(`${path}/research`),
      ]);
      if (!valid() || seq !== sequence.current) return;
      const ref = checked(research, campaign.id);
      if (
        !current ||
        current.id !== campaign.id ||
        current.version !== ref.campaignVersion ||
        current.version < props.current.campaign.version ||
        !["draft", "review", "approved", "archived"].includes(current.state)
      )
        throw new Error(
          "The campaign changed during readback. Check the current campaign again.",
        );
      if (
        command.current &&
        (ref.use !== null ||
          ref.campaignVersion <= command.current.expectedVersion)
      ) {
        setError(
          "The detach outcome is still unresolved. Retry the exact command; current readback does not confirm detachment.",
        );
        return;
      }
      const reconciled = Boolean(command.current);
      unlock();
      setResult({ scope, value: ref });
      if (keepChoices) props.current.onReload(current, true);
      else props.current.onReload(current);
      setNotice(
        reconciled
          ? "Current readback confirms no research link. The current campaign is loaded; earlier briefs remain unchanged."
          : "Current campaign and research loaded.",
      );
    } catch (cause) {
      if (valid() && seq === sequence.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Current campaign could not load.",
        );
    } finally {
      if (valid() && seq === sequence.current) {
        flight.current = false;
        setLoading(false);
        if (!command.current) props.current.onLockChange(false);
      }
    }
  }
  if (!ready) return null;
  if (stateScope !== scope)
    return (
      <section aria-label="Campaign research">
        <p role="status">Loading research use…</p>
      </section>
    );
  const confirmationTitle =
    confirm === "detach"
      ? "Detach research from this campaign?"
      : recoverChoices
        ? "Reload current campaign?"
        : "Discard unsaved campaign changes and reload?";
  return (
    <section className="surface section-space" aria-label="Campaign research">
      <h2>Campaign research</h2>
      {loading && <p role="status">Loading research use…</p>}
      {value && (
        <>
          <p>
            Research epoch {value.researchEpoch} · Campaign version{" "}
            {value.campaignVersion}
          </p>
          {value.use ? (
            <>
              <p>
                {value.use.state === "stale"
                  ? "Research use is stale."
                  : value.use.state === "revoked"
                    ? "Research use is revoked."
                    : value.use.available
                      ? "Research use is current."
                      : "Research use is unavailable in this configuration."}
              </p>
              <p>
                {`Opportunity ${value.use.opportunityId} · Version ${value.use.opportunityVersion}; Insight ${value.use.insightId} · Version ${value.use.insightVersion}; Audience ${value.use.audienceId} · Version ${value.use.audienceVersion}; Use version ${value.use.version}.`}
              </p>
            </>
          ) : (
            <p>No research link is selected.</p>
          )}
          {!matches && (
            <p role="alert">
              The campaign version changed. Reload the current campaign before
              reviewing it or detaching research.
            </p>
          )}
        </>
      )}
      {value?.use &&
        matches &&
        (value.use.state !== "current" || !value.use.available) && (
          <p>
            Review and approval require current research.{" "}
            {owner
              ? "Refresh the research status or detach the link from the draft."
              : "Ask the owner to check the research link."}
          </p>
        )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {pending && (
        <p role="alert">
          A research detach is unresolved. Campaign changes are locked until its
          exact retry or current readback resolves it.
        </p>
      )}
      <button
        type="button"
        disabled={loading || writing || pending || blocked}
        onClick={() => void read()}
      >
        {error && !value ? "Retry research" : "Refresh research"}
      </button>
      {value?.use && owner && campaign.state === "draft" && !pending && (
        <button
          type="button"
          disabled={!matches || dirty || blocked || loading || writing}
          onClick={() => setConfirm("detach")}
        >
          Detach research
        </button>
      )}
      {value?.use &&
        campaign.state !== "draft" &&
        campaign.state !== "archived" && (
          <p>
            Use Revise to return to an editable draft before detaching research.
            Earlier brief snapshots stay unchanged.
          </p>
        )}
      {value?.use && dirty && (
        <p>Save your campaign changes before detaching research.</p>
      )}
      {pending && owner && (
        <button
          type="button"
          disabled={writing || loading}
          onClick={() => void detach()}
        >
          Retry exact detach
        </button>
      )}
      {(error || !matches || pending || recoverChoices) && (
        <button
          type="button"
          disabled={writing || loading || (blocked && !pending)}
          onClick={() => (dirty ? setConfirm("reload") : void reloadCurrent())}
        >
          Reload current campaign
        </button>
      )}
      {confirm && (
        <div role="dialog" aria-modal="true" aria-label={confirmationTitle}>
          <h3>{confirmationTitle}</h3>
          <p>
            {confirm === "detach"
              ? "Remove this campaign’s current research link. This does not delete evidence or rewrite any earlier brief. Review the resulting draft explicitly."
              : recoverChoices
                ? "Discard and reload replaces all unsaved changes with the saved campaign."
                : "Reloading replaces your unsaved planner fields with the current saved campaign."}
          </p>
          {confirm === "reload" && recoverChoices && (
            <>
              <p>
                For an Organic draft, you can keep changed format, pace and
                caption choices. All other fields reload from the saved
                campaign. Browser reload loses unsaved changes.
              </p>
              <button
                type="button"
                disabled={writing || loading || blocked}
                onClick={() => void reloadCurrent(true)}
              >
                Reload and keep my choices
              </button>
            </>
          )}
          <button type="button" onClick={() => setConfirm(null)}>
            {confirm === "detach" ? "Keep research" : "Keep editing"}
          </button>
          <button
            type="button"
            disabled={writing || loading || blocked}
            onClick={() =>
              confirm === "detach" ? void detach() : void reloadCurrent()
            }
          >
            {confirm === "detach" ? "Confirm detach" : "Discard and reload"}
          </button>
        </div>
      )}
    </section>
  );
}
