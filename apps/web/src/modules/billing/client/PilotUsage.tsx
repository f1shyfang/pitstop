"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { PilotMeterSnapshot } from "../application/pilot-ports";
import type { PilotMeter } from "../domain/pilot-policy";
import type { PilotSummaryDto } from "../presentation/pilot-summary";

const features: readonly [PilotMeter, string][] = [
  ["creative.static", "Images"],
  ["creative.video", "Videos"],
  ["intelligence.research", "Research"],
  ["intelligence.competitors", "Active competitors"],
  ["planning.relay", "Guido requests"],
  ["storage.bytes", "Shared storage"],
  ["publishing.connections", "Social connections"],
  ["publishing.posts", "Published posts"],
  ["planning.campaigns", "Active campaigns"],
  ["advertising.campaigns", "Active ad campaigns"],
];

type Query = { scope: string } & (
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; summary: PilotSummaryDto }
);

function scopeKey(state: WorkspaceState) {
  return JSON.stringify([
    state.status,
    state.actor?.id,
    state.selectedWorkspace?.id,
    state.generation,
  ]);
}

function safeSummary(summary: PilotSummaryDto): boolean {
  if (summary?.policyVersion !== "mvp-free-pilot-v1") return false;
  if (summary.state === "unconfigured")
    return summary.meters === null && summary.policyHash === null;
  if (
    !["active", "revoked"].includes(summary.state) ||
    !/^[a-f0-9]{64}$/.test(summary.policyHash)
  )
    return false;
  const integer = (value: unknown) =>
    typeof value === "string" && /^(0|[1-9]\d{0,39})$/.test(value);
  return features.every(([key]) => {
    const meter = summary.meters?.[key];
    return (
      meter &&
      integer(meter.limit) &&
      ["lifetime", "capacity"].includes(meter.kind) &&
      typeof meter.mutationBindingReady === "boolean" &&
      (meter.remaining === null || integer(meter.remaining)) &&
      (meter.overLimit === null || typeof meter.overLimit === "boolean") &&
      (meter.totals?.state === "verified"
        ? integer(meter.totals.used) && integer(meter.totals.held)
        : meter.totals?.state === "unavailable")
    );
  });
}

function usePilotUsage() {
  const workspace = useWorkspace();
  const { request } = useWorkspaceApi();
  const scope = scopeKey(workspace);
  const enabled =
    workspace.status === "ready" &&
    Boolean(workspace.actor && workspace.selectedWorkspace);
  const [query, setQuery] = useState<Query>({ scope, status: "loading" });
  const [revision, setRevision] = useState(0);
  const currentRevision = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const controller = new AbortController();
    setQuery({ scope, status: "loading" });
    request<PilotSummaryDto>("/api/billing/workspaces/:workspaceId/pilot", {
      signal: controller.signal,
    })
      .then((summary) => {
        if (!safeSummary(summary)) throw Error("Pilot summary unavailable.");
        if (active && revision === currentRevision.current)
          setQuery({ scope, status: "ready", summary });
      })
      .catch(() => {
        if (active && revision === currentRevision.current)
          setQuery({ scope, status: "unavailable" });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, request, scope, revision]);
  const current = workspace.current();
  const visible: Query =
    scope !== scopeKey(current) || query.scope !== scope
      ? { scope, status: "loading" }
      : query;
  return {
    query: visible,
    enabled: enabled && scope === scopeKey(current),
    workspace: current,
    refresh() {
      setQuery({ scope, status: "loading" });
      currentRevision.current += 1;
      setRevision(currentRevision.current);
    },
  };
}

export function PilotAccountStatus() {
  const { query, enabled, workspace } = usePilotUsage();
  if (!enabled)
    return (
      <small>
        {workspace.status === "signed_out"
          ? "Sign in for Pilot status"
          : "Select a workspace for Pilot status"}
      </small>
    );
  if (query.status === "loading") return <small>Checking Pilot status…</small>;
  if (query.status === "unavailable")
    return <small>Pilot status unavailable</small>;
  return (
    <small>
      {query.summary.state === "active"
        ? "Free Pilot · active"
        : query.summary.state === "revoked"
          ? "Pilot access revoked"
          : "Not enrolled in Pilot"}
    </small>
  );
}

function amount(value: string, bytes: boolean) {
  if (!bytes) return new Intl.NumberFormat("en").format(BigInt(value));
  const count = Number(value);
  if (count >= 1024 ** 3)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(count / 1024 ** 3)} GiB`;
  if (count >= 1024 ** 2)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(count / 1024 ** 2)} MiB`;
  if (count >= 1024)
    return `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(count / 1024)} KiB`;
  return `${value} bytes`;
}

function UsageRow({
  name,
  meter,
  bytes,
  active,
}: {
  name: string;
  meter: PilotMeterSnapshot;
  bytes: boolean;
  active: boolean;
}) {
  const verified = meter.totals.state === "verified";
  const remaining = meter.remaining;
  const available =
    active &&
    verified &&
    meter.mutationBindingReady &&
    meter.remaining !== null;
  return (
    <tr>
      <th scope="row">
        {name}
        <br />
        <small>
          {meter.kind === "lifetime"
            ? "Lifetime allowance"
            : "Concurrent capacity"}
        </small>
      </th>
      <td>{amount(meter.limit, bytes)}</td>
      <td>
        {meter.totals.state === "verified"
          ? amount(meter.totals.used, bytes)
          : "Unknown"}
      </td>
      <td>
        {meter.totals.state === "verified"
          ? amount(meter.totals.held, bytes)
          : "Unknown"}
      </td>
      <td>
        {available && remaining !== null
          ? amount(remaining, bytes)
          : "Unavailable"}
        <br />
        <small>
          {!active
            ? "Access revoked"
            : !verified
              ? "Usage could not be verified"
              : !meter.mutationBindingReady
                ? "Action not available"
                : meter.overLimit
                  ? "Over limit"
                  : meter.remaining === "0"
                    ? "Limit reached"
                    : null}
        </small>
      </td>
    </tr>
  );
}

function UsageTable({
  summary,
  workspaceName,
}: {
  summary: Exclude<PilotSummaryDto, { state: "unconfigured" }>;
  workspaceName: string;
}) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table
        data-policy-version={summary.policyVersion}
        data-policy-hash={summary.policyHash}
      >
        <caption>Recorded allowance for {workspaceName}</caption>
        <thead>
          <tr>
            <th scope="col">Feature</th>
            <th scope="col">Limit</th>
            <th scope="col">Used</th>
            <th scope="col">Held</th>
            <th scope="col">Remaining</th>
          </tr>
        </thead>
        <tbody>
          {features.map(([key, name]) => (
            <UsageRow
              key={key}
              name={name}
              meter={summary.meters[key]}
              bytes={key === "storage.bytes"}
              active={summary.state === "active"}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PilotUsagePanel() {
  const { query, enabled, workspace, refresh } = usePilotUsage();
  return (
    <section className="surface" aria-labelledby="pilot-usage-title">
      <h2 id="pilot-usage-title">Pilot usage</h2>
      {!enabled ? (
        <p>
          {workspace.status === "signed_out"
            ? "Sign in to check Pilot usage."
            : "Select a workspace to check Pilot usage."}
        </p>
      ) : query.status === "loading" ? (
        <p role="status">Checking this workspace’s Pilot usage…</p>
      ) : query.status === "unavailable" ? (
        <p role="alert">Pilot usage could not be verified. Try again.</p>
      ) : query.summary.state === "unconfigured" ? (
        <>
          <p>This workspace is not enrolled in the free Pilot.</p>
          <Link href="/brand">Review Pilot enrollment in Brand</Link>
        </>
      ) : (
        <>
          <p>
            {query.summary.state === "revoked"
              ? "Pilot access was revoked. New actions are unavailable; recorded usage is shown below."
              : "This workspace’s free Pilot is active. Pending work holds allowance until its outcome is confirmed."}
          </p>
          <UsageTable
            summary={query.summary}
            workspaceName={
              workspace.selectedWorkspace?.name ?? "this workspace"
            }
          />
          <p>
            Lifetime allowances do not refill. Concurrent capacity becomes
            available after the original work or resource is released. A
            remaining allowance does not confirm provider availability.
          </p>
        </>
      )}
      {enabled ? (
        <div className="section-space">
          <Button onClick={refresh} disabled={query.status === "loading"}>
            Refresh Pilot usage
          </Button>
        </div>
      ) : null}
    </section>
  );
}
