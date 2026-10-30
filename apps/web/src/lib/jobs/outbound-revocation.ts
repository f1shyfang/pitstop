import "server-only";
import { sql } from "drizzle-orm";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import { workspaceId } from "@/modules/identity/domain/ids";
import { assertServiceCapability, type ServiceCapability } from "./service";

registerAuditActions("creative", {
  outbound_job_fenced: {
    targetType: "outbound_job",
    metadata: {
      kind: {
        kind: "enum",
        values: ["generation", "context_review", "validation"],
      },
    },
  },
});
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
/** Only revoked execution metadata can change here. Content and financial commands stay outside this authority. */
export async function fenceRevokedOutboundJob(
  tx: AppTx,
  capability: ServiceCapability,
  id: string,
): Promise<boolean> {
  assertServiceCapability(capability, "creative.jobs.run");
  const [observed] = rows<{ workspace_id: string }>(
    await tx.execute(
      sql`select workspace_id from outbound_jobs where id=${id}`,
    ),
  );
  if (!observed) return false;
  await tx.execute(
    sql`select id from identity_workspaces where id=${observed.workspace_id} for update`,
  );
  const [job] = rows<{
    id: string;
    workspace_id: string;
    actor_id: string;
    kind: "generation" | "context_review" | "validation";
    state: string;
    disposition: string | null;
  }>(
    await tx.execute(
      sql`select id,workspace_id,actor_id,kind,state,disposition from outbound_jobs where id=${id} and workspace_id=${observed.workspace_id} for update`,
    ),
  );
  if (!job || !["queued", "running", "settling"].includes(job.state))
    return false;
  if (job.state === "settling" && job.disposition === "discard_access_revoked")
    return false;
  const [member] = rows<{ id: string }>(
    await tx.execute(
      sql`select id from identity_memberships where workspace_id=${job.workspace_id} and user_id=${job.actor_id}`,
    ),
  );
  if (member) return false;
  await tx.execute(
    sql`update outbound_jobs set fence=fence+1,lease_token=null,lease_until=null,disposition='discard_access_revoked',state=${job.kind === "generation" ? "settling" : "cancelled"} where id=${job.id}`,
  );
  await appendAudit(tx, {
    workspaceId: workspaceId(job.workspace_id),
    actorUserId: null,
    actorKind: "system",
    action: "creative.outbound_job_fenced",
    targetType: "outbound_job",
    targetId: job.id,
    metadata: { kind: job.kind },
  });
  return true;
}
