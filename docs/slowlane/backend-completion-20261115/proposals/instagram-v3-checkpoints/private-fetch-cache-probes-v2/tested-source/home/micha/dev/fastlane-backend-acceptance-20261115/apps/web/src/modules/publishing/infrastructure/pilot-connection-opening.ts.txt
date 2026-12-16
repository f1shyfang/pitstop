import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningSourceKind,
  PilotOpeningSourceObservation,
} from "@/modules/billing/application/pilot-ports";
import type {
  PilotConnectionInventoryObservation,
  PilotConnectionOpeningPermit,
  PilotPublishingConnectionOpeningSource,
} from "@/modules/billing/application/pilot-publishing-connection-contract";
import { assertConnectionOpeningPermit } from "@/modules/billing/infrastructure/pilot-publishing-connection-opening";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";

type Stage = "publishing_account" | "publishing_oauth_flow";
async function read(
  tx: AppTx,
  workspaceId: string,
  stage: Stage,
  afterId: string | null,
) {
  const table =
    stage === "publishing_account"
      ? sql`publishing_accounts`
      : sql`publishing_connections_oauth`;
  const rows = await tx.execute(
    sql`SELECT to_jsonb(s) AS source,encode(digest(convert_to(to_jsonb(s)::text,'UTF8'),'sha256'),'hex') AS fingerprint FROM ${table} s WHERE workspace_id=${workspaceId}::uuid AND (${afterId}::uuid IS NULL OR id>${afterId}::uuid) ORDER BY id LIMIT 201`,
  );
  const entries: PilotConnectionInventoryObservation[] = [];
  for (const row of rows.slice(0, 200)) {
    const source = row.source as Record<string, unknown>,
      id = String(source.id);
    const connectionId =
      stage === "publishing_account" ? id : String(source.reservation_key);
    const base = {
      sourceId: id,
      sourceRevision: String(source.revision ?? "1"),
      sourceFingerprint: String(row.fingerprint),
      canonicalConnectionId: connectionId,
    };
    if (stage === "publishing_account") {
      if (
        source.status === "connected" ||
        source.status === "reconnect_required"
      )
        entries.push({
          ...base,
          source: stage,
          classification: "used",
          quantity: "1",
        });
      else {
        const [result] = await tx.execute(
          sql`SELECT to_regclass(current_schema()||'.publishing_pilot_connection_results') AS relation`,
        );
        const closed = result?.relation
          ? await tx.execute(
              sql`SELECT r.id FROM publishing_pilot_connection_results r LEFT JOIN publishing_credential_vault v ON v.id=r.previous_credential_id AND v.workspace_id=r.workspace_id WHERE r.workspace_id=${workspaceId}::uuid AND r.connection_id=${id}::uuid AND r.kind='disconnect' AND r.account_revision=${base.sourceRevision}::bigint AND (r.previous_credential_id IS NULL OR v.revoked_at IS NOT NULL) AND r.result_hash=publishing_pilot_result_hash(r)`,
            )
          : [];
        entries.push(
          closed[0]
            ? {
                ...base,
                source: stage,
                classification: "released",
                closureResultId: String(closed[0].id),
                quantity: "0",
              }
            : {
                ...base,
                source: stage,
                classification: "unresolved",
                knownUsedLowerBound: "0",
                knownHeldLowerBound: "0",
                reason: "reconciliation_required",
              },
        );
      }
    } else if (
      ["pending", "exchanging", "exchange_unknown", "selecting"].includes(
        String(source.status),
      )
    ) {
      if (source.pilot_mode === "refresh") {
        const [account] = await tx.execute(
          sql`SELECT id FROM publishing_accounts WHERE workspace_id=${workspaceId}::uuid AND id=${connectionId}::uuid AND status IN ('connected','reconnect_required')`,
        );
        entries.push(
          account
            ? {
                ...base,
                source: stage,
                classification: "represented",
                representedByAccountId: connectionId,
                quantity: "0",
              }
            : {
                ...base,
                source: stage,
                classification: "unresolved",
                knownUsedLowerBound: "0",
                knownHeldLowerBound: "1",
                reason: "reconciliation_required",
              },
        );
      } else
        entries.push({
          ...base,
          source: stage,
          classification: "held",
          quantity: "1",
        });
    } else if (source.status === "complete") {
      const [account] = await tx.execute(
        sql`SELECT id FROM publishing_accounts WHERE workspace_id=${workspaceId}::uuid AND id=${connectionId}::uuid`,
      );
      entries.push(
        account
          ? {
              ...base,
              source: stage,
              classification: "represented",
              representedByAccountId: connectionId,
              quantity: "0",
            }
          : {
              ...base,
              source: stage,
              classification: "unresolved",
              knownUsedLowerBound: "0",
              knownHeldLowerBound: "0",
              reason: "reconciliation_required",
            },
      );
    } else {
      const [result] = await tx.execute(
        sql`SELECT to_regclass(current_schema()||'.publishing_pilot_connection_results') AS relation`,
      );
      const closed =
        result?.relation && source.pilot_terminal_result_id
          ? await tx.execute(
              sql`SELECT id FROM publishing_pilot_connection_results WHERE workspace_id=${workspaceId}::uuid AND id=${source.pilot_terminal_result_id}::uuid AND flow_id=${id}::uuid AND kind IN ('fail','refresh_failed') AND flow_revision=${base.sourceRevision}::bigint AND result_hash=publishing_pilot_result_hash(publishing_pilot_connection_results)`,
            )
          : [];
      entries.push(
        closed[0]
          ? {
              ...base,
              source: stage,
              classification: "released",
              closureResultId: String(closed[0].id),
              quantity: "0",
            }
          : {
              ...base,
              source: stage,
              classification: "unresolved",
              knownUsedLowerBound: "0",
              knownHeldLowerBound: "1",
              reason: "reconciliation_required",
            },
      );
    }
  }
  return { entries, exhausted: rows.length <= 200 };
}
export function createPilotPublishingConnectionOpeningSource(
  sourceSha256: string,
): PilotPublishingConnectionOpeningSource {
  if (!/^[0-9a-f]{64}$/.test(sourceSha256))
    throw new Error("publishing_opening_source_hash_invalid");
  return Object.freeze({
    id: "publishing.connections.current.v1",
    sourceSha256,
    async readPageInTransaction(
      tx: AppTx,
      permit: PilotConnectionOpeningPermit,
      stage: Stage,
      after: string | null,
      limit: 200,
    ) {
      assertConnectionOpeningPermit(tx, permit, sourceSha256);
      if (
        limit !== 200 ||
        !["publishing_account", "publishing_oauth_flow"].includes(stage)
      )
        throw new Error("publishing_opening_source_scope_invalid");
      return read(tx, permit.workspaceId, stage, after);
    },
  });
}
export function createPilotPublishingConnectionOpeningCollector(
  sourceHash: string,
): PilotOpeningCollector {
  if (!/^[0-9a-f]{64}$/.test(sourceHash))
    throw new Error("publishing_opening_source_hash_invalid");
  const collector: PilotOpeningCollector = {
    id: "publishing.connections.v1",
    meter: "publishing.connections",
    sourceHash,
    async readPageInTransaction(
      tx,
      permit,
      stage: PilotOpeningSourceKind,
      after,
      limit,
    ) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: collector.id,
        meter: collector.meter,
        collectorSourceHash: sourceHash,
      });
      if (
        limit !== 200 ||
        (stage !== "publishing_account" && stage !== "publishing_oauth_flow")
      )
        throw new Error("publishing_opening_source_scope_invalid");
      const page = await read(tx, permit.workspaceId, stage, after);
      return {
        sourceStage: stage,
        sourceExhausted: page.exhausted,
        entries: page.entries.map(
          (entry): PilotOpeningSourceObservation => ({
            sourceKind: stage,
            sourceId: entry.sourceId,
            sourceVersion: entry.sourceRevision,
            sourceFingerprint: entry.sourceFingerprint,
            resource: {
              kind: "publishing_connection",
              id: entry.canonicalConnectionId,
            },
            classification:
              entry.classification === "represented"
                ? "released"
                : entry.classification,
            quantity: entry.classification === "unresolved" ? null : "1",
            knownUsedLowerBound:
              entry.classification === "used"
                ? "1"
                : entry.classification === "unresolved"
                  ? entry.knownUsedLowerBound
                  : "0",
            knownHeldLowerBound:
              entry.classification === "held"
                ? "1"
                : entry.classification === "unresolved"
                  ? entry.knownHeldLowerBound
                  : "0",
            domainReceiptId: null,
          }),
        ),
      };
    },
    collectInTransaction(tx, permit) {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return Object.freeze(collector);
}
