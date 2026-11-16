import { createPilotPublishingPostFactory } from "@/modules/billing/infrastructure/pilot-publishing-post-runtime";
import "server-only";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";
import { loadPostOperation } from "./pilot-publication-repository";
/** Called only after the existing exact never-claimed job CAS wins. */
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
    operation.state !== "ready" ||
    operation.current_phase_id !== null ||
    operation.final_outcome_id !== null
  )
    throw new Error("publication_claim_already_started");
  const result = await writePostOutcomeInTransaction(
    tx,
    serviceCapabilityForCli("publishing.jobs.run"),
    operation,
    null,
    { kind: "cancelled", reason: "cancelled_before_claim" },
    current.actor.userId,
  );
  if (result.applied && result.terminal && result.outcomeId)
    await createPilotPublishingPostFactory().settleOriginalInTransaction(
      tx,
      serviceCapabilityForCli("publishing.jobs.run"),
      { operationId: operation.id, outcomeId: result.outcomeId },
    );
}
