import { createPilotPublishingPostFactory } from "@/modules/billing/infrastructure/pilot-publishing-post-runtime";
import "server-only";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";
import { loadPostOperation } from "./pilot-publication-repository";

function resultRows(value: unknown): Record<string, unknown>[] {
  return (
    Array.isArray(value)
      ? value
      : ((value as { rows?: Record<string, unknown>[] } | null)?.rows ?? [])
  ) as Record<string, unknown>[];
}
/** Inspect only actual persisted V2 creator reads. This does not authorize
 * settlement: the closed SQL original-outcome proof remains mandatory. */
export async function inspectUnusedTikTokPostJob(
  tx: AppTx,
  workspaceId: string,
  job: {
    id: string;
    placementId: string | null;
    placementRevision: number | null;
    snapshotDigest: string | null;
    status: string;
    reason: string | null;
    leaseUntil: Date | null;
  },
  historical: boolean,
): Promise<boolean> {
  if (
    job.leaseUntil !== null ||
    (historical
      ? job.status !== "complete" || job.reason !== "rescheduled_before_content"
      : !["ready", "waiting", "attention"].includes(job.status))
  )
    return false;
  // The registered V1 shape remains usable before the unregistered V2 DDL.
  // Inspect the existing protocol column before selecting any V2-only fields.
  const [cohort] = resultRows(
    await tx.execute(
      sql`SELECT protocol FROM publishing_pilot_post_operations WHERE workspace_id=${workspaceId}::uuid AND job_id=${job.id}::uuid FOR UPDATE`,
    ),
  );
  if (cohort?.protocol === "pilot_publishing_post_v3") {
    const [proof] = resultRows(
      await tx.execute(sql`SELECT o.id,o.final_outcome_id,o.state,
      NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases p WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind<>'preflight') AS only_preflight
      FROM publishing_pilot_post_operations o WHERE o.workspace_id=${workspaceId}::uuid AND o.job_id=${job.id}::uuid
      AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' AND o.placement_id=${job.placementId}::uuid AND o.placement_revision=${job.placementRevision}
      AND o.snapshot_digest=${job.snapshotDigest} AND o.provider_operation_id IS NULL AND o.remote_id IS NULL AND o.sealed_session IS NULL AND o.next_offset=0 FOR UPDATE`),
    );
    if (proof?.only_preflight !== true) return false;
    if (!historical)
      return (
        proof.final_outcome_id === null &&
        ["ready", "unknown", "dispatched"].includes(String(proof.state))
      );
    if (proof.state !== "cancelled" || !proof.final_outcome_id) return false;
    const [terminal] = resultRows(
      await tx.execute(
        sql`SELECT publishing_post_assert_terminal(${workspaceId}::uuid,${proof.id}::uuid,${proof.final_outcome_id}::uuid) AS decision`,
      ),
    );
    return terminal?.decision === "release";
  }
  if (cohort?.protocol !== "pilot_publishing_post_v2") return false;
  const [proof] = resultRows(
    await tx.execute(sql`SELECT o.id,o.final_outcome_id,o.state,
    NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases p WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind<>'creator_check') AS only_creator
    FROM publishing_pilot_post_operations o
    WHERE o.workspace_id=${workspaceId}::uuid AND o.job_id=${job.id}::uuid
    AND o.protocol='pilot_publishing_post_v2' AND o.provider='tiktok'
    AND o.placement_id=${job.placementId}::uuid AND o.placement_revision=${job.placementRevision}
    AND o.snapshot_digest=${job.snapshotDigest} AND o.provider_operation_id IS NULL AND o.remote_id IS NULL AND o.sealed_session IS NULL FOR UPDATE`),
  );
  if (proof?.only_creator !== true) return false;
  if (!historical)
    return (
      proof.final_outcome_id === null &&
      ["ready", "unknown", "dispatched"].includes(String(proof.state))
    );
  if (proof.state !== "cancelled" || !proof.final_outcome_id) return false;
  const [terminal] = resultRows(
    await tx.execute(
      sql`SELECT publishing_post_assert_terminal(${workspaceId}::uuid,${proof.id}::uuid,${proof.final_outcome_id}::uuid) AS decision`,
    ),
  );
  return terminal?.decision === "release";
}
/** Called only after the exact current job CAS wins. V2 may have completed
 * creator reads, but never an initialized (including unknown) content request. */
export async function releaseUnusedPilotPost(
  tx: AppTx,
  current: WorkspaceContext,
  placementId: string,
  revision: number,
) {
  const executed: unknown = await tx.execute(
    sql`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${current.workspaceId}::uuid AND placement_id=${placementId}::uuid AND placement_revision=${revision}`,
  );
  const [locator] = (
    Array.isArray(executed)
      ? executed
      : ((executed as { rows?: Record<string, unknown>[] } | null)?.rows ?? [])
  ) as Record<string, unknown>[];
  if (!locator) return;
  const operation = await loadPostOperation(
    tx,
    current.workspaceId,
    String(locator.id),
  );
  if (!operation) throw new Error("publication_operation_missing");
  if (
    (!["pilot_publishing_post_v2", "pilot_publishing_post_v3"].includes(
      operation.protocol,
    ) &&
      (operation.state !== "ready" || operation.current_phase_id !== null)) ||
    operation.final_outcome_id !== null
  )
    throw new Error("publication_claim_already_started");
  const result = await writePostOutcomeInTransaction(
    tx,
    serviceCapabilityForCli("publishing.jobs.run"),
    operation,
    null,
    ["pilot_publishing_post_v2", "pilot_publishing_post_v3"].includes(
      operation.protocol,
    )
      ? { kind: "cancelled", reason: "cancelled_before_content" }
      : { kind: "cancelled", reason: "cancelled_before_claim" },
    current.actor.userId,
  );
  if (result.applied && result.terminal && result.outcomeId)
    await createPilotPublishingPostFactory().settleOriginalInTransaction(
      tx,
      serviceCapabilityForCli("publishing.jobs.run"),
      { operationId: operation.id, outcomeId: result.outcomeId },
    );
}
