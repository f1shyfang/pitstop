import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningCollectorId,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
  PilotOpeningSourceObservation,
  PilotOpeningSourcePage,
} from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";

const COLLECTOR_ID =
  "publishing.connections.v1" as const satisfies PilotOpeningCollectorId;
const METER = "publishing.connections" as const;
const PAGE_SIZE = 200;

type SourceKind = Extract<
  PilotOpeningSourceKind,
  "publishing_account" | "publishing_oauth_flow"
>;
type DbResult<T> = { rows?: T[] } | T[];

type AccountRow = {
  source_row_json: string;
  id: string;
  workspace_id: string;
  provider: string;
  provider_subject: string;
  display_name: string;
  handle: string | null;
  granted_scopes: string[];
  mode_capabilities: unknown;
  status: string;
  credential_id: string | null;
  credential_vault_id: string | null;
  credential_provider: string | null;
  credential_purpose: string | null;
  credential_subject_ref: string | null;
  credential_revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

type FlowRow = {
  source_row_json: string;
  id: string;
  workspace_id: string;
  actor_user_id: string;
  provider: string;
  reservation_key: string;
  status: string;
  lease_until: string | null;
  expires_at: string;
  created_at: string;
  account_id: string | null;
  account_provider: string | null;
  account_status: string | null;
  account_credential_id: string | null;
  account_credential_vault_id: string | null;
  account_credential_provider: string | null;
  account_credential_purpose: string | null;
  account_credential_subject_ref: string | null;
  account_credential_revoked_at: string | null;
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (!result || typeof result !== "object" || !("rows" in result))
    throw new Error(
      "The Publishing source query returned an unsupported result.",
    );
  const returned = (result as DbResult<T>).rows;
  if (!Array.isArray(returned))
    throw new Error("The Publishing source query returned malformed rows.");
  return returned;
}

function fingerprint(sourceRowJson: string): string {
  return createHash("sha256").update(sourceRowJson, "utf8").digest("hex");
}

function observation(input: {
  sourceKind: SourceKind;
  sourceId: string;
  sourceRowJson: string;
  resourceId: string | null;
  classification: "used" | "held" | "released" | "unresolved";
  quantity: string | null;
  knownUsedLowerBound: string;
  knownHeldLowerBound: string;
}): PilotOpeningSourceObservation {
  const sourceFingerprint = fingerprint(input.sourceRowJson);
  return {
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    sourceFingerprint,
    // publishing_accounts has no numeric revision; this is its complete stable row fingerprint.
    sourceVersion: sourceFingerprint,
    resource: input.resourceId
      ? { kind: "publishing_connection", id: input.resourceId }
      : null,
    classification: input.classification,
    quantity: input.quantity,
    knownUsedLowerBound: input.knownUsedLowerBound,
    knownHeldLowerBound: input.knownHeldLowerBound,
    domainReceiptId: null,
  };
}

async function queryAccountPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterSourceId: string | null,
  limit: typeof PAGE_SIZE,
): Promise<AccountRow[]> {
  return rows<AccountRow>(
    await tx.execute(sql`
      SELECT to_jsonb(a)::text AS source_row_json,
        a.id::text AS id, a.workspace_id::text AS workspace_id,
        a.provider, a.provider_subject, a.display_name, a.handle,
        a.granted_scopes, a.mode_capabilities, a.status, a.credential_id::text AS credential_id,
        v.id::text AS credential_vault_id, v.provider AS credential_provider,
        v.purpose AS credential_purpose, v.subject_ref AS credential_subject_ref,
        v.revoked_at::text AS credential_revoked_at,
        a.created_at::text AS created_at, a.updated_at::text AS updated_at
      FROM publishing_accounts a
      LEFT JOIN publishing_credential_vault v
        ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
      WHERE a.workspace_id=${permit.workspaceId}::uuid
        AND (${afterSourceId}::uuid IS NULL OR a.id > ${afterSourceId}::uuid)
      ORDER BY a.id ASC
      LIMIT ${limit + 1}
    `),
  );
}

async function queryFlowPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterSourceId: string | null,
  limit: typeof PAGE_SIZE,
): Promise<FlowRow[]> {
  return rows<FlowRow>(
    await tx.execute(sql`
      SELECT to_jsonb(f)::text AS source_row_json,
        f.id::text AS id, f.workspace_id::text AS workspace_id,
        f.actor_user_id::text AS actor_user_id, f.provider,
        f.reservation_key::text AS reservation_key, f.status,
        f.lease_until::text AS lease_until, f.expires_at::text AS expires_at,
        f.created_at::text AS created_at,
        a.id::text AS account_id, a.provider AS account_provider,
        a.status AS account_status, a.credential_id::text AS account_credential_id,
        v.id::text AS account_credential_vault_id,
        v.provider AS account_credential_provider, v.purpose AS account_credential_purpose,
        v.subject_ref AS account_credential_subject_ref,
        v.revoked_at::text AS account_credential_revoked_at
      FROM publishing_connections_oauth f
      LEFT JOIN publishing_accounts a
        ON a.workspace_id=f.workspace_id AND a.id=f.reservation_key
      LEFT JOIN publishing_credential_vault v
        ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
      WHERE f.workspace_id=${permit.workspaceId}::uuid
        AND (${afterSourceId}::uuid IS NULL OR f.id > ${afterSourceId}::uuid)
      ORDER BY f.id ASC
      LIMIT ${limit + 1}
    `),
  );
}

function accountObservation(row: AccountRow): PilotOpeningSourceObservation {
  const active = ["connected", "reconnect_required"].includes(row.status);
  if (active)
    return observation({
      sourceKind: "publishing_account",
      sourceId: row.id,
      sourceRowJson: row.source_row_json,
      resourceId: row.id,
      classification: "used",
      quantity: "1",
      knownUsedLowerBound: "1",
      knownHeldLowerBound: "0",
    });
  if (row.status === "disabled")
    return observation({
      sourceKind: "publishing_account",
      sourceId: row.id,
      sourceRowJson: row.source_row_json,
      resourceId: row.id,
      classification: "released",
      quantity: "1",
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "0",
    });
  return observation({
    sourceKind: "publishing_account",
    sourceId: row.id,
    sourceRowJson: row.source_row_json,
    resourceId: row.id,
    classification: "unresolved",
    quantity: null,
    knownUsedLowerBound: "0",
    knownHeldLowerBound: "0",
  });
}

function flowObservation(row: FlowRow): PilotOpeningSourceObservation {
  const attachedAccountIsActive =
    row.account_id === row.reservation_key &&
    row.account_provider === row.provider &&
    row.account_credential_id !== null &&
    row.account_credential_vault_id === row.account_credential_id &&
    row.account_credential_provider === row.provider &&
    row.account_credential_purpose === "publishing" &&
    row.account_credential_subject_ref === row.reservation_key &&
    (row.account_status === "connected" ||
      row.account_status === "reconnect_required");
  const activeFlow = [
    "pending",
    "exchanging",
    "exchange_unknown",
    "selecting",
    "attention",
  ].includes(row.status);

  if (row.status === "complete" && attachedAccountIsActive)
    return observation({
      sourceKind: "publishing_oauth_flow",
      sourceId: row.id,
      sourceRowJson: row.source_row_json,
      resourceId: row.reservation_key,
      classification: "released",
      quantity: "1",
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "0",
    });
  if (activeFlow && row.account_id === null)
    return observation({
      sourceKind: "publishing_oauth_flow",
      sourceId: row.id,
      sourceRowJson: row.source_row_json,
      resourceId: row.reservation_key,
      classification: "held",
      quantity: "1",
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "1",
    });
  return observation({
    sourceKind: "publishing_oauth_flow",
    sourceId: row.id,
    sourceRowJson: row.source_row_json,
    resourceId: row.reservation_key,
    classification: "unresolved",
    quantity: null,
    knownUsedLowerBound: "0",
    knownHeldLowerBound: "0",
  });
}

export function createPublishingCapacitySnapshotCollector(
  sourceHash: string,
): PilotOpeningCollector {
  const collector: PilotOpeningCollector = {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,

    async readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: COLLECTOR_ID,
        meter: METER,
        collectorSourceHash: sourceHash,
      });
      if (limit !== PAGE_SIZE)
        throw new Error("The Publishing source page size is invalid.");
      if (
        afterSourceId !== null &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          afterSourceId,
        )
      )
        throw new Error("The Publishing source cursor is invalid.");
      let sourceStage: SourceKind;
      if (stage === "publishing_account") sourceStage = stage;
      else if (stage === "publishing_oauth_flow") sourceStage = stage;
      else
        throw new Error(
          "The Publishing collector received an invalid source stage.",
        );
      const found =
        sourceStage === "publishing_account"
          ? await queryAccountPage(tx, permit, afterSourceId, limit)
          : await queryFlowPage(tx, permit, afterSourceId, limit);
      const sourceExhausted = found.length <= limit;
      const visible = found.slice(0, limit);
      const entries = visible.map((row) =>
        sourceStage === "publishing_account"
          ? accountObservation(row as AccountRow)
          : flowObservation(row as FlowRow),
      );
      return {
        sourceStage,
        sourceExhausted,
        entries,
      } satisfies PilotOpeningSourcePage;
    },

    async collectInTransaction(tx, permit): Promise<PilotOpeningMeterResult> {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return collector;
}
