import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotCompetitorRecoveryPage,
  PilotCompetitorRecoveryPermit,
  PilotCompetitorRecoverySource,
} from "@/modules/billing/application/pilot-ports";
import { assertPilotCompetitorRecoveryPermit } from "@/modules/billing/infrastructure/pilot-repository";

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows?: unknown }).rows)
  )
    return (result as { rows: T[] }).rows;
  throw new Error("intelligence_competitor_recovery_source_result_invalid");
}

/** Creates the server-pinned current-source reader; it cannot issue or accept recovery. */
export function createPilotCompetitorRecoverySource(
  sourceHash: string,
): PilotCompetitorRecoverySource {
  if (!/^[0-9a-f]{64}$/u.test(sourceHash))
    throw new Error("intelligence_competitor_recovery_source_hash_invalid");
  return Object.freeze({
    id: "intelligence.competitors.current.v1",
    sourceHash,
    async readPageInTransaction(
      tx: AppTx,
      permit: PilotCompetitorRecoveryPermit,
      afterSourceId: string | null,
      limit: 200,
    ): Promise<PilotCompetitorRecoveryPage> {
      assertPilotCompetitorRecoveryPermit(tx, permit, {
        collectorId: "intelligence.competitors.current.v1",
        collectorSourceHash: sourceHash,
      });
      if (limit !== 200)
        throw new Error(
          "intelligence_competitor_recovery_source_scope_invalid",
        );
      const found = rows<{
        id: string;
        version: number;
        archived_at: Date | string | null;
        source_fingerprint: string;
      }>(
        await tx.execute(sql`
          SELECT c.id,c.version,c.archived_at,
            billing_pilot_competitor_recovery_source_fingerprint(c) AS source_fingerprint
          FROM intelligence_competitors c
          WHERE c.workspace_id=${permit.workspaceId}::uuid
            AND (${afterSourceId}::uuid IS NULL OR c.id>${afterSourceId}::uuid)
          ORDER BY c.id
          LIMIT 201
        `),
      );
      return {
        sourceExhausted: found.length <= 200,
        entries: found.slice(0, 200).map((row) => {
          if (
            !Number.isSafeInteger(row.version) ||
            row.version < 1 ||
            !/^[0-9a-f]{64}$/u.test(row.source_fingerprint)
          )
            throw new Error("intelligence_competitor_recovery_source_invalid");
          return {
            sourceId: row.id,
            sourceVersion: String(row.version),
            sourceFingerprint: row.source_fingerprint,
            classification: row.archived_at === null ? "used" : "released",
            quantity: "1",
          } as const;
        }),
      };
    },
  });
}
