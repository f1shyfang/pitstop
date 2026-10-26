import "server-only";
import { requireActor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";

/** Every read and write uses the shared workspace-first membership transaction.
 * No cached actor/workspace authority and no standalone database connection. */
export async function withOutboundWorkspace<T>(
  workspaceId: string,
  run: (tx: AppTx, context: WorkspaceContext) => Promise<T>,
): Promise<T> {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", run);
}

/** Intentionally no system reconciliation implementation here. Existing
 * creative.jobs.run must never be used as a membership-independent bypass. */
export const outboundGenerationAvailability = Object.freeze({
  enabled: false,
  missing: [
    "canonical_migration_metadata",
    "native_database_verification",
    "outbound_billing_binding",
    "restricted_financial_reconciliation",
    "configured_semantic_provider",
    "runner_and_release_evidence",
  ] as readonly string[],
});
