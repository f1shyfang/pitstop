"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Campaign = {
  id: string;
  name: string;
  objective: string | null;
  lifecycle: string;
  revision: number;
  accountId: string | null;
  amountMinor: string | null;
  currency: string | null;
  activationState: string;
};

export function PaidAdvertisingSettings() {
  const { request } = useWorkspaceApi();
  const workspace = useWorkspace();
  const requestRef = useRef(request);
  requestRef.current = request;
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, startTransition] = useTransition();

  const refresh = async () => {
    setLoading(true);
    try {
      const rows = await requestRef.current<Campaign[]>(
        "/api/advertising/:workspaceId/campaigns",
      );
      setCampaigns(rows);
      setMessage("");
    } catch (error) {
      setMessage(
        error instanceof ApiError
          ? error.message
          : "Campaign drafts could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setCampaigns([]);
    void refresh();
    // The API helper still verifies actor/workspace generation after each response.
    // Refresh when the provider changes workspace without depending on its object identity.
    // biome-ignore lint/correctness/useExhaustiveDependencies: workspace generation is the stable refresh key.
  }, [workspace.generation]);

  function createDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;
    startTransition(async () => {
      try {
        await requestRef.current<Campaign>(
          "/api/advertising/:workspaceId/campaigns",
          {
            method: "POST",
            body: JSON.stringify({ name: cleanName }),
          },
        );
        setName("");
        setMessage(
          "Offline draft saved. No ad account or provider call was used.",
        );
        await refresh();
      } catch (error) {
        setCampaigns([]);
        setMessage(
          error instanceof ApiError
            ? error.message
            : "Draft could not be saved.",
        );
      }
    });
  }

  return (
    <section className="surface section-space">
      <h2>Paid advertising</h2>
      <p>
        Meta account connection is unavailable until approved server credentials
        and the secret store are configured. You can still create offline
        drafts.
      </p>
      <form onSubmit={createDraft}>
        <label htmlFor="advertising-campaign-name">New campaign draft</label>
        <input
          id="advertising-campaign-name"
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Campaign name"
        />
        <button type="submit" disabled={pending || !name.trim()}>
          {pending ? "Saving…" : "Create offline draft"}
        </button>
      </form>
      {message && <p role="status">{message}</p>}
      <h3>Campaign drafts</h3>
      {loading ? (
        <p>Loading drafts…</p>
      ) : campaigns.length ? (
        <ul>
          {campaigns.map((campaign) => (
            <li key={campaign.id}>
              <strong>{campaign.name}</strong> · {campaign.lifecycle} · revision{" "}
              {campaign.revision}
              {!campaign.accountId && " · no ad account attached"}
            </li>
          ))}
        </ul>
      ) : (
        <p>No campaign drafts yet.</p>
      )}
    </section>
  );
}
