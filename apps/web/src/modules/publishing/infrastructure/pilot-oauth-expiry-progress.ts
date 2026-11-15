import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { PilotOAuthExpiryLocator } from "../application/pilot-oauth-expiry-worker";
import { PublishingError } from "../domain/errors";

const worker = "pilot_publishing_connection_v1";
export type PilotOAuthExpiryProgressLease = {
  token: string;
  version: string;
  cutoff: string;
  candidates: readonly PilotOAuthExpiryLocator[];
};
async function page(
  tx: AppTx,
  limit: number,
  cutoff: string,
  after: { expiresAt: string; id: string } | null,
) {
  const rows = await tx.execute(
    sql`SELECT workspace_id,id,revision::text,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_cursor FROM publishing_connections_oauth WHERE pilot_protocol=${worker} AND status IN ('pending','selecting') AND expires_at<=${cutoff}::timestamptz AND (${after?.expiresAt ?? null}::timestamptz IS NULL OR (expires_at,id)>(${after?.expiresAt ?? null}::timestamptz,${after?.id ?? null}::uuid)) ORDER BY expires_at,id LIMIT ${limit}`,
  );
  return rows.map((row) => ({
    workspaceId: String(row.workspace_id),
    flowId: String(row.id),
    revision: String(row.revision),
    expiresAt: String(row.expires_cursor),
  }));
}
/** Progress never authorizes a flow outcome. It only selects a bounded original
 * locator; the existing terminal producer/factory remains mandatory. */
export async function claimPilotOAuthExpiryProgress(
  tx: AppTx,
  capability: ServiceCapability,
  limit: number,
  leaseMs: number,
): Promise<PilotOAuthExpiryProgressLease | null> {
  assertServiceCapability(capability, "publishing.jobs.run");
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isInteger(leaseMs) ||
    leaseMs < 1 ||
    leaseMs > 31_000
  )
    throw new Error("invalid_expiry_progress_bounds");
  await tx.execute(
    sql`INSERT INTO publishing_oauth_expiry_progress(worker_key) VALUES(${worker}) ON CONFLICT(worker_key) DO NOTHING`,
  );
  const [current] = await tx.execute(
    sql`SELECT version::text,lease_expires_at>clock_timestamp() AS busy,to_char(cycle_cutoff_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff,to_char(after_expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS after_expires_at,after_flow_id FROM publishing_oauth_expiry_progress WHERE worker_key=${worker} FOR UPDATE`,
  );
  if (!current || current.busy === true) return null;
  let cutoff = String(current.cutoff),
    after =
      current.after_flow_id === null
        ? null
        : {
            expiresAt: String(current.after_expires_at),
            id: String(current.after_flow_id),
          };
  let candidates = await page(tx, limit, cutoff, after);
  if (candidates.length === 0) {
    const [clock] = await tx.execute(
      sql`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff`,
    );
    const freshCutoff = String(clock.cutoff),
      fresh = await page(tx, limit, freshCutoff, null);
    // Exhausted/empty runs leave the durable position and version stable.
    if (fresh.length === 0) return null;
    cutoff = freshCutoff;
    after = null;
    candidates = fresh;
  }
  const token = randomUUID();
  const [leased] = await tx.execute(
    sql`UPDATE publishing_oauth_expiry_progress SET version=version+1,cycle_cutoff_at=${cutoff}::timestamptz,after_expires_at=${after?.expiresAt ?? null}::timestamptz,after_flow_id=${after?.id ?? null}::uuid,lease_token=${token}::uuid,lease_expires_at=clock_timestamp()+${leaseMs}*interval '1 millisecond',updated_at=clock_timestamp() WHERE worker_key=${worker} AND version=${current.version}::bigint RETURNING version::text`,
  );
  if (!leased)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Expiry scan progress changed before its lease was acquired.",
    );
  return { token, version: String(leased.version), cutoff, candidates };
}
export async function checkpointPilotOAuthExpiryProgress(
  tx: AppTx,
  capability: ServiceCapability,
  lease: PilotOAuthExpiryProgressLease,
  locator: PilotOAuthExpiryLocator,
): Promise<string> {
  assertServiceCapability(capability, "publishing.jobs.run");
  const [advanced] = await tx.execute(
    sql`UPDATE publishing_oauth_expiry_progress p SET version=p.version+1,after_expires_at=${locator.expiresAt}::timestamptz,after_flow_id=${locator.flowId}::uuid,updated_at=clock_timestamp() WHERE p.worker_key=${worker} AND p.lease_token=${lease.token}::uuid AND p.version=${lease.version}::bigint AND p.lease_expires_at>clock_timestamp() AND p.cycle_cutoff_at=${lease.cutoff}::timestamptz AND (p.after_flow_id IS NULL OR (p.after_expires_at,p.after_flow_id)<(${locator.expiresAt}::timestamptz,${locator.flowId}::uuid)) AND EXISTS(SELECT 1 FROM publishing_connections_oauth f WHERE f.id=${locator.flowId}::uuid AND f.workspace_id=${locator.workspaceId}::uuid AND f.pilot_protocol=${worker} AND f.expires_at=${locator.expiresAt}::timestamptz AND f.expires_at<=p.cycle_cutoff_at) RETURNING p.version::text`,
  );
  if (!advanced)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Expiry scan progress lost its live lease or exact position.",
    );
  return String(advanced.version);
}
export async function releasePilotOAuthExpiryProgress(
  tx: AppTx,
  capability: ServiceCapability,
  lease: PilotOAuthExpiryProgressLease,
): Promise<void> {
  assertServiceCapability(capability, "publishing.jobs.run");
  await tx.execute(
    sql`UPDATE publishing_oauth_expiry_progress SET version=version+1,lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE worker_key=${worker} AND lease_token=${lease.token}::uuid AND version=${lease.version}::bigint AND lease_expires_at>clock_timestamp()`,
  );
}
