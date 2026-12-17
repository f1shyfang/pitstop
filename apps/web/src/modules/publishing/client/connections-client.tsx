"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { pilotConnectionDisconnectSchema } from "../application/pilot-connection-contract";
import type { PilotOAuthRecoveryItem } from "../application/pilot-oauth-recovery-contract";
import type {
  AccountListPage,
  AccountSummary,
  Capability,
  PublishingMode,
} from "../contracts";
import { ConnectionRecoveryList } from "./connection-recovery-list";
import {
  candidatePage,
  clearConnectionReturn,
  connectionReturn,
  type OAuthCandidates,
  oauthDeadline,
  oauthDeadlineCurrent,
  type SelectionIntent,
  selectedReceipt,
  startReceipt,
} from "./oauth-selection-recovery";
import { PlatformRequestForm } from "./platform-request-form";

const providers = ["TikTok", "Instagram", "YouTube", "LinkedIn"] as const;
const modeLabels: Record<PublishingMode, string> = {
  tiktok_direct: "TikTok · Direct",
  tiktok_inbox: "TikTok · Inbox",
  instagram_reels: "Instagram Reels",
  youtube_shorts: "YouTube Shorts",
  linkedin_video: "LinkedIn video",
};
const modeReasons: Record<Capability["reason"], string> = {
  ready: "Ready",
  provider_unconfigured: "Provider setup unavailable",
  connection_required: "Connection required",
  reconnect_required: "Reconnect required",
  insufficient_grant: "Required permissions missing",
  disabled: "Account disconnected",
  unsupported: "Mode unsupported",
};
function AccountModes({
  account,
  verified,
}: {
  account: AccountSummary;
  verified: boolean;
}) {
  if (!verified)
    return (
      <p className="muted">
        Publishing mode readiness awaits current account status.
      </p>
    );
  if (!account.capabilities.length)
    return <p className="muted">Publishing mode readiness unavailable.</p>;
  return (
    <ul
      className="muted"
      aria-label={`Publishing modes for ${account.displayName}`}
    >
      {account.capabilities.map((capability) => (
        <li key={capability.mode}>
          {modeLabels[capability.mode]} ·{" "}
          {capability.available
            ? "Available"
            : `Unavailable · ${modeReasons[capability.reason]}`}
        </li>
      ))}
    </ul>
  );
}

const disconnectReceiptSchema = z.object({
  accountId: z.uuid(),
  localAccessRevoked: z.literal(true),
  providerRevocation: z.enum(["confirmed", "unknown", "not_available"]),
  replayed: z.boolean(),
});
const accountReadbackSchema = z.object({
  id: z.uuid(),
  revision: pilotConnectionDisconnectSchema.shape.expectedAccountRevision,
  provider: z.enum(["youtube", "tiktok", "instagram", "linkedin"]),
  status: z.enum(["connected", "reconnect_required", "disabled"]),
});
type DisconnectIntent = {
  token: object;
  accountId: string;
  revision: string;
  provider: AccountSummary["provider"];
  displayName: string;
  body: string;
  phase: "pending" | "uncertain" | "acknowledged" | "refused";
  minimumRead: number;
  read: "unverified" | "reading" | "partial" | "missing" | "observed";
  observed?: z.infer<typeof accountReadbackSchema>;
  // Retain the revision and status floor when transient reads or retries reset observed.
  verified?: z.infer<typeof accountReadbackSchema>;
  receipt?: z.infer<typeof disconnectReceiptSchema>;
};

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
  const [expiredStart, setExpiredStart] = useState<{
    identity: string;
    key: string;
    flowId: string;
  } | null>(null);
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
  const [connectingProvider, setConnectingProvider] = useState<string | null>(
    null,
  );
  const disconnects = useRef(new Map<string, DisconnectIntent>());
  const [disconnectItems, setDisconnectItems] = useState<DisconnectIntent[]>(
    [],
  );
  const accountReadSequence = useRef(0);
  const accountVerified = (account: AccountSummary) => {
    if (!accountReadbackSchema.safeParse(account).success) return false;
    const intent = disconnects.current.get(account.id);
    return (
      !intent ||
      (intent.phase !== "pending" &&
        intent.read === "observed" &&
        intent.observed?.revision === account.revision &&
        intent.observed.status === account.status &&
        intent.observed.provider === account.provider)
    );
  };
  const beginAccountRead = useCallback((reset: boolean) => {
    const sequence = ++accountReadSequence.current;
    if (reset) {
      for (const [id, intent] of disconnects.current) {
        if (intent.phase !== "pending")
          disconnects.current.set(id, {
            ...intent,
            read: "reading",
            observed: undefined,
          });
      }
      setDisconnectItems([...disconnects.current.values()]);
    }
    return sequence;
  }, []);
  const observeAccounts = useCallback(
    (page: AccountListPage, sequence: number, reset: boolean) => {
      for (const [id, intent] of disconnects.current) {
        if (intent.phase === "pending" || sequence < intent.minimumRead)
          continue;
        const rows = page.items.filter((item) => item.id === id);
        const row = rows[0];
        if (row) {
          const checked = accountReadbackSchema.safeParse(row);
          const valid =
            checked.success &&
            checked.data.provider === intent.provider &&
            rows.every((item) => {
              const duplicate = accountReadbackSchema.safeParse(item);
              return (
                duplicate.success &&
                duplicate.data.provider === checked.data.provider &&
                duplicate.data.revision === checked.data.revision &&
                duplicate.data.status === checked.data.status
              );
            }) &&
            BigInt(checked.data.revision) >=
              BigInt(intent.revision) +
                (intent.phase === "acknowledged" ? BigInt(1) : BigInt(0)) &&
            (intent.phase !== "acknowledged" ||
              BigInt(checked.data.revision) !==
                BigInt(intent.revision) + BigInt(1) ||
              checked.data.status === "disabled") &&
            (!intent.verified ||
              BigInt(checked.data.revision) >
                BigInt(intent.verified.revision) ||
              (checked.data.revision === intent.verified.revision &&
                checked.data.status === intent.verified.status));
          disconnects.current.set(id, {
            ...intent,
            read: valid ? "observed" : "unverified",
            observed: valid && checked.success ? checked.data : undefined,
            verified: valid && checked.success ? checked.data : intent.verified,
          });
        } else if (reset || intent.read !== "observed") {
          disconnects.current.set(id, {
            ...intent,
            read: page.nextCursor ? "partial" : "missing",
            observed: undefined,
          });
        }
      }
      setDisconnectItems([...disconnects.current.values()]);
    },
    [],
  );
  const failAccountRead = useCallback((sequence: number) => {
    for (const [id, intent] of disconnects.current) {
      if (
        intent.phase !== "pending" &&
        sequence >= intent.minimumRead &&
        intent.read !== "observed"
      )
        disconnects.current.set(id, {
          ...intent,
          read: "unverified",
          observed: undefined,
        });
    }
    setDisconnectItems([...disconnects.current.values()]);
  }, []);
  const [oauthCandidates, setOAuthCandidates] =
    useState<OAuthCandidates | null>(null);
  const [deadlineClock, setDeadlineClock] = useState(() => Date.now());
  const deadlineAt = oauthDeadline(oauthCandidates?.expiresAt);
  const deadlineFresh =
    deadlineAt !== null && deadlineAt > Math.max(deadlineClock, Date.now());
  useEffect(() => {
    if (deadlineAt === null) return;
    const remaining = deadlineAt - Math.max(deadlineClock, Date.now());
    if (remaining <= 0) return;
    const timer = window.setTimeout(
      () => setDeadlineClock(Date.now()),
      Math.min(remaining, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [deadlineAt, deadlineClock]);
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
    const readSequence = beginAccountRead(true);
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
      observeAccounts(page, readSequence, true);
      setAccounts([
        ...new Map(page.items.map((item) => [item.id, item])).values(),
      ]);
      setNextCursor(page.nextCursor);
      setStatus("ready");
    } catch {
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted
      )
        return;
      failAccountRead(readSequence);
      setStatus("error");
      return;
    }
  }, [
    current,
    owner,
    request,
    beginAccountRead,
    observeAccounts,
    failAccountRead,
  ]);
  const loadMore = async () => {
    if (!current() || !nextCursor || moreBusy.current || status !== "ready")
      return;
    const cursor = nextCursor;
    const version = loadVersion.current;
    const readSequence = beginAccountRead(false);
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
      observeAccounts(page, readSequence, false);
      setAccounts((previous) => [
        ...new Map(
          [...previous, ...page.items].map((item) => [item.id, item]),
        ).values(),
      ]);
      setNextCursor(page.nextCursor);
    } catch {
      if (
        !current() ||
        version !== loadVersion.current ||
        controller.signal.aborted
      )
        return;
      failAccountRead(readSequence);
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
      connectingProvider !== null ||
      expiredStart !== null ||
      (account !== undefined && !accountVerified(account))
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
      if (!oauthDeadlineCurrent(result.expiresAt)) {
        if (oauthDeadline(result.expiresAt) !== null) {
          setExpiredStart({ identity, key, flowId: result.flowId });
          setStartNotice(
            "This authorization expired. The original request is retained. Review accounts and unfinished authorizations before preparing another. This does not cancel the earlier authorization.",
          );
        } else
          setStartNotice(
            "The authorization deadline could not be verified. Retry the same action or review unfinished authorizations. The original request key is retained.",
          );
        oauthGuard.current.busy = false;
        setConnectingProvider(null);
        setRecoveryVersion((v) => v + 1);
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
    if (
      !prior &&
      kind === "select" &&
      !oauthDeadlineCurrent(oauthCandidates?.expiresAt)
    ) {
      setDeadlineClock(Date.now());
      return;
    }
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
  const sendDisconnect = async (intent: DisconnectIntent) => {
    if (
      !owner ||
      !current() ||
      disconnects.current.get(intent.accountId)?.token !== intent.token ||
      disconnects.current.get(intent.accountId)?.phase === "pending"
    )
      return;
    const update = (next: DisconnectIntent) => {
      if (
        !current() ||
        disconnects.current.get(intent.accountId)?.token !== intent.token
      )
        return;
      disconnects.current.set(intent.accountId, next);
      setDisconnectItems([...disconnects.current.values()]);
    };
    update({
      ...intent,
      phase: "pending",
      read: "unverified",
      observed: undefined,
    });
    try {
      const receipt = disconnectReceiptSchema.parse(
        await request<unknown>(
          `/api/publishing/workspaces/:workspaceId/accounts/${encodeURIComponent(intent.accountId)}/connection`,
          { method: "DELETE", body: intent.body },
        ),
      );
      if (
        !current() ||
        disconnects.current.get(intent.accountId)?.token !== intent.token
      )
        return;
      if (receipt.accountId !== intent.accountId)
        throw Error("Disconnect receipt did not match the account");
      update({
        ...intent,
        phase: "acknowledged",
        receipt,
        minimumRead: accountReadSequence.current + 1,
        read: "unverified",
        observed: undefined,
      });
      notify(
        "The original disconnect completed. Checking current account status.",
      );
      await load();
    } catch (error) {
      if (
        !current() ||
        disconnects.current.get(intent.accountId)?.token !== intent.token
      )
        return;
      const status =
        error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : 0;
      const refused = status >= 400 && status < 500 && status !== 408;
      update({
        ...intent,
        phase: refused ? "refused" : "uncertain",
        minimumRead: accountReadSequence.current + 1,
        read: "unverified",
        observed: undefined,
      });
      notify(
        refused
          ? "Disconnect was refused. Check current accounts before another action."
          : "The disconnect outcome is uncertain. Retry the original command or check current accounts.",
      );
    }
  };
  const disconnect = async (account: AccountSummary) => {
    if (!owner || !current() || !accountVerified(account)) return;
    const displayed = accountReadbackSchema.safeParse(account);
    if (!displayed.success) return;
    const prior = disconnects.current.get(account.id);
    if (
      prior &&
      (prior.phase === "pending" ||
        prior.phase === "uncertain" ||
        prior.read !== "observed" ||
        prior.observed?.revision !== account.revision)
    )
      return;
    const identity = `disconnect:${account.id}:${account.revision}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    const intent: DisconnectIntent = {
      token: {},
      accountId: account.id,
      revision: account.revision,
      provider: account.provider,
      displayName: account.displayName,
      body: JSON.stringify({
        requestKey: key,
        expectedAccountRevision: account.revision,
      }),
      phase: "uncertain",
      verified: prior?.verified ?? displayed.data,
      minimumRead: accountReadSequence.current + 1,
      read: "unverified",
    };
    disconnects.current.set(account.id, intent);
    await sendDisconnect(intent);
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
        {disconnectItems.length > 0 && (
          <section aria-label="Disconnect recovery" className="section-space">
            <h3>Disconnect readback</h3>
            <button
              type="button"
              disabled={status === "loading"}
              onClick={() => void load()}
            >
              Refresh current accounts
            </button>
            {disconnectItems.map((intent) => (
              <article key={intent.accountId}>
                <h4>{intent.displayName}</h4>
                <p>Original account revision {intent.revision}.</p>
                <p>
                  {intent.phase === "pending"
                    ? "Sending the original disconnect command…"
                    : intent.phase === "uncertain"
                      ? "The disconnect outcome is uncertain. Retry the original command or check current accounts."
                      : intent.phase === "refused"
                        ? "The disconnect command was refused. Check current accounts before another action."
                        : intent.receipt?.replayed
                          ? "The original disconnect receipt was replayed."
                          : "The original disconnect completed."}
                </p>
                {intent.phase === "uncertain" && (
                  <button
                    type="button"
                    onClick={() => void sendDisconnect(intent)}
                  >
                    Retry original disconnect
                  </button>
                )}
                <p>
                  {intent.read === "reading"
                    ? "Reading current account status…"
                    : intent.read === "partial"
                      ? "This account is not in the loaded results. Load more accounts to check its current status."
                      : intent.read === "missing"
                        ? "This account is absent from the complete current list. Its status is unverified."
                        : intent.read === "observed" && intent.observed
                          ? intent.observed.status === "disabled"
                            ? `Current account is disconnected at revision ${intent.observed.revision}.`
                            : intent.observed.status === "connected"
                              ? `Current account is connected at revision ${intent.observed.revision}. Review this row before another disconnect.`
                              : `Current account requires reconnection at revision ${intent.observed.revision}.`
                          : "Current account status is unverified."}
                </p>
              </article>
            ))}
          </section>
        )}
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
        {status === "ready" && accounts.length === 0 && nextCursor === null && (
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
                      ? owned.some((account) => !accountVerified(account))
                        ? nextCursor
                          ? "Account records in loaded results"
                          : "Account records"
                        : owned.every(
                              (account) => account.status === "disabled",
                            )
                          ? nextCursor
                            ? "Disconnected account history in loaded results"
                            : "Disconnected account history"
                          : nextCursor
                            ? "Accounts in loaded results"
                            : "Connected accounts"
                      : nextCursor
                        ? "No accounts in the loaded results"
                        : "No connected accounts"}
                  </p>
                  {owned.map((account) => {
                    const disconnectIntent = disconnects.current.get(
                      account.id,
                    );
                    const verifiedRow = accountVerified(account);
                    const disconnectBlocked =
                      !verifiedRow ||
                      (!!disconnectIntent &&
                        (disconnectIntent.phase === "pending" ||
                          disconnectIntent.phase === "uncertain" ||
                          disconnectIntent.read !== "observed" ||
                          disconnectIntent.observed?.revision !==
                            account.revision));
                    return (
                      <div key={account.id}>
                        <p className="muted">
                          {account.handle ? `${account.handle} · ` : ""}
                          {account.displayName} ·{" "}
                          {verifiedRow
                            ? account.status
                            : "Current status unverified"}
                          {owner && (
                            <button
                              type="button"
                              className="button compact"
                              disabled={
                                connectingProvider !== null ||
                                expiredStart !== null ||
                                selectionIntent !== null ||
                                recoveryWriting ||
                                !verifiedRow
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
                              disabled={disconnectBlocked}
                              onClick={() => void disconnect(account)}
                            >
                              {disconnectIntent?.phase === "pending"
                                ? "Disconnecting…"
                                : "Disconnect"}
                            </button>
                          )}
                        </p>
                        <AccountModes
                          account={account}
                          verified={verifiedRow}
                        />
                      </div>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="button compact"
                  disabled={
                    !owner ||
                    connectingProvider !== null ||
                    expiredStart !== null ||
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
            <p className="muted">
              Readiness covers loaded accounts. More account results are
              available.
            </p>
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
        {expiredStart && (
          <button
            type="button"
            disabled={
              !owner ||
              connectingProvider !== null ||
              recoveryWriting ||
              selectionIntent !== null
            }
            onClick={() => {
              if (
                !owner ||
                !current() ||
                oauthGuard.current.busy ||
                intentRef.current ||
                commandKeys.current.get(expiredStart.identity) !==
                  expiredStart.key
              )
                return;
              commandKeys.current.delete(expiredStart.identity);
              setExpiredStart(null);
              setStartNotice(
                "The expired request was cleared from this view. Choose a connection action to start another authorization. This does not cancel the earlier authorization.",
              );
            }}
          >
            Prepare a new authorization after review
          </button>
        )}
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
            {!deadlineFresh && (
              <p role="status">
                {deadlineAt === null
                  ? "The current authorization deadline is unavailable. Reload account choices before selecting an account."
                  : "This authorization expired. Fresh account selection is unavailable. Review or cancel it using the available actions."}
              </p>
            )}
            {deadlineFresh && oauthCandidates.candidates.length === 0 && (
              <p>
                No eligible account choices are currently available for this
                authorization.
              </p>
            )}
            {deadlineFresh &&
              oauthCandidates.candidates.map((candidate) => (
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
                !deadlineFresh ||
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
        <PlatformRequestForm
          open={requestOpen}
          current={current}
          notify={notify}
        />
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
