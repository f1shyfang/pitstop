import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotIntelligenceCapacityEvidence,
  PilotIntelligenceReceiptReference,
  PilotOpeningCollector,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
  PilotOpeningSourcePage,
  PilotPreparedOwnerCapacityView,
} from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  encodePilotIntelligenceReceiptReference,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";

const COLLECTOR_ID = "intelligence.competitors.v1" as const;
const METER = "intelligence.competitors" as const;
const SOURCE_KIND = "intelligence_competitor" as const;
const RESOURCE_KIND = "competitor" as const;
const PAGE_SIZE = 200 as const;
const LOOKAHEAD = PAGE_SIZE + 1;
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const MAX_SOURCE_VERSION = BigInt("9000000000000000");

type CompetitorSourceRow = {
  id: string;
  version: string;
  archived_at: string | null;
  source_row: string;
};

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function executeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result !== null && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  throw new Error("invalid_intelligence_source_query_result");
}

function validSourceHash(value: string): void {
  if (!SHA256.test(value)) throw new Error("invalid_collector_source_hash");
}

function validUuid(value: string | null): value is string | null {
  return value === null || UUID.test(value);
}

function validateSourceRequest(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  sourceHash: string,
  stage: PilotOpeningSourceKind,
  afterSourceId: string | null,
  limit: number,
): void {
  assertPilotOpeningScanPermit(tx, permit, {
    collectorId: COLLECTOR_ID,
    meter: METER,
    collectorSourceHash: sourceHash,
  });
  if (
    stage !== SOURCE_KIND ||
    limit !== PAGE_SIZE ||
    !validUuid(afterSourceId) ||
    permit.pageSize !== PAGE_SIZE ||
    permit.maximumEntries !== 10_000
  )
    throw new Error("invalid_intelligence_source_page_scope");
}

/** Return source-owned competitor observations; B1 adds backing, ordinals and sealed progress. */
async function readCompetitorSourcePage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  sourceHash: string,
  stage: PilotOpeningSourceKind,
  afterSourceId: string | null,
  limit: 200,
): Promise<PilotOpeningSourcePage> {
  validateSourceRequest(tx, permit, sourceHash, stage, afterSourceId, limit);
  const result = await tx.execute(sql`
    select id::text as id,
           version::text as version,
           case when archived_at is null then null
             else to_char(archived_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end as archived_at,
           to_jsonb(c)::text as source_row
    from intelligence_competitors c
    where workspace_id = ${permit.workspaceId}::uuid
      and (${afterSourceId}::uuid is null or id > ${afterSourceId}::uuid)
    order by id asc
    limit ${LOOKAHEAD}
  `);
  const rows = executeRows<CompetitorSourceRow>(result);
  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = rows.slice(0, PAGE_SIZE);
  const entries = pageRows.map(
    (row): PilotOpeningSourcePage["entries"][number] => {
      if (
        !UUID.test(row.id) ||
        !DECIMAL.test(row.version) ||
        typeof row.source_row !== "string"
      )
        throw new Error("invalid_intelligence_competitor_source_row");
      const version = BigInt(row.version);
      if (version < BigInt(1) || version > MAX_SOURCE_VERSION)
        throw new Error("intelligence_competitor_version_out_of_range");
      const fingerprint = sha256(row.source_row);
      const active = row.archived_at === null;
      const quantity = "1";
      return Object.freeze({
        sourceKind: SOURCE_KIND,
        sourceId: row.id,
        sourceFingerprint: fingerprint,
        sourceVersion: version.toString(),
        resource: Object.freeze({ kind: RESOURCE_KIND, id: row.id }),
        classification: active ? "used" : "released",
        quantity,
        knownUsedLowerBound: active ? quantity : "0",
        knownHeldLowerBound: "0",
        domainReceiptId: null,
      });
    },
  );
  if (
    pageRows.some((row, index) => {
      const previous = pageRows[index - 1];
      return previous !== undefined && row.id <= previous.id;
    })
  )
    throw new Error("intelligence_competitor_source_order_invalid");
  return Object.freeze({
    sourceStage: SOURCE_KIND,
    sourceExhausted: !hasMore,
    entries: Object.freeze(entries),
  });
}

/** Build a read-only scan collector with a separately pinned raw adapter source hash. */
export function createIntelligencePilotCapacityCollector(
  sourceHash: string,
): PilotOpeningCollector {
  validSourceHash(sourceHash);
  const collector: PilotOpeningCollector = {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,
    readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      return readCompetitorSourcePage(
        tx,
        permit,
        sourceHash,
        stage,
        afterSourceId,
        limit,
      );
    },
    collectInTransaction(tx, permit): Promise<PilotOpeningMeterResult> {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return Object.freeze(collector);
}

/**
 * Read the source-owned row and exact composite-key receipt for B1's prepared proof.
 * The locator is descriptive identity only; B1 independently verifies private backing.
 */
export async function readIntelligencePilotCapacityEvidenceInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  prepared: PilotPreparedOwnerCapacityView,
): Promise<PilotIntelligenceCapacityEvidence> {
  if (
    current.role !== "owner" ||
    !UUID.test(current.workspaceId) ||
    !UUID.test(current.actor.userId) ||
    !UUID.test(prepared.resourceId) ||
    !/^[\x21-\x7e]{16,128}$/.test(prepared.requestKey) ||
    (prepared.domainOperation !== "intelligence.competitor.create" &&
      prepared.domainOperation !== "intelligence.competitor.archive")
  )
    throw new Error("invalid_intelligence_prepared_capacity_scope");

  const receiptOperation: PilotIntelligenceReceiptReference["operation"] =
    prepared.domainOperation === "intelligence.competitor.create"
      ? "competitor.create"
      : "competitor.archive";
  const receiptReference: PilotIntelligenceReceiptReference = Object.freeze({
    workspaceId: current.workspaceId,
    actorId: current.actor.userId,
    operation: receiptOperation,
    key: prepared.requestKey,
  });
  const receiptLocator =
    encodePilotIntelligenceReceiptReference(receiptReference);
  const result = await tx.execute(sql`
    select c.version::text as resource_version,
           case when c.archived_at is null then null
             else to_char(c.archived_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end as archived_at,
           r.state as receipt_state,
           r.input_digest as receipt_input_digest,
           r.result->>'id' as receipt_resource_id,
           r.result->>'outcome' as receipt_outcome,
           r.result->>'version' as receipt_resource_version,
           r.expires_at > now() as receipt_current
    from intelligence_competitors c
    left join intelligence_mutation_receipts r
      on r.workspace_id = c.workspace_id
      and r.actor_id = ${current.actor.userId}::uuid
      and r.operation = ${receiptOperation}
      and r.key = ${prepared.requestKey}
    where c.workspace_id = ${current.workspaceId}::uuid
      and c.id = ${prepared.resourceId}::uuid
    limit 2
  `);
  const rows = executeRows<{
    resource_version: string;
    archived_at: string | null;
    receipt_state: string | null;
    receipt_input_digest: string | null;
    receipt_resource_id: string | null;
    receipt_outcome: string | null;
    receipt_resource_version: string | null;
    receipt_current: boolean | null;
  }>(result);
  if (rows.length !== 1)
    throw new Error("intelligence_capacity_source_unavailable");
  const row = rows[0];
  if (!row) throw new Error("intelligence_capacity_source_unavailable");
  const expectedOutcome =
    receiptOperation === "competitor.create" ? "created" : "archived";
  if (
    row.receipt_state !== "committed" ||
    row.receipt_input_digest !== prepared.requestDigest ||
    row.receipt_resource_id !== prepared.resourceId ||
    row.receipt_outcome !== expectedOutcome ||
    row.receipt_resource_version !== row.resource_version ||
    (row.archived_at === null) !==
      (prepared.domainOperation === "intelligence.competitor.create") ||
    row.receipt_current !== true ||
    !DECIMAL.test(row.resource_version) ||
    BigInt(row.resource_version) < BigInt(1) ||
    BigInt(row.resource_version) > MAX_SOURCE_VERSION ||
    !DECIMAL.test(row.receipt_resource_version ?? "")
  )
    throw new Error("intelligence_capacity_receipt_mismatch");
  const currentResourceVersion = Number(BigInt(row.resource_version));
  if (!Number.isSafeInteger(currentResourceVersion))
    throw new Error("intelligence_capacity_resource_version_invalid");
  return Object.freeze({
    resourceId: prepared.resourceId,
    currentResourceVersion,
    active: row.archived_at === null,
    domainReceiptId: receiptLocator,
  });
}
