import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { creativeSqlRows } from "../drizzle-sql-bridge";
import type { MediaQuotaTerminalReconciler } from "./postgres-media-recovery-repository";

export function createCreativeMediaQuotaTerminalReconciler(
  billing: ReturnType<typeof createBillingConsumerRuntime>,
): MediaQuotaTerminalReconciler {
  return async (transaction, facts) => {
    const tx = transaction as AppTx;
    const [row] = creativeSqlRows<{
      id: string;
      quota_ledger_family: "legacy" | "pilot" | "generated" | null;
    }>(
      await tx.execute(
        sql`SELECT id,quota_ledger_family FROM creative_media WHERE workspace_id=${facts.workspaceId} AND reservation_id IS NOT NULL AND id::text=split_part(${facts.uploadId},':',3)`,
      ),
    );
    if (!row?.quota_ledger_family)
      throw new Error("Media ledger family is unresolved.");
    if (row.quota_ledger_family === "pilot") {
      if (!facts.serviceCapability)
        throw new Error(
          "Pilot cleanup requires its recovery service capability.",
        );
      await getPilotStorageComposition().storageQuota.reconcileDeleted(
        tx,
        facts.serviceCapability,
        {
          workspaceId: facts.workspaceId,
          mediaId: row.id,
          effectId: facts.operationId,
          leaseToken: facts.leaseToken,
          fenceVersion: facts.fenceVersion,
        },
      );
    } else if (row.quota_ledger_family === "legacy") {
      await billing.mediaQuota.reconcileVerifiedUpload(tx, facts);
    } else {
      throw new Error(
        "Generated output settlement requires its job-bound terminal receipts.",
      );
    }
  };
}
