import "server-only";
import { sql } from "drizzle-orm";
import type {
  PilotOpeningCollector,
  PilotOpeningSourceObservation,
} from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";

/** B1 owns the real live permit, cursor, whole-scan budget and native backing
 * reconstruction. This source provides only finite actual local Ads identities;
 * no provider inventory, supplied totals or ordinary status report is authority. */
export function createAdvertisingPilotCapacityCollector(
  actualSourceHash: string,
): PilotOpeningCollector {
  if (!/^[a-f0-9]{64}$/u.test(actualSourceHash))
    throw new Error("advertising_pilot_source_hash_invalid");
  const collector: PilotOpeningCollector = {
    id: "advertising.campaigns.v1",
    meter: "advertising.campaigns",
    sourceHash: actualSourceHash,
    async readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: "advertising.campaigns.v1",
        meter: "advertising.campaigns",
        collectorSourceHash: actualSourceHash,
      });
      if (stage !== "advertising_campaign" || limit !== 200)
        throw new Error("advertising_pilot_source_scope_invalid");
      const found = rowsFromExecution<{
        id: string;
        revision: string;
        archived: boolean;
        archive_safe: boolean;
        fingerprint: string;
      }>(
        await tx.execute(sql`
          SELECT c.id,c.revision::text,(c.archived_at IS NOT NULL) AS archived,
            (c.archived_at IS NOT NULL AND advertising_capacity_archive_basis(c.workspace_id,c.id) IS NOT NULL) AS archive_safe,
            advertising_capacity_source_fingerprint(c) AS fingerprint
          FROM advertising_campaigns c
          WHERE c.workspace_id=${permit.workspaceId}::uuid
            AND (${afterSourceId}::uuid IS NULL OR c.id>${afterSourceId}::uuid)
          ORDER BY c.id LIMIT 201
        `),
      );
      const entries: PilotOpeningSourceObservation[] = found
        .slice(0, 200)
        .map((row) => ({
          sourceKind: "advertising_campaign",
          sourceId: row.id,
          sourceFingerprint: row.fingerprint,
          sourceVersion: row.revision,
          resource: { kind: "advertising_campaign", id: row.id },
          classification: row.archived
            ? row.archive_safe
              ? "released"
              : "unresolved"
            : "used",
          quantity: row.archived && !row.archive_safe ? null : "1",
          knownUsedLowerBound: row.archived ? "0" : "1",
          knownHeldLowerBound: "0",
          domainReceiptId: null,
        }));
      return {
        sourceStage: "advertising_campaign",
        sourceExhausted: found.length <= 200,
        entries,
      };
    },
    collectInTransaction(tx, permit) {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return Object.freeze(collector);
}
