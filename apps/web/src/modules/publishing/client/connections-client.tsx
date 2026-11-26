"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import type { AccountSummary } from "../contracts";
import { ConnectionRecoveryList } from "./connection-recovery-list";

const providers = ["TikTok", "Instagram", "YouTube", "LinkedIn"] as const;
type OAuthCandidate = Readonly<{
  providerSubject: string;
  displayName: string;
  handle: string | null;
  capabilities: Readonly<Record<string, boolean>>;
}>;
type OAuthCandidates = Readonly<{
  flowId: string;
  revision: string;
  candidates: readonly OAuthCandidate[];
}>;

export function ConnectionsClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const owner = workspace.selectedWorkspace?.role === "owner";
  const scope = `${workspace.actor?.id}:${workspace.selectedWorkspace?.id}:${workspace.generation}`;
  const commandKeys = useRef(new Map<string, string>());
  const [opening, setOpening] = useState<PilotConnectionOpeningSummary | null>(
    null,
  );
  const [openingReviewed, setOpeningReviewed] = useState(false);
  const [openingUnavailable, setOpeningUnavailable] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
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
  const load = useCallback(async () => {
    setStatus("loading");
    try {
      setAccounts(
        await request<AccountSummary[]>(
          "/api/publishing/workspaces/:workspaceId/accounts",
        ),
      );
      setStatus("ready");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setStatus("error");
      return;
    }
    if (owner) {
      try {
        setOpening(
          await request<PilotConnectionOpeningSummary>(
            "/api/publishing/workspaces/:workspaceId/connection-capacity",
          ),
        );
        setOpeningUnavailable(false);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setOpening(null);
        setOpeningUnavailable(true);
      }
    }
  }, [owner, request]);
  useEffect(() => {
    void scope;
    commandKeys.current.clear();
    setAccounts([]);
    setOpening(null);
    setOpeningReviewed(false);
    setOpeningUnavailable(false);
    setOAuthCandidates(null);
    setSelectedCandidate("");
    setConnectingProvider(null);
    setDisconnectingAccount(null);
    setRecoveryVersion(0);
  }, [scope]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!owner) return;
    const flowId = new URLSearchParams(window.location.search).get(
      "publishingFlow",
    );
    if (!flowId) return;
    setLoadingCandidates(true);
    void request<OAuthCandidates>(
      `/api/publishing/oauth/:workspaceId/${encodeURIComponent(flowId)}`,
    )
      .then((result) => {
        setOAuthCandidates(result);
        setSelectedCandidate(result.candidates[0]?.providerSubject ?? "");
      })
      .catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
        notify(
          "Account choices could not be loaded. Restart connection to try again.",
        );
      })
      .finally(() => setLoadingCandidates(false));
  }, [notify, owner, request]);
  const connect = async (provider: string, account?: AccountSummary) => {
    if (!owner) return;
    setConnectingProvider(provider);
    const identity = `connect:${provider}:${account?.id ?? ""}:${account?.revision ?? ""}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    try {
      const result = await request<{ authorizationUrl: string }>(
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
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setRecoveryVersion((value) => value + 1);
      notify(
        `${provider} connection is not available. Check provider setup and workspace access.`,
      );
      setConnectingProvider(null);
    }
  };
  const selectCandidate = async () => {
    if (!oauthCandidates || !selectedCandidate) return;
    setSaving(true);
    try {
      await request(
        `/api/publishing/oauth/:workspaceId/${encodeURIComponent(oauthCandidates.flowId)}/select`,
        {
          method: "POST",
          body: JSON.stringify({
            providerSubject: selectedCandidate,
            expectedFlowRevision: oauthCandidates.revision,
          }),
        },
      );
      window.history.replaceState({}, "", window.location.pathname);
      setOAuthCandidates(null);
      notify("Social account connected.");
      await load();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      notify(
        "Account could not be connected. Refresh the choices or reconnect.",
      );
    } finally {
      setSaving(false);
    }
  };
  const disconnect = async (account: AccountSummary) => {
    if (!owner) return;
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
      notify("Social account disconnected.");
      await load();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      notify("Social account could not be disconnected.");
    } finally {
      setDisconnectingAccount(null);
    }
  };
  const cancelSelection = async () => {
    if (!owner || !oauthCandidates) return;
    setSaving(true);
    try {
      await request(
        `/api/publishing/oauth/:workspaceId/${encodeURIComponent(oauthCandidates.flowId)}/cancel`,
        {
          method: "POST",
          body: JSON.stringify({
            expectedFlowRevision: oauthCandidates.revision,
          }),
        },
      );
      window.history.replaceState({}, "", window.location.pathname);
      setOAuthCandidates(null);
      notify("Connection authorization cancelled.");
      await load();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      notify(
        "The authorization changed. Reload its current choices before cancelling.",
      );
    } finally {
      setSaving(false);
    }
  };
  const recover = async () => {
    if (!owner || !openingReviewed || !opening?.snapshotSequence) return;
    setRecovering(true);
    const identity = `opening:${opening.snapshotSequence}`;
    const key = commandKeys.current.get(identity) ?? crypto.randomUUID();
    commandKeys.current.set(identity, key);
    try {
      setOpening(
        await request<PilotConnectionOpeningSummary>(
          "/api/publishing/workspaces/:workspaceId/connection-capacity",
          {
            method: "POST",
            body: JSON.stringify({
              operationId: key,
              expectedSnapshotSequence: opening.snapshotSequence,
              disclosureVersion: "current-publishing-connections-v1",
            }),
          },
        ),
      );
      setOpeningReviewed(false);
      await load();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      notify(
        "Connection capacity could not be verified. Existing accounts and unfinished authorizations remain counted.",
      );
    } finally {
      setRecovering(false);
    }
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    try {
      await request("/api/publishing/workspaces/:workspaceId/requests", {
        method: "POST",
        body: JSON.stringify({ platform, details }),
      });
      notify("Platform request saved.");
      setDetails("");
      setRequestOpen(false);
    } catch {
      notify("Platform request could not be saved. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <section className="surface section-space">
        <h2 className="label">Where Guido posts</h2>
        <ConnectionRecoveryList
          notify={notify}
          refreshKey={recoveryVersion}
          onChanged={async (closedFlowId) => {
            if (oauthCandidates?.flowId === closedFlowId) {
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
            const owned = accounts.filter(
              (account) => account.provider === provider.toLowerCase(),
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
                            disabled={connectingProvider !== null}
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
            {oauthCandidates.candidates.map((candidate) => (
              <label className="info-row" key={candidate.providerSubject}>
                <input
                  type="radio"
                  name="publishing-account-candidate"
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
              disabled={!owner || saving || !selectedCandidate}
              onClick={() => void selectCandidate()}
            >
              {saving ? "Connecting…" : "Connect selected account"}
            </button>
            <button
              type="button"
              className="button compact"
              disabled={!owner || saving}
              onClick={() => void cancelSelection()}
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
