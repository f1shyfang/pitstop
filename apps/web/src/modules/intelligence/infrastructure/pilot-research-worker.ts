import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { type AppDb, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { ERASURE_PROTOCOL, parseErasureKeyring } from "../application/erasure";
import { workerRequestSchema } from "../application/worker";
import { IntelligenceError } from "../domain/errors";
import { readCompetitorConfiguration } from "./competitor-configuration";
import { competitorGeneration } from "./competitor-generation";
import { IntelligenceRepository } from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";
import { createPilotCompetitorExecutionService } from "./pilot-competitor-execution";
import { createDefaultPilotResearchPorts } from "./pilot-research-composition";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import { readPublicSourceConfiguration } from "./public-source-configuration";

const researchType = z.enum([
  "customer_sources",
  "trend_sources",
  "competitor_ads",
]);
const count = z.number().int().min(0).max(10);
const candidate = z.object({
  workspace_id: z.uuid(),
  job_id: z.uuid(),
  type: researchType,
  cancel_requested: z.boolean(),
  authorization_count: count,
  finality_count: count,
});
const persistedState = z.object({
  attempt: z.number().int().nonnegative(),
  final_revision_id: z.uuid().nullable(),
  authorization_count: count,
  finality_count: count,
  actionable: z.boolean(),
});
export type PilotSourceBatchResult = {
  jobsConsidered: number;
  jobsClaimed: number;
  jobsFinished: number;
  continuation: boolean;
};
type Locator = { workspaceId: string; jobId: string };
type Outcome<Handle> = {
  state: "settled" | "progress" | "unknown" | "not-dispatched";
  retry?: Handle;
  changed?: boolean;
};
type Execution<Handle> = {
  execute: (
    locator: Locator,
    cap: ServiceCapability,
  ) => Promise<Outcome<Handle>>;
  cancel: (
    locator: Locator,
    cap: ServiceCapability,
  ) => Promise<Outcome<Handle>>;
  retryPersistence: (
    handle: Handle,
    cap: ServiceCapability,
  ) => Promise<Outcome<Handle>>;
  reconcile: (
    handle: Handle,
    cap: ServiceCapability,
  ) => Promise<Outcome<Handle>>;
};

// Shared persisted predicates are used before LIMIT and after each invocation.
// They make no provider call and grant no dispatch or settlement authority.
const familyFrom = sql`FROM intelligence_research_jobs j
  JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id
  JOIN intelligence_workspace_state s ON s.workspace_id=j.workspace_id
  JOIN identity_workspaces w ON w.id=j.workspace_id
  JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id`;
const acceptedFamily = sql`j.accounting_protocol='pilot_research_v1' AND j.type IN ('customer_sources','trend_sources','competitor_ads') AND o.final_revision_id IS NULL`;
const unsubmitted = sql`EXISTS(SELECT 1 FROM intelligence_research_children c
  LEFT JOIN intelligence_research_authorizations a USING(workspace_id,job_id,child_ordinal)
  LEFT JOIN intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal)
  WHERE c.workspace_id=j.workspace_id AND c.job_id=j.id AND a.dispatch_id IS NULL AND f.terminal_id IS NULL)`;
const cancellation = sql`o.cancel_requested_at IS NOT NULL AND ${unsubmitted}`;
const dispatchable = sql`o.cancel_requested_at IS NULL
  AND ((j.state='queued' AND j.attempt=0) OR (j.type='competitor_ads' AND j.state='running' AND j.attempt=1))
  AND ${unsubmitted}
  AND NOT(j.state='running' AND (j.lease_until>clock_timestamp()) IS TRUE AND EXISTS(
    SELECT 1 FROM intelligence_research_authorizations a LEFT JOIN intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal)
     WHERE a.workspace_id=j.workspace_id AND a.job_id=j.id AND a.execution_fence=j.fencing_token AND f.terminal_id IS NULL))
  AND g.state='active' AND w.owner_user_id=j.requested_by
  AND EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=j.workspace_id AND m.user_id=j.requested_by)
  AND ${competitorGeneration}=s.generation AND jsonb_array_length(j.input_refs)=o.planned_count
  AND (j.type<>'competitor_ads' OR NOT EXISTS(
    SELECT 1 FROM intelligence_research_children c
    LEFT JOIN intelligence_research_authorizations a USING(workspace_id,job_id,child_ordinal)
    LEFT JOIN intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal)
    LEFT JOIN intelligence_competitors t ON t.workspace_id=c.workspace_id AND t.id=c.competitor_id
    WHERE c.workspace_id=j.workspace_id AND c.job_id=j.id AND a.dispatch_id IS NULL AND f.terminal_id IS NULL
      AND (t.id IS NULL OR t.version<>c.target_version OR t.archived_at IS NOT NULL OR t.meta_page_id IS NULL OR t.meta_page_id !~ '^[0-9]{1,32}$')))`;
const authorizations = sql`(SELECT count(*)::integer FROM intelligence_research_authorizations a WHERE a.workspace_id=j.workspace_id AND a.job_id=j.id)`;
const finalities = sql`(SELECT count(*)::integer FROM intelligence_research_finalities f WHERE f.workspace_id=j.workspace_id AND f.job_id=j.id)`;

/** Preserves the operational entry point for source and competitor Pilot families.
 * Discovery is advisory; real execution rechecks every authoritative fence. */
export async function runPilotSourceResearchBatch(
  capability: ServiceCapability,
  options: { maxJobs: number; deadline: number; signal: AbortSignal },
  db?: AppDb,
): Promise<PilotSourceBatchResult> {
  const assert = () =>
    assertServiceCapability(capability, "intelligence.jobs.run");
  assert();
  const limit = workerRequestSchema.shape.maxJobs
    .removeDefault()
    .safeParse(options.maxJobs);
  if (!limit.success || !Number.isFinite(options.deadline))
    throw new IntelligenceError("validation", "invalid_worker_options");
  const hasTime = () =>
    !options.signal.aborted && Date.now() < options.deadline;
  const result: PilotSourceBatchResult = {
    jobsConsidered: 0,
    jobsClaimed: 0,
    jobsFinished: 0,
    continuation: false,
  };
  if (!hasTime()) return { ...result, continuation: true };
  const database = db ?? getDb();
  const types = await database.transaction((tx) =>
    tx.execute(
      sql`SELECT DISTINCT j.type ${familyFrom} WHERE ${acceptedFamily} AND ${dispatchable}`,
    ),
  );
  assert();
  const dispatchTerms: SQL[] = [];
  for (const { type } of z
    .array(z.object({ type: researchType }))
    .max(3)
    .parse(types)) {
    if (!hasTime()) return { ...result, continuation: true };
    assert();
    try {
      const current =
        type === "competitor_ads"
          ? readCompetitorConfiguration()
          : readPublicSourceConfiguration(type);
      if (
        !current.ready ||
        !current.keyring ||
        !current.config.workerReady ||
        !current.config.privacyReady ||
        (type === "competitor_ads"
          ? !current.config.metaReady
          : !current.config.tavilyReady)
      )
        continue;
      const erasure = parseErasureKeyring(
        process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING,
      );
      const erasureKeys = sql`ARRAY[${sql.join(
        erasure.keys.map((key) => sql`${key.id}`),
        sql`, `,
      )}]::text[]`;
      const keys = sql`ARRAY[${sql.join(
        current.keyring.keys.map((key) => sql`${key.id}`),
        sql`, `,
      )}]::text[]`;
      dispatchTerms.push(sql`(j.type=${type} AND j.config_revision=${current.revision} AND NOT EXISTS(
        SELECT 1 FROM intelligence_research_children c WHERE c.workspace_id=j.workspace_id AND c.job_id=j.id AND NOT(c.digest_key_id=ANY(${keys})))
        AND NOT EXISTS(SELECT 1 FROM intelligence_evidence_erasures e WHERE e.workspace_id=j.workspace_id AND (e.protocol<>${ERASURE_PROTOCOL} OR NOT(e.key_id=ANY(${erasureKeys}))))
        AND NOT EXISTS(SELECT 1 FROM intelligence_evidence e WHERE e.workspace_id=j.workspace_id AND e.redacted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM intelligence_evidence_erasures c WHERE c.workspace_id=e.workspace_id AND c.evidence_id=e.id)))`);
    } catch {
      /* An unavailable provider never blocks cancellation or another source family. */
    }
  }
  assert();
  if (!hasTime()) return { ...result, continuation: true };
  const configured = dispatchTerms.length
    ? sql`(${sql.join(dispatchTerms, sql` OR `)})`
    : sql`false`;
  const candidates = await database.transaction((tx) =>
    tx.execute(sql`
    SELECT j.workspace_id,j.id AS job_id,j.type,(o.cancel_requested_at IS NOT NULL) AS cancel_requested,
      ${authorizations} AS authorization_count,${finalities} AS finality_count
      ${familyFrom}
     WHERE ${acceptedFamily} AND ((${cancellation}) OR ((${dispatchable}) AND ${configured}))
     ORDER BY greatest(j.queued_at,
       coalesce((SELECT max(f.recorded_at) FROM intelligence_research_finalities f WHERE f.workspace_id=j.workspace_id AND f.job_id=j.id),j.queued_at),
       coalesce((SELECT max(a.authorized_at) FROM intelligence_research_authorizations a WHERE a.workspace_id=j.workspace_id AND a.job_id=j.id),j.queued_at)),j.queued_at,j.id
     LIMIT ${limit.data + 1}`),
  );
  assert();
  result.continuation = candidates.length > limit.data;
  if (!candidates.length) return result;
  const repository = new IntelligenceRepository(async () => {
    throw new Error("worker_requires_trusted_service_transaction");
  }, createIntelligenceErasurePort());
  const seen = new Set<string>();
  for (const raw of candidates.slice(0, limit.data)) {
    if (!hasTime()) {
      result.continuation = true;
      break;
    }
    assert();
    const row = candidate.parse(raw),
      scopeKey = `${row.workspace_id}:${row.job_id}`;
    if (seen.has(scopeKey)) continue;
    seen.add(scopeKey);
    const locator = { workspaceId: row.workspace_id, jobId: row.job_id };
    result.jobsConsidered++;
    async function invoke<Handle>(execution: Execution<Handle>) {
      let outcome = row.cancel_requested
        ? await execution.cancel(locator, capability)
        : await execution.execute(locator, capability);
      assert();
      const confirmed =
        outcome.changed !== false &&
        (outcome.state === "progress" ||
          outcome.state === "settled" ||
          (outcome.state === "unknown" && outcome.retry !== undefined));
      if (outcome.state === "unknown" && outcome.retry !== undefined) {
        const handle = outcome.retry;
        if (hasTime()) {
          try {
            outcome = await execution.retryPersistence(handle, capability);
          } catch {}
          assert();
        }
        if (outcome.state === "unknown" && hasTime()) {
          try {
            outcome = await execution.reconcile(handle, capability);
          } catch {}
          assert();
        }
      }
      return { outcome, confirmed };
    }
    try {
      const common = {
        db: database,
        ports: createDefaultPilotResearchPorts(),
        repository,
        digestSecret: process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY ?? "",
        dispatchBudget: { deadline: options.deadline, signal: options.signal },
      };
      const completed =
        row.type === "competitor_ads"
          ? await invoke(
              createPilotCompetitorExecutionService({
                ...common,
                readConfiguration() {
                  const current = readCompetitorConfiguration();
                  if (!current.keyring)
                    throw new IntelligenceError(
                      "unavailable",
                      "research_keyring_unavailable",
                    );
                  return {
                    config: current.config,
                    revision: current.revision,
                    keyring: current.keyring,
                    meta: current.meta,
                  };
                },
              }),
            )
          : await invoke(
              createPilotResearchExecutionService({
                ...common,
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
                  timeoutMs: Math.max(
                    1,
                    Math.min(15_000, options.deadline - Date.now()),
                  ),
                },
              }),
            );
      assert();
      if (!hasTime()) {
        result.continuation = true;
        break;
      }
      const persisted = await database.transaction((tx) =>
        tx.execute(sql`
        SELECT j.attempt,o.final_revision_id,${authorizations} AS authorization_count,${finalities} AS finality_count,
          (o.final_revision_id IS NULL AND ((${cancellation}) OR (${dispatchable}))) AS actionable
          ${familyFrom}
         WHERE j.workspace_id=${row.workspace_id}::uuid AND j.id=${row.job_id}::uuid AND j.accounting_protocol='pilot_research_v1'`),
      );
      assert();
      const parsed = z.array(persistedState).max(1).parse(persisted),
        after = parsed[0];
      if (after) {
        // Only the initial family claim is counted. An unknown without its own
        // private known-result handle cannot confirm which runner authorized it.
        if (
          !row.cancel_requested &&
          row.authorization_count === 0 &&
          after.authorization_count > 0 &&
          completed.confirmed &&
          completed.outcome.state !== "not-dispatched" &&
          completed.outcome.changed !== false
        )
          result.jobsClaimed++;
        if (
          completed.outcome.state === "settled" &&
          completed.outcome.changed !== false &&
          after.final_revision_id &&
          after.finality_count > row.finality_count
        )
          result.jobsFinished++;
        if (after.actionable) result.continuation = true;
      }
    } catch {
      assert();
      result.continuation = true;
    }
  }
  return result;
}
