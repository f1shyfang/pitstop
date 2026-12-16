import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { PilotConnectionTerminalScope } from "@/modules/billing/application/pilot-publishing-connection-contract";
import {
  assertPilotOAuthExpiryBudget,
  type PilotOAuthExpiryBudget,
} from "../application/pilot-oauth-expiry-worker";
import { writeKnownPilotOAuthNegativeResultInTransaction } from "./pilot-oauth-negative-result";
import { type PilotFlow, PilotOAuthRepository } from "./pilot-oauth-repository";

/** Internal original-terminal producer only. The caller's locator is reloaded
 * under the genuine factory scope; no JSON finality/owner declaration is proof. */
export async function closeKnownExpiredPilotOAuthInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  scope: PilotConnectionTerminalScope,
  original: PilotFlow,
  budget: PilotOAuthExpiryBudget,
): Promise<"closed" | "unchanged" | "blocked"> {
  assertServiceCapability(capability, "publishing.jobs.run");
  const repo = new PilotOAuthRepository(tx, original.workspaceId),
    current = await repo.flow(original.id);
  if (
    !current ||
    current.revision !== original.revision ||
    current.terminalResultId ||
    !["pending", "selecting"].includes(current.status)
  )
    return "unchanged";
  const [expiry] = await tx.execute(
    sql`SELECT expires_at<=clock_timestamp() AS expired FROM publishing_connections_oauth WHERE workspace_id=${current.workspaceId}::uuid AND id=${current.id}::uuid AND revision=${current.revision}::bigint`,
  );
  if (expiry?.expired !== true) return "unchanged";
  if (
    current.status === "pending" &&
    (current.exchangeRevision !== null ||
      current.exchangeFence !== null ||
      current.exchangeExpiresAt !== null ||
      current.discoveryHash !== null ||
      current.candidates.length !== 0)
  )
    return "blocked";
  if (
    current.status === "selecting" &&
    (!current.exchangeFence ||
      !current.exchangeRevision ||
      !current.discoveryHash)
  )
    return "blocked";
  const account = await repo.account(current.connectionId);
  // The independent applied-disconnect/revoked-vault SQL proof alone admits
  // disabled refresh cleanup. This producer grants no exception itself.
  if (current.mode === "refresh" && !account) return "blocked";
  assertPilotOAuthExpiryBudget(budget);
  const result = await writeKnownPilotOAuthNegativeResultInTransaction(
    tx,
    null,
    current,
    current.status === "pending" ? "pending_expired" : "selection_expired",
    current.discoveryHash,
    { beforeMutation: () => assertPilotOAuthExpiryBudget(budget) },
  );
  const proof = await scope.verifyCleanupInTransaction(tx, capability, {
    workspaceId: current.workspaceId,
    connectionId: current.connectionId,
    resultId: result.resultId,
    expectedAllocationGeneration: current.generation,
  });
  await scope.applyCleanupInTransaction(tx, capability, proof);
  assertPilotOAuthExpiryBudget(budget);
  return "closed";
}
