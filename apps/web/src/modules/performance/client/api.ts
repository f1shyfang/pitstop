import { useCallback } from "react";
import { useWorkspaceApi } from "@/lib/client/api-fetch";

export type AnalyticsSummary = {
  range: { from: string; to: string };
  totals: {
    metric: string;
    value: string | null;
    knownSubtotal?: string | null;
    reason?: string | null;
    definition?: string | null;
  }[];
  currencyTotals: {
    currency: string;
    amountMinor: string | null;
    knownSubtotalMinor: string | null;
    coverage: string;
    definitionVersion: string;
  }[];
  coverage: { metric: string; state: string; verifiedAt: string | null }[];
  freshness: string;
  completeness: string;
  series: {
    metric: string;
    from: string;
    to: string;
    value: string | null;
    amountMinor: string | null;
    currency: string | null;
    definition: string;
    provenance: string;
    revision: string | null;
    boundaryRevisions: {
      baseline: string | null;
      endpoint: string | null;
    } | null;
  }[];
  capabilities?: {
    provider: string;
    configured: boolean;
    metrics: readonly string[];
    reason?: string;
  }[];
  sources: {
    id: string;
    provider: string;
    state: string;
    capabilities: unknown;
  }[];
};

export function usePerformanceRequest(denial?: "resource-denied") {
  const { request } = useWorkspaceApi(denial);
  return useCallback(
    <T>(path: string, init?: RequestInit) => request<T>(path, init),
    [request],
  );
}

export function defaultRange(days = 28) {
  const to = new Date();
  to.setUTCHours(0, 0, 0, 0);
  to.setUTCDate(to.getUTCDate() + 1);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - days);
  return { from: from.toISOString(), to: to.toISOString() };
}
