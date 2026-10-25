"use client";

import { useCallback, useEffect, useState } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { AccountSummary } from "../contracts";

const providers = ["TikTok", "Instagram", "YouTube", "LinkedIn"] as const;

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
            const capability = owned
              .flatMap((account) => account.capabilities)
              .find((item) => !item.available);
            return (
              <div className="info-row" key={provider}>
                <div>
                  <strong>{provider}</strong>
                  <p>
                    {owned.length
                      ? owned
                          .map(
                            (account) =>
                              `${account.handle ? `${account.handle} · ` : ""}${account.status}`,
                          )
                          .join(", ")
                      : "No connected accounts"}
                    {capability
                      ? ` · ${capability.reason.replaceAll("_", " ")}`
                      : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className="button compact"
                  disabled
                  title="Provider OAuth setup is unavailable until the workspace administrator configures it"
                >
                  {owned.length ? "Manage" : "Connect"}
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
