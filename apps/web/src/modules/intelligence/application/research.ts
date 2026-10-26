import { createHash, randomUUID } from "node:crypto";
import { IntelligenceError } from "../domain/errors";
import type { AppTxExecutor } from "../infrastructure/drizzle-repository";

export type ResearchType =
  | "competitor_ads"
  | "customer_sources"
  | "trend_sources"
  | "customer_analysis"
  | "trends";
export type ResearchCommand = {
  type: ResearchType;
  competitorIds?: string[];
  query?: string;
};
export type ResearchInputSnapshot = { id: string; version: number };
export type ResearchConfig = {
  metaReady: boolean;
  tavilyReady: boolean;
  analysisReady: boolean;
  workerReady: boolean;
  privacyReady: boolean;
  maxCompetitors: number;
};
export interface IntelligenceBillingPort {
  reserve(
    tx: AppTxExecutor,
    input: {
      jobId: string;
      workspaceId: string;
      actorId: string;
      provider: string;
      purpose: ResearchType;
    },
  ): Promise<{ reservationId: string; billable: boolean }>;
  capture(
    tx: AppTxExecutor,
    reservationId: string,
    usageReference: string,
  ): Promise<void>;
  release(
    tx: AppTxExecutor,
    reservationId: string,
    outcome: "verified_not_dispatched",
  ): Promise<void>;
  reconcile(
    tx: AppTxExecutor,
    reservationId: string,
  ): Promise<"settled" | "release_safe" | "unknown">;
}

export function validateResearchCommand(
  command: ResearchCommand,
  config: ResearchConfig,
) {
  if (command.type === "customer_analysis" || command.type === "trends") {
    if (!config.analysisReady)
      throw new IntelligenceError(
        "unavailable",
        "analysis_provider_not_configured",
      );
  } else if (command.type === "competitor_ads") {
    if (!config.metaReady)
      throw new IntelligenceError(
        "unavailable",
        "meta_research_not_configured",
      );
    const ids = command.competitorIds ?? [];
    if (
      !ids.length ||
      ids.length > config.maxCompetitors ||
      new Set(ids).size !== ids.length
    )
      throw new IntelligenceError("validation", "invalid_competitor_scope");
  } else {
    if (!config.tavilyReady)
      throw new IntelligenceError("unavailable", "tavily_not_configured");
    if (!command.query?.trim() || command.query.length > 500)
      throw new IntelligenceError("validation", "invalid_search_query");
  }
  if (!config.workerReady)
    throw new IntelligenceError("unavailable", "durable_worker_not_configured");
}

export function canonicalScope(
  type: ResearchType,
  snapshots: ResearchInputSnapshot[],
  query?: string,
) {
  const sorted = [...snapshots].sort((a, b) => a.id.localeCompare(b.id));
  return createHash("sha256")
    .update(
      JSON.stringify({
        type,
        ids: sorted.map((r) => r.id),
        query: query?.trim().normalize("NFKC") ?? null,
      }),
    )
    .digest("hex");
}

export function newResearchJobId() {
  return randomUUID();
}
