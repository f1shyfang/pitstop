import { createIntelligenceErasurePort } from "./erasure-repository";
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { type AppDb, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { IntelligenceError } from "../domain/errors";
import { IntelligenceRepository } from "./drizzle-repository";
import { createDefaultPilotResearchPorts } from "./pilot-research-composition";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import { readPublicSourceConfiguration } from "./public-source-configuration";

const candidate = z.object({
  workspace_id: z.uuid(),
  job_id: z.uuid(),
  cancel_requested: z.boolean(),
});
export type PilotSourceBatchResult = {
  jobsConsidered: number;
  jobsClaimed: number;
  jobsFinished: number;
  continuation: boolean;
};

/** Both operational entry points use this persisted-protocol discovery. No caller
 * supplies workspace, original owner, provider outcomes or settlement authority. */
export async function runPilotSourceResearchBatch(
  capability: ServiceCapability,
  options: { maxJobs: number; deadline: number; signal: AbortSignal },
  db: AppDb = getDb(),
): Promise<PilotSourceBatchResult> {
  const assert = () =>
    assertServiceCapability(capability, "intelligence.jobs.run");
  assert();
  const candidates = await db.transaction((tx) =>
    tx.execute(sql`
    SELECT j.workspace_id,j.id AS job_id,
           (o.cancel_requested_at IS NOT NULL) AS cancel_requested
      FROM intelligence_research_jobs j
      JOIN intelligence_pilot_research_operations o
        ON o.workspace_id=j.workspace_id AND o.job_id=j.id
     WHERE j.accounting_protocol='pilot_research_v1'
       AND j.type IN ('customer_sources','trend_sources')
       AND o.final_revision_id IS NULL
       AND ((o.cancel_requested_at IS NOT NULL AND j.state<>'cancelled')
         OR (j.state='queued' AND j.attempt=0 AND NOT EXISTS (
           SELECT 1 FROM intelligence_research_authorizations a
            WHERE a.workspace_id=j.workspace_id AND a.job_id=j.id)))
     ORDER BY (o.cancel_requested_at IS NOT NULL) DESC,j.queued_at,j.id
     LIMIT ${options.maxJobs}
  `),
  );
  assert();
  const result: PilotSourceBatchResult = {
    jobsConsidered: 0,
    jobsClaimed: 0,
    jobsFinished: 0,
    continuation: candidates.length >= options.maxJobs,
  };
  const repository = new IntelligenceRepository(async () => {
    throw new Error("worker_requires_trusted_service_transaction");
  }, createIntelligenceErasurePort());
  for (const raw of candidates) {
    if (options.signal.aborted || Date.now() >= options.deadline) {
      result.continuation = true;
      break;
    }
    assert();
    const row = candidate.parse(raw);
    const locator = { workspaceId: row.workspace_id, jobId: row.job_id };
    const execution = createPilotResearchExecutionService({
      db,
      ports: createDefaultPilotResearchPorts(),
      repository,
      readConfiguration(type) {
        const current = readPublicSourceConfiguration(type);
        if (!current.keyring)
          throw new IntelligenceError(
            "unavailable",
            "research_keyring_unavailable",
          );
        return {
          config: current.config,
          revision: current.revision,
          keyring: current.keyring,
        };
      },
      tavily: {
        apiKey: process.env.TAVILY_API_KEY,
        timeoutMs: Math.max(1, Math.min(15_000, options.deadline - Date.now())),
      },
      // Cancellation and known-outcome accounting do not need content HMAC keys.
      digestSecret: process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY ?? "",
      dispatchBudget: { deadline: options.deadline, signal: options.signal },
    });
    result.jobsConsidered++;
    let outcome = row.cancel_requested
      ? await execution.cancel(locator, capability)
      : await execution.execute(locator, capability);
    if (outcome.state === "unknown" && outcome.retry) {
      const handle = outcome.retry;
      try {
        outcome = await execution.retryPersistence(handle, capability);
      } catch {}
      if (outcome.state === "unknown") {
        try {
          outcome = await execution.reconcile(handle, capability);
        } catch {}
      }
    }
    assert();
    const [persisted] = await db.transaction((tx) =>
      tx.execute(sql`
      SELECT j.attempt,o.final_revision_id
        FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o
          ON o.workspace_id=j.workspace_id AND o.job_id=j.id
       WHERE j.workspace_id=${row.workspace_id}::uuid AND j.id=${row.job_id}::uuid
         AND j.accounting_protocol='pilot_research_v1'
    `),
    );
    assert();
    if (!row.cancel_requested && persisted?.attempt === 1) result.jobsClaimed++;
    if (outcome.state === "settled" && persisted?.final_revision_id)
      result.jobsFinished++;
    if (outcome.state === "not-dispatched") result.continuation = true;
  }
  return result;
}
