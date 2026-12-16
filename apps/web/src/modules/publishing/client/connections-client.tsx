"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import type { PilotOAuthRecoveryItem } from "../application/pilot-oauth-recovery-contract";
import type { AccountListPage, AccountSummary } from "../contracts";
import { ConnectionRecoveryList } from "./connection-recovery-list";

import {
  candidatePage,
  clearConnectionReturn,
  connectionReturn,
  type OAuthCandidates,
  type SelectionIntent,
  selectedReceipt,
  startReceipt,
} from "./oauth-selection-recovery";

const providers = ["TikTok", "Instagram", "YouTube", "LinkedIn"] as const;

export function ConnectionsClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const scope = JSON.stringify([
    workspace.status,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
  ]);
  return <ScopedConnectionsClient key={scope} notify={notify} />;
}

function ScopedConnectionsClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const role = workspace.selectedWorkspace?.role;
  const owner = role === "owner";
  const commandKeys = useRef(new Map<string, string>());
  const closedFlows = useRef(new Set<string>());
  const [startNotice, setStartNotice] = useState<string | null>(null);
  const [opening, setOpening] = useState<PilotConnectionOpeningSummary | null>(
    null,
  );
  const [openingReviewed, setOpeningReviewed] = useState(false);
  const [openingUnavailable, setOpeningUnavailable] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState(false);
  const live = useRef(true);
  const loadVersion = useRef(0);
  const moreBusy = useRef(false);
  const pageController = useRef<AbortController | null>(null);
  const actorId = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const generation = workspace.generation;
  const current = useCallback(() => {
    const actual = workspace.current();
    return (
      live.current &&
      actual.status === "ready" &&
      actual.actor?.id === actorId &&
      actual.selectedWorkspace?.id === workspaceId &&
      actual.generation === generation &&
      actual.selectedWorkspace?.role === role
    );
  }, [workspace, actorId, workspaceId, generation, role]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      pageController.current?.abort();
    };
  }, []);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [requestOpen, setRequestOpen] = useState(false);
  const [platform, setPlatform] = useState("other");
  const [details, setDetails] = useState("");
  const [saving, setSaving] = useState(false);
  const [connectingProvider, setConnectingProvider] = useState<string | null>(
    null,
  );
  const [disconnectingAccount, setDisconnectingAccount] = useState<
    string | null
  >(null);
  const [oauthCandidates, setOAuthCandidates] =
    useState<OAuthCandidates | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState("");
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [recoveryVersion, setRecoveryVersion] = useState(0);
  const [returnInfo, setReturnInfo] = useState<
    ReturnType<typeof connectionReturn>
  >({ flowId: null, notice: null });
  useEffect(() => {
    setReturnInfo(connectionReturn(window.location.search));
  }, []);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [selectionIntent, setSelectionIntent] =
    useState<SelectionIntent | null>(null);
  const intentRef = useRef<SelectionIntent | null>(null);
  const oauthGuard = useRef({ busy: false, epoch: 0 });
  const [recoveryWriting, setRecoveryWriting] = useState(false);
  const [blockedFlows, setBlockedFlows] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const blockedSelection = returnInfo.flowId
    ? blockedFlows.get(returnInfo.flowId)
    : undefined;
  const acquireRecoveryWrite = () => {
    if (!owner || !current() || oauthGuard.current.busy || intentRef.current)
      return false;
    oauthGuard.current.busy = true;
    oauthGuard.current.epoch++;
    setRecoveryWriting(true);
    return true;
  };
  const releaseRecoveryWrite = () => {
    oauthGuard.current.busy = false;
    if (current()) setRecoveryWriting(false);
  };
  const choiceVersion = useRef(0);
  const updateIntent = (intent: SelectionIntent | null) => {
    intentRef.current = intent;
    setSelectionIntent(intent);
  };
  const load = useCallback(async () => {
    if (!current()) return;
    const version = ++loadVersion.current;
    pageController.current?.abort();
    const controller = new AbortController();
    pageController.current = controller;
    moreBusy.current = false;
    setLoadingMore(false);
    setPageError(false);
    setAccounts([]);
    setNextCursor(null);
    setStatus("loading");
    setOpening(null);
    setOpeningReviewed(false);
    setOpeningUnavailable(false);
    if (owner) {
      void request<PilotConnectionOpeningSummary>(
        "/api/publishing/workspaces/:workspaceId/connection-capacity",
      )
        .then((summary) => {
          if (!current() || version !== loadVersion.current) return;
          setOpening(summary);
          setOpeningUnavailable(false);
        })
        .catch((error) => {
          if (
            !current() ||
            version !== loadVersion.current ||
            (error instanceof Error && error.name === "AbortError")
          )
            return;
          setOpening(null);
          setOpeningUnavailable(true);
        });
    }

    try {
      const page = await request<AccountListPage>(
        "/api/publishing/workspaces/:workspaceId/accounts",
        { signal: controller.signal },
      );
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted
      )
        return;
      setAccounts(page.items);
      setNextCursor(page.nextCursor);
      setStatus("ready");
    } catch (error) {
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      )
        return;
      setStatus("error");
      return;
    }
  }, [current, owner, request]);
  const loadMore = async () => {
    if (!current() || !nextCursor || moreBusy.current || status !== "ready")
      return;
    const cursor = nextCursor;
    const version = loadVersion.current;
    const controller = new AbortController();
    pageController.current = controller;
    moreBusy.current = true;
    setLoadingMore(true);
    setPageError(false);
    try {
      const page = await request<AccountListPage>(
        `/api/publishing/workspaces/:workspaceId/accounts?cursor=${encodeURIComponent(cursor)}`,
        { signal: controller.signal },
      );
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted
      )
        return;
      setAccounts((previous) => [
        ...new Map(
          [...previous, ...page.items].map((item) => [item.id, item]),
        ).values(),
      ]);
      setNextCursor(page.nextCursor);
    } catch (error) {
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      )
        return;
      setPageError(true);
    } finally {
      if (
        current() &&
        version === loadVersion.current &&
        !controller.signal.aborted
      ) {
        moreBusy.current = false;
        setLoadingMore(false);
      }
    }
  };
  useEffect(() => {
    void load();
  }, [load]);
  const loadChoices = useCallback(
    async (explicit = false) => {
      if (!owner || !current() || !returnInfo.flowId || oauthGuard.current.busy)
        return;
      const version = ++choiceVersion.current;
      setLoadingCandidates(true);
      setChoiceError(null);
      const belongsToChoices = () =>
        intentRef.current?.flowId === returnInfo.flowId;
      if (!belongsToChoices() || intentRef.current?.outcome === "conflict")
        setSelectedCandidate("");
      try {
        const raw = await request<unknown>(
          `/api/publishing/oauth/:workspaceId/${encodeURIComponent(returnInfo.flowId)}`,
        );
        const result = candidatePage.parse(raw);
        if (result.flowId !== returnInfo.flowId)
          throw new Error("Mismatched flow");
        if (!current() || version !== choiceVersion.current) return;
        setOAuthCandidates(result);
        if (!belongsToChoices() || intentRef.current?.outcome === "conflict") {
          if (belongsToChoices()) {
            intentRef.current = null;
            setSelectionIntent(null);
          }
          setSelectedCandidate(
            explicit ? "" : (result.candidates[0]?.providerSubject ?? ""),
          );
        }
      } catch (error) {
        if (!current() || version !== choiceVersion.current) return;
        if (error instanceof Error && error.name === "AbortError") return;
        setChoiceError(
          "Account choices could not be loaded. Reload current choices or inspect current accounts and unfinished authorizations.",
        );
      } finally {
        if (current() && version === choiceVersion.current)
          setLoadingCandidates(false);
      }
    },
    [owner, current, request, returnInfo.flowId],
  );
  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);
  const connect = async (provider: string, account?: AccountSummary) => {
    if (
      !owner ||
      !current() ||
      intentRef.current ||
      oauthGuard.current.busy ||
      connectingProvider !== null
    )
      return;
    oauthGuard.current.busy = true;
    oauthGuard.current.epoch++;
    setStartNotice(null);
    setConnectingProvider(provider);
    const identity = `connect:${provider}:${account?.id ?? ""}:${account?.revision ?? ""}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    try {
      const raw = await request<unknown>(
        `/api/publishing/workspaces/:workspaceId/connections/${provider}`,
        {
          method: "POST",
          body: JSON.stringify(
            account
              ? {
                  mode: account.status === "disabled" ? "restore" : "refresh",
                  requestKey: key,
                  connectionId: account.id,
                  expectedAccountRevision: account.revision,
                }
              : { mode: "connect", requestKey: key },
          ),
        },
      );
      if (!current()) return;
      const result = startReceipt.parse(raw);
      const url = new URL(result.authorizationUrl);
      const origins: Record<string, string> = {
        tiktok: "https://www.tiktok.com",
        instagram: "https://www.facebook.com",
        youtube: "https://accounts.google.com",
        linkedin: "https://www.linkedin.com",
      };
      if (
        url.origin !== origins[provider] ||
        url.username ||
        url.password ||
        url.hash
      )
        throw new Error("Invalid authorization destination");
      if (closedFlows.current.has(result.flowId)) {
        if (commandKeys.current.get(identity) === key)
          commandKeys.current.delete(identity);
        setStartNotice(
          "This authorization was already closed. Review current accounts, then choose the connection action again to deliberately start a new authorization.",
        );
        oauthGuard.current.busy = false;
        setConnectingProvider(null);
        return;
      }
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      if (!current() || (error instanceof Error && error.name === "AbortError"))
        return;
      setRecoveryVersion((value) => value + 1);
      notify(
        `${provider} connection is not available. Check provider setup and workspace access.`,
      );
      oauthGuard.current.busy = false;
      setConnectingProvider(null);
    }
  };
  const sendSelection = async (
    kind: "select" | "cancel",
    recoveryItem?: PilotOAuthRecoveryItem,
  ) => {
    const previous = intentRef.current;
    const unrelatedExactRetry =
      previous?.outcome === "uncertain" &&
      previous.kind === kind &&
      previous.flowId !== returnInfo.flowId;
    if (
      !owner ||
      !current() ||
      oauthGuard.current.busy ||
      (loadingCandidates && !recoveryItem && !unrelatedExactRetry)
    )
      return;
    const prior =
      recoveryItem &&
      kind === "cancel" &&
      previous?.outcome === "conflict" &&
      previous.flowId === recoveryItem.flowId
        ? null
        : previous;
    if (
      prior &&
      (prior.kind !== kind ||
        prior.outcome !== "uncertain" ||
        (recoveryItem && prior.flowId !== recoveryItem.flowId))
    )
      return;
    if (!prior && kind === "select" && (choiceError || blockedSelection))
      return;
    let intent = prior;
    if (!intent) {
      const offered = recoveryItem
        ? {
            flowId: recoveryItem.flowId,
            revision: recoveryItem.revision,
            candidates: [],
          }
        : oauthCandidates;
      if (!offered) return;
      const candidate = offered.candidates.find(
        (item) => item.providerSubject === selectedCandidate,
      );
      if (kind === "select" && !candidate) return;
      intent = {
        flowId: offered.flowId,
        kind,
        summary:
          kind === "select" && candidate
            ? `Account ${candidate.displayName}, flow revision ${offered.revision}`
            : `Cancel authorization at flow revision ${offered.revision}`,
        body: JSON.stringify(
          kind === "select"
            ? {
                providerSubject: selectedCandidate,
                expectedFlowRevision: offered.revision,
              }
            : { expectedFlowRevision: offered.revision },
        ),
        outcome: "pending",
      };
    }
    oauthGuard.current.busy = true;
    oauthGuard.current.epoch++;
    setRecoveryVersion((value) => value + 1);
    if (returnInfo.flowId === intent.flowId) {
      ++choiceVersion.current;
      setLoadingCandidates(false);
      setChoiceError(null);
    }
    updateIntent({ ...intent, outcome: "pending" });
    try {
      const result = await request<{ status?: string; accountId?: string }>(
        `/api/publishing/oauth/:workspaceId/${encodeURIComponent(intent.flowId)}/${kind}`,
        { method: "POST", body: intent.body },
      );
      if (!current()) return;
      if (
        kind === "select"
          ? !selectedReceipt.safeParse(result).success
          : result.status !== "denied"
      )
        throw new Error("Unconfirmed selection response");
      closedFlows.current.add(intent.flowId.toLowerCase());
      if (returnInfo.flowId === intent.flowId) {
        clearConnectionReturn();
        setReturnInfo({ flowId: null, notice: null });
        setOAuthCandidates(null);
        setSelectedCandidate("");
      }
      updateIntent(null);
      setRecoveryVersion((value) => value + 1);
      await load();
      if (current()) {
        // Notification failures cannot change an acknowledged command outcome.
        try {
          notify(
            kind === "select"
              ? "Social account connected."
              : "Connection authorization cancelled.",
          );
        } catch {
          /* The confirmed receipt remains authoritative. */
        }
      }
    } catch (error) {
      if (!current()) return;
      const conflict =
        !prior &&
        error instanceof Error &&
        "status" in error &&
        error.status === 409;
      updateIntent({ ...intent, outcome: conflict ? "conflict" : "uncertain" });
    } finally {
      oauthGuard.current.busy = false;
      if (current()) setSelectionIntent(intentRef.current);
    }
  };
  const disconnect = async (account: AccountSummary) => {
    if (!owner || !current()) return;
    setDisconnectingAccount(account.id);
    const identity = `disconnect:${account.id}:${account.revision}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    try {
      await request(
        `/api/publishing/workspaces/:workspaceId/accounts/${encodeURIComponent(account.id)}/connection`,
        {
          method: "DELETE",
          body: JSON.stringify({
            requestKey: key,
            expectedAccountRevision: account.revision,
          }),
        },
      );
      if (!current()) return;
      notify("Social account disconnected.");
      await load();
    } catch (error) {
      if (!current() || (error instanceof Error && error.name === "AbortError"))
        return;
      notify("Social account could not be disconnected.");
    } finally {
      if (current()) setDisconnectingAccount(null);
    }
  };
  const recover = async () => {
    if (!current() || !owner || !openingReviewed || !opening?.snapshotSequence)
      return;
    setRecovering(true);
    const identity = `opening:${opening.snapshotSequence}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    try {
      const summary = await request<PilotConnectionOpeningSummary>(
        "/api/publishing/workspaces/:workspaceId/connection-capacity",
        {
          method: "POST",
          body: JSON.stringify({
            operationId: key,
            expectedSnapshotSequence: opening.snapshotSequence,
            disclosureVersion: "current-publishing-connections-v1",
          }),
        },
      );
      if (!current()) return;
      setOpening(summary);
      setOpeningReviewed(false);
      await load();
    } catch (error) {
      if (!current() || (error instanceof Error && error.name === "AbortError"))
        return;
      notify(
        "Connection capacity could not be verified. Existing accounts and unfinished authorizations remain counted.",
      );
    } finally {
      if (current()) setRecovering(false);
    }
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!current()) return;
    setSaving(true);
    try {
      await request("/api/publishing/workspaces/:workspaceId/requests", {
        method: "POST",
        body: JSON.stringify({ platform, details }),
      });
      if (!current()) return;
      notify("Platform request saved.");
      setDetails("");
      setRequestOpen(false);
    } catch (error) {
      if (!current() || (error instanceof Error && error.name === "AbortError"))
        return;
      notify("Platform request could not be saved. Try again.");
    } finally {
      if (current()) setSaving(false);
    }
  };
  return (
    <>
      <section className="surface section-space">
        <h2 className="label">Where Guido posts</h2>
        <ConnectionRecoveryList
          notify={(message) => {
            if (current()) notify(message);
          }}
          refreshKey={recoveryVersion}
          lockedFlowId={selectionIntent?.flowId}
          locked={
            recoveryWriting ||
            connectingProvider !== null ||
            selectionIntent !== null
          }
          allowLockedCancellation={selectionIntent?.outcome === "conflict"}
          writeGuard={oauthGuard}
          acquireWrite={acquireRecoveryWrite}
          releaseWrite={releaseRecoveryWrite}
          onCancel={(item) => sendSelection("cancel", item)}
          onInventory={(items, complete) => {
            if (!current()) return;
            setBlockedFlows((previous) => {
              const next = new Map(complete ? [] : previous);
              for (const item of items) {
                if (item.blockedReason)
                  next.set(item.flowId, item.blockedReason);
                else next.delete(item.flowId);
              }
              return next;
            });
          }}
          onChanged={async (closedFlowId) => {
            if (!current()) return;
            closedFlows.current.add(closedFlowId.toLowerCase());
            if (returnInfo.flowId === closedFlowId) {
              ++choiceVersion.current;
              setReturnInfo({ flowId: null, notice: null });
              setChoiceError(null);
              setLoadingCandidates(false);
              updateIntent(null);
              setOAuthCandidates(null);
              setSelectedCandidate("");
            }
            const url = new URL(window.location.href);
            if (url.searchParams.get("publishingFlow") === closedFlowId) {
              url.searchParams.delete("publishingFlow");
              window.history.replaceState(
                {},
                "",
                `${url.pathname}${url.search}${url.hash}`,
              );
            }
            await load();
          }}
        />
        {openingUnavailable && (
          <p className="inline-notice" role="status">
            Connection capacity is unavailable. Review your workspace's pilot
            enrollment before connecting.
          </p>
        )}
        {opening && (
          <div className="inline-notice">
            {opening.state === "verified" ? (
              <p>
                Pilot connections: {opening.used} connected, {opening.held}{" "}
                awaiting completion, out of five slots.
              </p>
            ) : (
              <>
                <p>
                  Connection capacity needs review. At least{" "}
                  {opening.knownUsedLowerBound} connected accounts and{" "}
                  {opening.knownHeldLowerBound} unfinished authorizations remain
                  counted.
                </p>
                {owner && opening.snapshotSequence && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={openingReviewed}
                        onChange={(event) =>
                          setOpeningReviewed(event.target.checked)
                        }
                      />{" "}
                      Review current accounts and unfinished authorizations
                      while preserving existing usage.
                    </label>
                    <button
                      type="button"
                      className="button compact"
                      disabled={!openingReviewed || recovering}
                      onClick={() => void recover()}
                    >
                      {recovering ? "Reviewing…" : "Review connection capacity"}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}
        {status === "loading" && (
          <p className="muted" role="status">
            Loading connected accounts…
          </p>
        )}
        {status === "error" && (
          <div className="inline-notice" role="alert">
            Connected accounts could not load.{" "}
            <button type="button" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {status === "ready" && accounts.length === 0 && (
          <p className="muted">
            No social accounts connected to this workspace yet.
          </p>
        )}
        {status === "ready" &&
          providers.map((provider) => {
            const owned = accounts
              .filter((account) => account.provider === provider.toLowerCase())
              .sort(
                (a, b) =>
                  a.displayName.localeCompare(b.displayName) ||
                  a.id.localeCompare(b.id),
              );
            return (
              <div className="info-row" key={provider}>
                <div>
                  <strong>{provider}</strong>
                  {provider === "YouTube" && (
                    <p className="muted">
                      YouTube connection asks Google for posting and read-only
                      channel Analytics access. Use Refresh connection to review
                      permissions for an existing channel.
                    </p>
                  )}
                  <p>
                    {owned.length
                      ? "Connected accounts"
                      : nextCursor
                        ? "No accounts in the loaded results"
                        : "No connected accounts"}
                  </p>
                  {owned.map((account) => {
                    const unavailable = account.capabilities.find(
                      (item) => !item.available,
                    );
                    return (
                      <p className="muted" key={account.id}>
                        {account.handle ? `${account.handle} · ` : ""}
                        {account.displayName} · {account.status}
                        {unavailable
                          ? ` · ${unavailable.reason.replaceAll("_", " ")}`
                          : ""}
                        {owner && (
                          <button
                            type="button"
                            className="button compact"
                            disabled={
                              connectingProvider !== null ||
                              selectionIntent !== null ||
                              recoveryWriting
                            }
                            onClick={() =>
                              void connect(account.provider, account)
                            }
                          >
                            {account.status === "disabled"
                              ? "Reconnect"
                              : "Refresh connection"}
                          </button>
                        )}
                        {owner && account.status !== "disabled" && (
                          <button
                            type="button"
                            className="button compact"
                            disabled={disconnectingAccount === account.id}
                            onClick={() => void disconnect(account)}
                          >
                            {disconnectingAccount === account.id
                              ? "Disconnecting…"
                              : "Disconnect"}
                          </button>
                        )}
                      </p>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="button compact"
                  disabled={
                    !owner ||
                    connectingProvider !== null ||
                    selectionIntent !== null ||
                    recoveryWriting ||
                    opening?.state !== "verified"
                  }
                  onClick={() => void connect(provider.toLowerCase())}
                >
                  {connectingProvider === provider.toLowerCase()
                    ? "Connecting…"
                    : owned.length
                      ? "Add account"
                      : "Connect"}
                </button>
              </div>
            );
          })}
        {status === "ready" && nextCursor && (
          <div>
            {pageError && (
              <p role="alert">More accounts could not load. Try again.</p>
            )}
            <button
              type="button"
              className="button compact"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? "Loading more accounts…" : "Load more accounts"}
            </button>
          </div>
        )}
        <p>
          Provider connections become available when administrator credentials
          and required permissions are configured.
        </p>
        <button
          type="button"
          className="button compact"
          onClick={() => setRequestOpen((open) => !open)}
        >
          Request a platform
        </button>
        {startNotice && <p role="alert">{startNotice}</p>}
        {returnInfo.notice && <p role="status">{returnInfo.notice}</p>}
        {(returnInfo.flowId || returnInfo.notice || selectionIntent) && (
          <div>
            {choiceError && <p role="alert">{choiceError}</p>}
            {blockedSelection && (
              <p role="status">
                This authorization is blocked (
                {blockedSelection.replaceAll("_", " ")}). Refresh current status
                or use available known cleanup.
              </p>
            )}
            {selectionIntent && (
              <p>Original request: {selectionIntent.summary}.</p>
            )}
            {selectionIntent?.outcome === "uncertain" && (
              <p role="alert">
                The{" "}
                {selectionIntent.kind === "select"
                  ? "selection"
                  : "cancellation"}{" "}
                outcome is uncertain. Retry the exact command to resolve it.
                Reading accounts or choices does not confirm this command.
              </p>
            )}
            {selectionIntent?.outcome === "conflict" && (
              <p role="alert">
                {selectionIntent.flowId === returnInfo.flowId
                  ? "The authorization changed. Reload account choices and explicitly choose again."
                  : "The authorization changed. Refresh unfinished authorizations or close this unavailable command view before starting another action."}
              </p>
            )}
            {(selectionIntent?.outcome === "conflict" ||
              (returnInfo.flowId && choiceError && !selectionIntent)) && (
              <div>
                <p>
                  Closing this view does not cancel an authorization or release
                  a slot.
                </p>
                <button
                  type="button"
                  disabled={
                    recoveryWriting ||
                    connectingProvider !== null ||
                    (loadingCandidates &&
                      selectionIntent?.flowId === returnInfo.flowId)
                  }
                  onClick={() => {
                    if (
                      !current() ||
                      oauthGuard.current.busy ||
                      intentRef.current?.outcome === "uncertain" ||
                      intentRef.current?.outcome === "pending"
                    )
                      return;
                    const closingFlowId =
                      intentRef.current?.flowId ?? returnInfo.flowId;
                    updateIntent(null);
                    if (closingFlowId === returnInfo.flowId) {
                      ++choiceVersion.current;
                      setLoadingCandidates(false);
                      setOAuthCandidates(null);
                      setSelectedCandidate("");
                      setChoiceError(null);
                      setReturnInfo({ flowId: null, notice: null });
                      clearConnectionReturn();
                    }
                  }}
                >
                  Close unavailable account choices
                </button>
              </div>
            )}
            {returnInfo.flowId && owner && (
              <button
                type="button"
                disabled={
                  loadingCandidates || selectionIntent?.outcome === "pending"
                }
                onClick={() => void loadChoices(true)}
              >
                Reload account choices
              </button>
            )}
            {returnInfo.flowId && !owner && (
              <p>
                An owner in the original authorization session must review these
                account choices.
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                void load();
                setRecoveryVersion((value) => value + 1);
              }}
            >
              Reload current accounts
            </button>
            {selectionIntent?.outcome === "uncertain" && (
              <button
                type="button"
                disabled={
                  loadingCandidates &&
                  selectionIntent.flowId === returnInfo.flowId
                }
                onClick={() => void sendSelection(selectionIntent.kind)}
              >
                {selectionIntent.kind === "select"
                  ? "Retry exact account selection"
                  : "Retry exact cancellation"}
              </button>
            )}
          </div>
        )}
        {loadingCandidates && (
          <p role="status" className="muted">
            Loading account choices…
          </p>
        )}
        {oauthCandidates && !loadingCandidates && (
          <section
            className="surface section-space"
            aria-label="Choose social account"
          >
            <h3>Choose an account</h3>
            <p>Select the account this workspace may use for publishing.</p>
            {oauthCandidates.candidates.length === 0 && (
              <p>
                No eligible account choices are currently available for this
                authorization.
              </p>
            )}
            {oauthCandidates.candidates.map((candidate) => (
              <label className="info-row" key={candidate.providerSubject}>
                <input
                  type="radio"
                  name="publishing-account-candidate"
                  disabled={
                    !owner ||
                    selectionIntent !== null ||
                    connectingProvider !== null ||
                    recoveryWriting ||
                    !!blockedSelection ||
                    loadingCandidates ||
                    choiceError !== null
                  }
                  value={candidate.providerSubject}
                  checked={selectedCandidate === candidate.providerSubject}
                  onChange={() =>
                    setSelectedCandidate(candidate.providerSubject)
                  }
                />
                <span>
                  {candidate.displayName}
                  {candidate.handle ? ` · ${candidate.handle}` : ""}
                </span>
              </label>
            ))}
            <button
              type="button"
              className="button dark"
              disabled={
                !owner ||
                selectionIntent !== null ||
                connectingProvider !== null ||
                recoveryWriting ||
                loadingCandidates ||
                choiceError !== null ||
                !selectedCandidate ||
                !!blockedSelection
              }
              onClick={() => void sendSelection("select")}
            >
              {selectionIntent?.outcome === "pending"
                ? "Updating selection…"
                : "Connect selected account"}
            </button>
            <button
              type="button"
              className="button compact"
              disabled={
                !owner ||
                selectionIntent !== null ||
                connectingProvider !== null ||
                recoveryWriting ||
                loadingCandidates ||
                choiceError !== null
              }
              onClick={() => void sendSelection("cancel")}
            >
              Cancel connection
            </button>
          </section>
        )}
        {requestOpen && (
          <form onSubmit={submit} className="section-space">
            <label>
              Platform
              <select
                value={platform}
                onChange={(event) => setPlatform(event.target.value)}
              >
                {["tiktok", "instagram", "youtube", "linkedin", "other"].map(
                  (value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              What do you need?
              <textarea
                required
                maxLength={1000}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="button dark"
              disabled={saving || details.trim().length === 0}
            >
              {saving ? "Saving…" : "Save request"}
            </button>
          </form>
        )}
      </section>
      <section className="surface section-space">
        <h2 className="label">Your website</h2>
        <p>Website visits and consent settings are managed by Performance.</p>
        <p className="muted">
          Website tracking is unavailable until the Performance settings
          component is integrated. No tracking snippet is active.
        </p>
      </section>
    </>
  );
}
