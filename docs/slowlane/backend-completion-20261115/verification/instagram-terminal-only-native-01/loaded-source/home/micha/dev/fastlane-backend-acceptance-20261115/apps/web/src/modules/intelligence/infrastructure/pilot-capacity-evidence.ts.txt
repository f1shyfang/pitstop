import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotIntelligenceCapacityEvidence,
  PilotIntelligenceReceiptReference,
  PilotOpeningCollector,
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
import type { Receipt } from "../application/idempotency";
import { IntelligenceError } from "../domain/errors";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const collectorId = "intelligence.competitors.v1" as const;
const meter = "intelligence.competitors" as const;
const sourceKind = "intelligence_competitor" as const;
const operationMap = {
  "intelligence.competitor.create": "competitor.create",
  "intelligence.competitor.archive": "competitor.archive",
} as const;

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows?: unknown }).rows)
  )
    return (result as { rows: T[] }).rows;
  throw new Error("intelligence_pilot_source_result_invalid");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertPermit(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  sourceHash: string,
): void {
  assertPilotOpeningScanPermit(tx, permit, {
    collectorId,
    meter,
    collectorSourceHash: sourceHash,
  });
}

/** Reads only the bounded, workspace-scoped Intelligence competitor source. */
export function createIntelligencePilotCapacityCollector(
  sourceHash: string,
): PilotOpeningCollector {
  if (!/^[0-9a-f]{64}$/u.test(sourceHash))
    throw new Error("intelligence_pilot_source_hash_invalid");
  const collector: PilotOpeningCollector = {
    id: collectorId,
    meter,
    sourceHash,
    async readPageInTransaction(
      tx,
      permit,
      stage: PilotOpeningSourceKind,
      afterSourceId,
      limit,
    ): Promise<PilotOpeningSourcePage> {
      assertPermit(tx, permit, sourceHash);
      if (stage !== sourceKind || limit !== 200)
        throw new Error("intelligence_pilot_source_scope_invalid");
      const result = await tx.execute(sql`
        SELECT id,name,normalized_website,description,meta_page_id,version,archived_at,created_at
        FROM intelligence_competitors
        WHERE workspace_id=${permit.workspaceId}::uuid
          AND (${afterSourceId}::uuid IS NULL OR id>${afterSourceId}::uuid)
        ORDER BY id
        LIMIT 201
      `);
      const found = rows<{
        id: string;
        name: string;
        normalized_website: string | null;
        description: string;
        meta_page_id: string | null;
        version: number;
        archived_at: Date | string | null;
        created_at: Date | string;
      }>(result);
      const selected = found.slice(0, 200);
      return {
        sourceStage: sourceKind,
        sourceExhausted: found.length <= 200,
        entries: selected.map((row) => {
          const archivedAt = row.archived_at
            ? new Date(row.archived_at).toISOString()
            : null;
          const createdAt = new Date(row.created_at).toISOString();
          const archived = archivedAt !== null;
          const sourceState = JSON.stringify({
            id: row.id,
            name: row.name,
            website: row.normalized_website,
            description: row.description,
            metaPageId: row.meta_page_id,
            version: row.version,
            archivedAt,
            createdAt,
          });
          return {
            sourceKind,
            sourceId: row.id,
            sourceFingerprint: sha256(sourceState),
            sourceVersion: String(row.version),
            resource: { kind: "competitor" as const, id: row.id },
            classification: archived
              ? ("released" as const)
              : ("used" as const),
            quantity: "1",
            knownUsedLowerBound: archived ? "0" : "1",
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

const receiptReader = new IntelligenceRepository(async () => {
  throw new Error("pilot_receipt_reader_requires_caller_transaction");
});

/** Exact composite receipt lookup for Billing preflight; expiry is deliberately ignored. */
export async function readIntelligencePilotOwnerReceiptInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  reference: PilotIntelligenceReceiptReference,
): Promise<Receipt | null> {
  if (
    current.role !== "owner" ||
    reference.workspaceId !== current.workspaceId ||
    reference.actorId !== current.actor.userId ||
    (reference.operation !== "competitor.create" &&
      reference.operation !== "competitor.archive")
  )
    throw new IntelligenceError("unavailable", "pilot_receipt_scope_invalid");
  return receiptReader.findPilotOwnerReceiptRegardlessOfExpiry(
    tx as unknown as AppTxExecutor,
    {
      workspaceId: reference.workspaceId,
      actorId: reference.actorId,
      operation: reference.operation,
      key: reference.key,
    },
  );
}

/** Reloads only the exact actual resource and the request receipt that Billing prepared. */
export async function readIntelligencePilotCapacityEvidenceInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  prepared: PilotPreparedOwnerCapacityView,
): Promise<PilotIntelligenceCapacityEvidence> {
  if (
    current.role !== "owner" ||
    current.workspaceId.length === 0 ||
    (prepared.domainOperation !== "intelligence.competitor.create" &&
      prepared.domainOperation !== "intelligence.competitor.archive")
  )
    throw new IntelligenceError("unavailable", "pilot_evidence_scope_invalid");
  const operation = operationMap[prepared.domainOperation];
  const reference: PilotIntelligenceReceiptReference = {
    workspaceId: current.workspaceId,
    actorId: current.actor.userId,
    operation,
    key: prepared.requestKey,
  };
  const receipt = await readIntelligencePilotOwnerReceiptInTransaction(
    tx,
    current,
    reference,
  );
  if (
    !receipt ||
    receipt.state !== "committed" ||
    new Date(receipt.expiresAt).getTime() <= Date.now() ||
    receipt.digest !== prepared.requestDigest ||
    !receipt.result ||
    receipt.result.id !== prepared.resourceId
  )
    throw new IntelligenceError("unavailable", "pilot_receipt_unavailable");
  const resultVersion = receipt.result.version;
  const expectedOutcome =
    prepared.domainOperation === "intelligence.competitor.create"
      ? "created"
      : "archived";
  if (
    typeof resultVersion !== "number" ||
    !Number.isSafeInteger(resultVersion) ||
    resultVersion < 1 ||
    receipt.result.outcome !== expectedOutcome ||
    (expectedOutcome === "created" && resultVersion !== 1)
  )
    throw new IntelligenceError("unavailable", "pilot_receipt_result_invalid");
  const result = await tx.execute(sql`
    SELECT id,version,archived_at
    FROM intelligence_competitors
    WHERE workspace_id=${current.workspaceId}::uuid
      AND id=${prepared.resourceId}::uuid
    FOR UPDATE
  `);
  const [resource] = rows<{
    id: string;
    version: number;
    archived_at: Date | string | null;
  }>(result);
  const active = resource?.archived_at === null;
  if (
    !resource ||
    resource.id !== prepared.resourceId ||
    resource.version !== resultVersion ||
    active !== (expectedOutcome === "created")
  )
    throw new IntelligenceError("unavailable", "pilot_resource_state_invalid");
  return {
    resourceId: resource.id,
    currentResourceVersion: resource.version,
    active,
    domainReceiptId: encodePilotIntelligenceReceiptReference(reference),
  };
}
