import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
  PilotOpeningSourcePage,
} from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";

const COLLECTOR_ID = "advertising.campaigns.v1" as const;
const METER = "advertising.campaigns" as const;
const SOURCE_KIND = "advertising_campaign" as const;
const RESOURCE_KIND = "advertising_campaign" as const;
const PAGE_SIZE = 200 as const;
const LOOKAHEAD = PAGE_SIZE + 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const MAX_SOURCE_VERSION = BigInt("9000000000000000");

type CampaignSourceRow = {
  id: string;
  revision: string;
  is_active: boolean;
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
  throw new Error("invalid_advertising_source_query_result");
}

function validatePageScope(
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
    (afterSourceId !== null && !UUID.test(afterSourceId)) ||
    permit.pageSize !== PAGE_SIZE ||
    permit.maximumEntries !== 10_000
  )
    throw new Error("invalid_advertising_source_page_scope");
}

async function readAdvertisingSourcePage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  sourceHash: string,
  stage: PilotOpeningSourceKind,
  afterSourceId: string | null,
  limit: 200,
): Promise<PilotOpeningSourcePage> {
  validatePageScope(tx, permit, sourceHash, stage, afterSourceId, limit);
  const result = await tx.execute(sql`
    select id::text as id,
           revision::text as revision,
           (archived_at is null) as is_active,
           to_jsonb(c)::text as source_row
    from advertising_campaigns c
    where workspace_id = ${permit.workspaceId}::uuid
      and (${afterSourceId}::uuid is null or id > ${afterSourceId}::uuid)
    order by id asc
    limit ${LOOKAHEAD}
  `);
  const rows = executeRows<CampaignSourceRow>(result);
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const entries = pageRows.map(
    (row): PilotOpeningSourcePage["entries"][number] => {
      if (
        !UUID.test(row.id) ||
        !DECIMAL.test(row.revision) ||
        typeof row.source_row !== "string" ||
        typeof row.is_active !== "boolean"
      )
        throw new Error("invalid_advertising_campaign_source_row");
      const revision = BigInt(row.revision);
      if (revision < BigInt(1) || revision > MAX_SOURCE_VERSION)
        throw new Error("advertising_campaign_revision_out_of_range");
      const fingerprint = sha256(row.source_row);
      const quantity = "1";
      return Object.freeze({
        sourceKind: SOURCE_KIND,
        sourceId: row.id,
        sourceFingerprint: fingerprint,
        sourceVersion: revision.toString(),
        resource: Object.freeze({ kind: RESOURCE_KIND, id: row.id }),
        classification: row.is_active ? "used" : "released",
        quantity,
        knownUsedLowerBound: row.is_active ? quantity : "0",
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
    throw new Error("advertising_campaign_source_order_invalid");
  return Object.freeze({
    sourceStage: SOURCE_KIND,
    sourceExhausted: !hasMore,
    entries: Object.freeze(entries),
  });
}

/** Count each actual Advertising campaign row independently from account or spend state. */
export function createAdvertisingPilotCapacityCollector(
  sourceHash: string,
): PilotOpeningCollector {
  if (!SHA256.test(sourceHash))
    throw new Error("invalid_collector_source_hash");
  const collector: PilotOpeningCollector = {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,
    readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      return readAdvertisingSourcePage(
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
