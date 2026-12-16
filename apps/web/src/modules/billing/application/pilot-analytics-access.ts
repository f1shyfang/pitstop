import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { readPilotAnalyticsAccessInTransaction } from "../infrastructure/pilot-repository";

export type PilotAnalyticsPrincipal =
  | Readonly<{ kind: "user"; context: WorkspaceContext }>
  | Readonly<{ kind: "service"; context: ServiceWorkspaceContext }>;

export type PilotAnalyticsAccess =
  | Readonly<{ kind: "not-enrolled" }>
  | Readonly<{
      kind: "pilot";
      decision: "allowed" | "denied";
      reason: "pilot_active" | "pilot_revoked";
      policyVersion: string;
      effectiveAt: null;
    }>;

/** Reads fixed MVP Analytics access on the caller's authorized AppTx; never enrolls or meters. */
export function resolvePilotAnalyticsAccessInTransaction(
  tx: AppTx,
  principal: PilotAnalyticsPrincipal,
): Promise<PilotAnalyticsAccess> {
  return readPilotAnalyticsAccessInTransaction(tx, principal);
}
