"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { BillingSummary } from "./BillingSettings";

type ApiDecision = "allowed" | "denied" | "unavailable";
type AccessView = {
  decision: ApiDecision;
  reason: string;
};
type Summary = Pick<BillingSummary, "capabilities">;

const reasonCopy: Record<string, string> = {
  approved: "API access is included in the verified plan.",
  not_in_approved_plan: "API access is not included in the verified plan.",
  subscription_not_verified:
    "Billing status has not been verified for this workspace.",
  catalog_mapping_missing: "The current plan details are incomplete.",
  existing_usage_over_cap: "The current usage is above the plan limit.",
};

/** Returns a safe, user-facing result only for the API entitlement in a summary. */
export function getApiAccessView(summary: Summary | null): AccessView {
  const entitlement = summary?.capabilities.find(
    ({ capability }) => capability === "api.access",
  );
  if (!entitlement || !isApiDecision(entitlement.decision)) {
    return {
      decision: "unavailable",
      reason: "API access could not be verified right now.",
    };
  }
  return {
    decision: entitlement.decision,
    reason:
      reasonCopy[entitlement.reason] ??
      (entitlement.decision === "allowed"
        ? "API access is included in the verified plan."
        : entitlement.decision === "denied"
          ? "API access is not included in the verified plan."
          : "API access could not be verified right now."),
  };
}

function isApiDecision(value: string): value is ApiDecision {
  return value === "allowed" || value === "denied" || value === "unavailable";
}

type QueryState =
  | { scope: string; status: "loading" }
  | { scope: string; status: "ready"; view: AccessView }
  | { scope: string; status: "unavailable" };

export function ApiEntitlementPanel() {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const workspaceId = workspace.selectedWorkspace?.id ?? "";
  const scope = useMemo(
    () => `${workspace.generation}:${workspaceId}`,
    [workspace.generation, workspaceId],
  );
  const enabled = workspace.status === "ready" && Boolean(workspaceId);
  const [query, setQuery] = useState<QueryState>({
    scope,
    status: enabled ? "loading" : "unavailable",
  });

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setQuery({ scope, status: "unavailable" });
      return () => {
        active = false;
      };
    }
    setQuery({ scope, status: "loading" });
    request<Summary>("/api/billing/workspaces/:workspaceId/summary")
      .then((summary) => {
        if (active)
          setQuery({ scope, status: "ready", view: getApiAccessView(summary) });
      })
      .catch(() => {
        if (active) setQuery({ scope, status: "unavailable" });
      });
    return () => {
      active = false;
    };
  }, [enabled, request, scope]);

  const status =
    workspace.status === "loading"
      ? "loading"
      : workspace.status === "signed_out"
        ? "signed_out"
        : workspace.status === "ready" && !workspaceId
          ? "no_workspace"
          : workspace.status === "error"
            ? "unavailable"
            : query.scope !== scope || query.status === "loading"
              ? "loading"
              : query.status === "ready"
                ? query.view.decision
                : "unavailable";
  const view =
    query.scope === scope && query.status === "ready" ? query.view : null;

  return (
    <section className="surface">
      <h2>API access</h2>
      {status === "loading" && <p>Checking this workspace’s API access…</p>}
      {status === "signed_out" && (
        <p>Sign in to view API access for a workspace.</p>
      )}
      {status === "no_workspace" && (
        <p>Select a workspace to view its API access.</p>
      )}
      {status === "allowed" && (
        <>
          <p>{view?.reason}</p>
          <p>API key management is not available yet.</p>
        </>
      )}
      {status === "denied" && (
        <>
          <p>{view?.reason}</p>
          <Link href="/settings/billing">View plans</Link>
        </>
      )}
      {status === "unavailable" && (
        <p>
          {view?.reason ??
            "API access could not be verified right now. Try again later."}
        </p>
      )}
      <div className="settings-links">
        <Link href="https://developers.usefastlane.ai/">
          <span>
            <strong>API docs</strong>
            <p>Endpoints, sign-in and examples</p>
          </span>
        </Link>
        <Link href="https://app.usefastlane.ai/SKILL.md">
          <span>
            <strong>Agent skill</strong>
            <p>SKILL.md for Claude Code, Codex or another Markdown agent</p>
          </span>
        </Link>
      </div>
    </section>
  );
}
