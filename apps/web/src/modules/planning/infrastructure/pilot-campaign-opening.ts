import "server-only";
import { sql } from "drizzle-orm";
import type { PilotOpeningCollector } from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { rowsFromExecution } from "./planning-sql-connection";

export function createPlanningPilotCampaignOpeningCollector(
  sourceHash: string,
): PilotOpeningCollector {
  if (!/^[a-f0-9]{64}$/u.test(sourceHash))
    throw new Error("Invalid Planning opening source hash");

  const collector: PilotOpeningCollector = {
    id: "planning.campaigns.v1",
    meter: "planning.campaigns",
    sourceHash,
    async readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: collector.id,
        meter: collector.meter,
        collectorSourceHash: sourceHash,
      });
      if (stage !== "planning_campaign" || limit !== 200)
        throw new Error("Invalid Planning opening source page");

      const rows = rowsFromExecution<{
        id: string;
        version: string;
        archived: boolean;
        has_archive_time: boolean;
        fingerprint: string;
      }>(
        await tx.execute(sql`
          SELECT id, version::text, state = 'archived' AS archived,
            archived_at IS NOT NULL AS has_archive_time,
            encode(digest(jsonb_build_array(
              'planning-campaign-opening-v1',workspace_id,id,version,state,
              extract(epoch FROM archived_at),created_by
            )::text,'sha256'),'hex') AS fingerprint
          FROM planning_campaigns
          WHERE workspace_id=${permit.workspaceId}::uuid
            AND (${afterSourceId}::uuid IS NULL OR id>${afterSourceId}::uuid)
          ORDER BY id
          LIMIT ${limit + 1}
        `),
      );

      return {
        sourceStage: stage,
        sourceExhausted: rows.length <= limit,
        entries: rows.slice(0, limit).map((row) => {
          const consistent = row.archived === row.has_archive_time;
          return {
            sourceKind: stage,
            sourceId: row.id,
            sourceFingerprint: row.fingerprint,
            sourceVersion: row.version,
            resource: { kind: "planning_campaign", id: row.id },
            classification: !consistent
              ? "unresolved"
              : row.archived
                ? "released"
                : "used",
            quantity: consistent ? "1" : null,
            knownUsedLowerBound: row.archived ? "0" : "1",
            knownHeldLowerBound: "0",
            domainReceiptId: null,
          };
        }),
      };
    },
    collectInTransaction(tx, permit) {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return Object.freeze(collector);
}
