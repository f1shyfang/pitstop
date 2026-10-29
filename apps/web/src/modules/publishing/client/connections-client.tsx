"use client";

import { useCallback, useEffect, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { AccountSummary } from "../contracts";

const providers = ["TikTok", "Instagram", "YouTube", "LinkedIn"] as const;
type OAuthCandidate = Readonly<{
  providerSubject: string;
  displayName: string;
  handle: string | null;
  capabilities: Readonly<Record<string, boolean>>;
}>;
type OAuthCandidates = Readonly<{
  flowId: string;
  provider: string;
  expiresAt: string;
  candidates: readonly OAuthCandidate[];
}>;

export function ConnectionsClient({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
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
  const load = useCallback(async () => {
    setStatus("loading");
    try {
      setAccounts(
        await request<AccountSummary[]>(
          "/api/publishing/workspaces/:workspaceId/accounts",
        ),
      );
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [request]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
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
      .catch(() =>
        notify(
          "Account choices could not be loaded. Restart connection to try again.",
        ),
      )
      .finally(() => setLoadingCandidates(false));
  }, [notify, request]);
  const connect = async (provider: string) => {
    setConnectingProvider(provider);
    try {
      const result = await request<{ authorizationUrl: string }>(
        `/api/publishing/workspaces/:workspaceId/connections/${provider}`,
        { method: "POST", body: "{}" },
      );
      window.location.assign(result.authorizationUrl);
    } catch {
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
          body: JSON.stringify({ providerSubject: selectedCandidate }),
        },
      );
      window.history.replaceState({}, "", window.location.pathname);
      setOAuthCandidates(null);
      notify("Social account connected.");
      await load();
    } catch {
      notify(
        "Account could not be connected. Refresh the choices or reconnect.",
      );
    } finally {
      setSaving(false);
    }
  };
  const disconnect = async (accountId: string) => {
    setDisconnectingAccount(accountId);
    try {
      await request(
        `/api/publishing/workspaces/:workspaceId/accounts/${encodeURIComponent(accountId)}/connection`,
        {
          method: "DELETE",
          body: "{}",
        },
      );
      notify("Social account disconnected.");
      await load();
    } catch {
      notify("Social account could not be disconnected.");
    } finally {
      setDisconnectingAccount(null);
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
        <h2 className="label">Where Relay posts</h2>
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
                        {account.status !== "disabled" && (
                          <button
                            type="button"
                            className="button compact"
                            disabled={disconnectingAccount === account.id}
                            onClick={() => void disconnect(account.id)}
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
                  disabled={connectingProvider !== null}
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
              disabled={saving || !selectedCandidate}
              onClick={() => void selectCandidate()}
            >
              {saving ? "Connecting…" : "Connect selected account"}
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
