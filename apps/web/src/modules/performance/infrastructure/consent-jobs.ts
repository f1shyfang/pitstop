import "server-only";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  consentJobQueryBudget,
  remainingConsentJobBudget,
} from "./consent-job-budget";
import { withPerformanceTx } from "./database";
import { processConsentPrivacyBatch } from "./repository";

export type ConsentJobKind = "erase_linkage" | "recompute_attribution";
export type ConsentJobLocator = Readonly<{
  workspaceId: string;
  generation: string;
  jobKind: ConsentJobKind;
}>;
export type ConsentJobLease = ConsentJobLocator & Readonly<{ fence: string }>;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function assertConsentJobLocator(input: ConsentJobLocator) {
  if (
    !uuid.test(input.workspaceId) ||
    !/^(0|[1-9][0-9]*)$/.test(input.generation) ||
    !["erase_linkage", "recompute_attribution"].includes(input.jobKind)
  )
    throw new Error("performance_consent_job_locator_invalid");
}
export async function listRunnableConsentJobs(
  capability: ServiceCapability,
  limit: number,
  deadline = Date.now() + 50_000,
): Promise<ConsentJobLocator[]> {
  assertServiceCapability(capability, "performance.jobs.run");
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  return withPerformanceTx(undefined, async (unbounded) => {
    const query = consentJobQueryBudget(unbounded, deadline);
    const rows =
      await query`SELECT j.workspace_id,j.generation::text,j.job_kind FROM performance_consent_jobs j
      JOIN identity_workspaces w ON w.id=j.workspace_id
      WHERE (j.status='queued' AND j.next_attempt_at <= clock_timestamp())
        OR (j.status='running' AND j.updated_at <= clock_timestamp()-interval '60 seconds')
      ORDER BY j.next_attempt_at,j.workspace_id,j.generation,CASE j.job_kind WHEN 'erase_linkage' THEN 0 ELSE 1 END LIMIT ${limit}`;
    return rows.map((row) => ({
      workspaceId: String(row.workspace_id),
      generation: String(row.generation),
      jobKind: row.job_kind as ConsentJobKind,
    }));
  });
}
async function claim(
  tx: AppTx,
  capability: ServiceCapability,
  locator: ConsentJobLocator,
  deadline: number,
): Promise<ConsentJobLease | null> {
  assertServiceCapability(capability, "performance.jobs.run");
  assertConsentJobLocator(locator);
  return withPerformanceTx(tx, async (unbounded) => {
    const query = consentJobQueryBudget(unbounded, deadline);
    const [workspace] =
      await query`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`;
    if (!workspace) return null;
    await query`SELECT generation FROM performance_attribution_consent WHERE workspace_id=${locator.workspaceId}::uuid FOR UPDATE`;
    const [locked] = await query`SELECT generation FROM performance_consent_jobs
      WHERE workspace_id=${locator.workspaceId}::uuid AND generation=${locator.generation}::bigint AND job_kind=${locator.jobKind} FOR UPDATE SKIP LOCKED`;
    if (!locked) return null;
    const [row] =
      await query`UPDATE performance_consent_jobs SET status='running',attempts=attempts+1,fence=fence+1,updated_at=clock_timestamp()
      WHERE workspace_id=${locator.workspaceId}::uuid AND generation=${locator.generation}::bigint AND job_kind=${locator.jobKind}
        AND ((status='queued' AND next_attempt_at <= clock_timestamp()) OR (status='running' AND updated_at <= clock_timestamp()-interval '60 seconds'))
      RETURNING fence::text`;
    return row ? Object.freeze({ ...locator, fence: String(row.fence) }) : null;
  });
}
async function retry(
  tx: AppTx,
  capability: ServiceCapability,
  lease: ConsentJobLease,
  deadline: number,
) {
  assertServiceCapability(capability, "performance.jobs.run");
  assertConsentJobLocator(lease);
  return withPerformanceTx(tx, async (unbounded) => {
    const query = consentJobQueryBudget(unbounded, deadline);
    const [workspace] =
      await query`SELECT id FROM identity_workspaces WHERE id=${lease.workspaceId}::uuid FOR UPDATE`;
    if (!workspace) return;
    await query`SELECT generation FROM performance_attribution_consent WHERE workspace_id=${lease.workspaceId}::uuid FOR UPDATE`;
    await query`UPDATE performance_consent_jobs SET status='queued',next_attempt_at=clock_timestamp()+(LEAST(300,5*power(2,LEAST(attempts,8))) * interval '1 second'),updated_at=clock_timestamp()
      WHERE workspace_id=${lease.workspaceId}::uuid AND generation=${lease.generation}::bigint AND job_kind=${lease.jobKind}
        AND status='running' AND fence=${lease.fence}::bigint AND updated_at > clock_timestamp()-interval '60 seconds'`;
  });
}
export async function runPersistedConsentJob(
  capability: ServiceCapability,
  input: ConsentJobLocator,
  deadline = Date.now() + 50_000,
) {
  assertServiceCapability(capability, "performance.jobs.run");
  assertConsentJobLocator(input);
  remainingConsentJobBudget(deadline);
  const locator = Object.freeze({ ...input });
  const lease = await getDb().transaction((tx) =>
    claim(tx, capability, locator, deadline),
  );
  if (!lease) return { state: "not_claimable" as const };
  try {
    remainingConsentJobBudget(deadline);
    return await getDb().transaction((tx) =>
      processConsentPrivacyBatch(tx, capability, lease, deadline),
    );
  } catch (error) {
    try {
      await getDb().transaction((tx) => retry(tx, capability, lease, deadline));
    } catch {}
    throw error;
  }
}
