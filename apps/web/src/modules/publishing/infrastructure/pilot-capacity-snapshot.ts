import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningCollectorId,
  PilotOpeningCursor,
  PilotOpeningEntry,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
} from "@/modules/billing/application/pilot-ports";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  assertPilotOpeningScanPermit,
  createPilotOpeningCursor,
  PilotOpeningScanError,
  readPilotOpeningCursor,
} from "@/modules/billing/infrastructure/pilot-repository";

const COLLECTOR_ID =
  "publishing.connections.v1" as const satisfies PilotOpeningCollectorId;
const METER = "publishing.connections" as const;
const PAGE_SIZE = 200;
const MAX_ENTRIES = 10_000;
const REASON_UNKNOWN = "reconciliation_required" as const;

type AccountRow = {
  id: string;
  provider: string;
  provider_subject: string;
  display_name: string;
  handle: string | null;
  granted_scopes: string[];
  mode_capabilities: unknown;
  status: string;
  credential_id: string | null;
  created_at: string;
  updated_at: string;
  allocation_id: string | null;
  allocation_state: string | null;
  allocation_units: string | null;
  allocation_version: number | string | null;
  disabled_audit_id: string | null;
};
type FlowRow = {
  id: string;
  actor_user_id: string;
  provider: string;
  reservation_key: string;
  status: string;
  lease_until: string | null;
  expires_at: string;
  created_at: string;
  allocation_id: string | null;
  allocation_state: string | null;
  allocation_units: string | null;
  allocation_version: number | string | null;
  account_id: string | null;
};

function resultRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

function hash(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function toEntry(input: {
  ordinal: number;
  sourceKind: PilotOpeningSourceKind;
  sourceId: string;
  source: unknown;
  backing: unknown;
  classification: "used" | "held" | "released" | "unresolved";
  resourceId: string | null;
  quantity: string | null;
  knownLowerBound: string;
}): PilotOpeningEntry {
  const sourceFingerprint = hash(input.source);
  const sourceVersion = sourceFingerprint;
  const backingHash = hash(input.backing);
  const base = {
    ordinal: input.ordinal,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    sourceFingerprint,
    sourceVersion,
    backingHash,
  };
  if (input.classification === "unresolved") {
    return {
      ...base,
      classification: "unresolved",
      resource: input.resourceId
        ? { kind: "publishing_connection", id: input.resourceId }
        : null,
      quantity: null,
      knownLowerBound: input.knownLowerBound,
    };
  }
  if (!input.resourceId || input.quantity === null)
    throw new Error(
      "A counted Publishing capacity entry needs a real connection identity and quantity.",
    );
  return {
    ...base,
    classification: input.classification,
    resource: {
      kind: "publishing_connection",
      id: input.resourceId,
    },
    quantity: input.quantity,
    knownLowerBound: input.knownLowerBound,
  };
}

async function queryAccountPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterId: string | null,
  limit: number,
): Promise<AccountRow[]> {
  return resultRows<AccountRow>(
    await tx.execute(sql`
      SELECT a.id, a.provider, a.provider_subject, a.display_name, a.handle,
        a.granted_scopes, a.mode_capabilities, a.status, a.credential_id,
        a.created_at::text AS created_at, a.updated_at::text AS updated_at,
        r.id AS allocation_id, r.state AS allocation_state, r.units::text AS allocation_units,
        r.version AS allocation_version,
        (SELECT e.id FROM identity_audit_events e
          WHERE e.workspace_id=a.workspace_id AND e.action='publishing.connection.changed'
            AND e.target_type='account' AND e.target_id=a.id::text
            AND e.metadata->>'state'='disabled'
          ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS disabled_audit_id
      FROM publishing_accounts a
      LEFT JOIN billing_resource_allocations r
        ON r.domain='publishing' AND r.meter='social_connections'
        AND r.workspace_id=a.workspace_id::text AND r.resource_id=a.id::text
      WHERE a.workspace_id=${permit.workspaceId}
        AND (${afterId}::uuid IS NULL OR a.id > ${afterId}::uuid)
      ORDER BY a.id ASC LIMIT ${limit}
    `),
  );
}

async function queryFlowPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterId: string | null,
  limit: number,
): Promise<FlowRow[]> {
  return resultRows<FlowRow>(
    await tx.execute(sql`
      SELECT f.id, f.actor_user_id, f.provider, f.reservation_key, f.status,
        f.lease_until::text AS lease_until, f.expires_at::text AS expires_at,
        f.created_at::text AS created_at,
        r.id AS allocation_id, r.state AS allocation_state, r.units::text AS allocation_units,
        r.version AS allocation_version, a.id AS account_id
      FROM publishing_connections_oauth f
      LEFT JOIN billing_resource_allocations r
        ON r.domain='publishing' AND r.meter='social_connections'
        AND r.workspace_id=f.workspace_id::text AND r.resource_id=f.reservation_key::text
      LEFT JOIN publishing_accounts a
        ON a.workspace_id=f.workspace_id AND a.id=f.reservation_key
      WHERE f.workspace_id=${permit.workspaceId}
        AND (${afterId}::uuid IS NULL OR f.id > ${afterId}::uuid)
      ORDER BY f.id ASC LIMIT ${limit}
    `),
  );
}

async function readLegacyBacking(tx: AppTx, workspaceId: string) {
  const occupancy = resultRows<{ used: string; reserved: string }>(
    await tx.execute(sql`
      SELECT used::text, reserved::text FROM billing_occupancy
      WHERE workspace_id=${workspaceId} AND meter='social_connections'
      LIMIT 1
    `),
  )[0];
  const allocations = resultRows<{
    live: string;
    pending: string;
    invalid: string;
  }>(
    await tx.execute(sql`
      SELECT
        COALESCE(sum(CASE WHEN state='live' AND units=1 THEN units ELSE 0 END),0)::text AS live,
        COALESCE(sum(CASE WHEN state='pending' AND units=1 THEN units ELSE 0 END),0)::text AS pending,
        count(*) FILTER (WHERE state NOT IN ('live','pending','deleted','failed') OR units<>1)::text AS invalid
      FROM billing_resource_allocations
      WHERE workspace_id=${workspaceId} AND domain='publishing' AND meter='social_connections'
    `),
  )[0];
  return {
    occupancy: occupancy
      ? { used: occupancy.used, held: occupancy.reserved }
      : null,
    allocations: allocations
      ? {
          used: allocations.live,
          held: allocations.pending,
          invalid: allocations.invalid,
        }
      : null,
  };
}

function accountEntry(row: AccountRow, ordinal: number): PilotOpeningEntry {
  const status = row.status;
  const active = status === "connected" || status === "reconnect_required";
  const disabled = status === "disabled";
  const backing = {
    allocationId: row.allocation_id,
    allocationState: row.allocation_state,
    allocationUnits: row.allocation_units,
    allocationVersion:
      row.allocation_version === null ? null : String(row.allocation_version),
    disabledAuditId: row.disabled_audit_id,
  };
  const source = {
    id: row.id,
    provider: row.provider,
    providerSubject: row.provider_subject,
    displayName: row.display_name,
    handle: row.handle,
    grantedScopes: row.granted_scopes,
    modeCapabilities: row.mode_capabilities,
    status,
    credentialId: row.credential_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (active)
    return toEntry({
      ordinal,
      sourceKind: "publishing_account",
      sourceId: row.id,
      source,
      backing,
      classification: "used",
      resourceId: row.id,
      quantity: "1",
      knownLowerBound: "1",
    });
  if (disabled && row.disabled_audit_id)
    return toEntry({
      ordinal,
      sourceKind: "publishing_account",
      sourceId: row.id,
      source,
      backing,
      classification: "released",
      resourceId: row.id,
      quantity: "1",
      knownLowerBound: "0",
    });
  return toEntry({
    ordinal,
    sourceKind: "publishing_account",
    sourceId: row.id,
    source,
    backing,
    classification: "unresolved",
    resourceId: row.id,
    quantity: null,
    knownLowerBound: "0",
  });
}

function flowEntry(row: FlowRow, ordinal: number): PilotOpeningEntry {
  const backing = {
    allocationId: row.allocation_id,
    allocationState: row.allocation_state,
    allocationUnits: row.allocation_units,
    allocationVersion:
      row.allocation_version === null ? null : String(row.allocation_version),
    canonicalAccountId: row.account_id,
  };
  const source = {
    id: row.id,
    actorUserId: row.actor_user_id,
    provider: row.provider,
    reservationKey: row.reservation_key,
    status: row.status,
    leaseUntil: row.lease_until,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
  const resourceId = row.reservation_key;
  if (row.account_id === resourceId)
    return toEntry({
      ordinal,
      sourceKind: "publishing_oauth_flow",
      sourceId: row.id,
      source,
      backing,
      classification: "released",
      resourceId,
      quantity: "1",
      knownLowerBound: "0",
    });
  if (
    [
      "pending",
      "exchanging",
      "exchange_unknown",
      "selecting",
      "attention",
    ].includes(row.status) &&
    row.allocation_id &&
    row.allocation_state === "pending" &&
    row.allocation_units === "1"
  )
    return toEntry({
      ordinal,
      sourceKind: "publishing_oauth_flow",
      sourceId: row.id,
      source,
      backing,
      classification: "held",
      resourceId,
      quantity: "1",
      knownLowerBound: "1",
    });
  if (
    row.status === "abandoned" &&
    row.allocation_id &&
    row.allocation_state === "failed" &&
    row.allocation_units === "1"
  )
    return toEntry({
      ordinal,
      sourceKind: "publishing_oauth_flow",
      sourceId: row.id,
      source,
      backing,
      classification: "released",
      resourceId,
      quantity: "1",
      knownLowerBound: "0",
    });
  // Expiry and an abandoned label alone do not prove that the original hold was released.
  return toEntry({
    ordinal,
    sourceKind: "publishing_oauth_flow",
    sourceId: row.id,
    source,
    backing,
    classification: "unresolved",
    resourceId,
    quantity: null,
    knownLowerBound: "0",
  });
}

function countEntries(entries: readonly PilotOpeningEntry[]) {
  let used = 0n;
  let held = 0n;
  let unresolved = false;
  for (const entry of entries) {
    if (entry.classification === "unresolved") unresolved = true;
    else if (entry.classification === "used") used += BigInt(entry.quantity);
    else if (entry.classification === "held") held += BigInt(entry.quantity);
  }
  return { used, held, unresolved };
}

function summarize(
  entries: readonly PilotOpeningEntry[],
  reason?:
    | "inventory_limit_exceeded"
    | "reconciliation_required"
    | "legacy_quota_mismatch",
): PilotOpeningMeterResult["totals"] {
  const counts = countEntries(entries);
  if (reason || counts.unresolved) {
    return {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: counts.used.toString(),
      knownHeldLowerBound: counts.held.toString(),
      reason: reason ?? REASON_UNKNOWN,
    };
  }
  return {
    state: "verified",
    used: counts.used.toString(),
    held: counts.held.toString(),
    knownUsedLowerBound: counts.used.toString(),
    knownHeldLowerBound: counts.held.toString(),
  };
}

function digestEntries(entries: readonly PilotOpeningEntry[]) {
  return createHash("sha256")
    .update(
      entries
        .map((entry) => `${entry.ordinal}:${entry.backingHash}`)
        .join("\n"),
      "utf8",
    )
    .digest("hex");
}

function digestSourceSummary(entries: readonly PilotOpeningEntry[]) {
  const values = entries.map((entry) =>
    [
      entry.sourceKind,
      entry.sourceId,
      entry.sourceFingerprint,
      entry.sourceVersion,
    ]
      .map((value) => `${Buffer.byteLength(value, "utf8")}:${value}`)
      .join(""),
  );
  return createHash("sha256").update(values.join("\n"), "utf8").digest("hex");
}

export function createPublishingCapacitySnapshotCollector(
  sourceHash: string,
): PilotOpeningCollector {
  return {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,

    async readPageInTransaction(tx, permit, cursor) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: COLLECTOR_ID,
        meter: METER,
        collectorSourceHash: sourceHash,
      });
      const state = readPilotOpeningCursor(tx, permit, cursor);
      const stage = state?.sourceStage ?? "publishing_account";
      const lastId: string | null = state?.lastSourceId ?? null;
      const priorEmitted = state?.emitted ?? 0;
      if (priorEmitted >= MAX_ENTRIES) {
        let probe =
          stage === "publishing_account"
            ? await queryAccountPage(tx, permit, lastId, 1)
            : await queryFlowPage(tx, permit, lastId, 1);
        if (!probe.length && stage === "publishing_account")
          probe = await queryFlowPage(tx, permit, null, 1);
        if (probe.length)
          throw new PilotOpeningScanError("inventory_limit_exceeded");
        return { entries: [], nextCursor: null };
      }
      const entries: PilotOpeningEntry[] = [];
      const stages = ["publishing_account", "publishing_oauth_flow"] as const;
      let stageIndex = stages.indexOf(stage as (typeof stages)[number]);
      while (
        stageIndex < stages.length &&
        entries.length <
          Math.min(PAGE_SIZE, permit.pageSize, MAX_ENTRIES - priorEmitted)
      ) {
        const candidateStage = stages[stageIndex];
        const allowance =
          Math.min(PAGE_SIZE, permit.pageSize, MAX_ENTRIES - priorEmitted) -
          entries.length;
        const rows =
          candidateStage === "publishing_account"
            ? await queryAccountPage(
                tx,
                permit,
                candidateStage === stage ? lastId : null,
                allowance,
              )
            : await queryFlowPage(
                tx,
                permit,
                candidateStage === stage ? lastId : null,
                allowance,
              );
        const visible = rows.slice(0, allowance);
        for (const row of visible) {
          const ordinal = priorEmitted + entries.length;
          entries.push(
            candidateStage === "publishing_account"
              ? accountEntry(row as AccountRow, ordinal)
              : flowEntry(row as FlowRow, ordinal),
          );
        }
        stageIndex += 1;
      }
      if (
        entries.length >=
        Math.min(PAGE_SIZE, permit.pageSize, MAX_ENTRIES - priorEmitted)
      ) {
        const lastEntry = entries.at(-1);
        if (lastEntry) {
          const finalStage =
            lastEntry.sourceKind === "publishing_account"
              ? "publishing_account"
              : "publishing_oauth_flow";
          const nextCursor = createPilotOpeningCursor(tx, permit, {
            protocol: "mvp-opening-cursor-v1",
            scanRunId: permit.scanRunId,
            workspaceId: permit.workspaceId,
            grantId: permit.grantId,
            headerId: permit.headerId,
            meter: METER,
            collectorId: COLLECTOR_ID,
            collectorSourceHash: sourceHash,
            sourceStage: finalStage,
            lastSourceId: lastEntry.sourceId,
            emitted: priorEmitted + entries.length,
          });
          return { entries, nextCursor };
        }
      }
      return { entries, nextCursor: null };
    },

    async collectInTransaction(tx, permit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: COLLECTOR_ID,
        meter: METER,
        collectorSourceHash: sourceHash,
      });
      const entries: PilotOpeningEntry[] = [];
      let cursor: PilotOpeningCursor | null = null;
      let limitExceeded = false;
      while (true) {
        try {
          const page = await this.readPageInTransaction(tx, permit, cursor);
          entries.push(...page.entries);
          cursor = page.nextCursor;
        } catch (error) {
          if (
            error instanceof PilotOpeningScanError &&
            error.reason === "inventory_limit_exceeded"
          ) {
            limitExceeded = true;
            break;
          }
          throw error;
        }
        if (!cursor) break;
        if (entries.length > MAX_ENTRIES) {
          entries.length = MAX_ENTRIES;
          limitExceeded = true;
          break;
        }
      }
      const legacy = await readLegacyBacking(tx, permit.workspaceId);
      const counts = countEntries(entries);
      const reason = limitExceeded
        ? "inventory_limit_exceeded"
        : counts.unresolved
          ? "reconciliation_required"
          : (legacy.occupancy &&
                (legacy.occupancy.used !== counts.used.toString() ||
                  legacy.occupancy.held !== counts.held.toString())) ||
              (!legacy.occupancy && (counts.used > 0n || counts.held > 0n))
            ? "legacy_quota_mismatch"
            : legacy.allocations &&
                (legacy.allocations.invalid !== "0" ||
                  legacy.allocations.used !== counts.used.toString() ||
                  legacy.allocations.held !== counts.held.toString())
              ? "legacy_quota_mismatch"
              : undefined;
      const totals = summarize(entries, reason);
      const entryHash = digestEntries(entries);
      const sourceSummaryHash = digestSourceSummary(entries);
      return {
        protocol: "mvp-opening-v1",
        inventoryOnly: true,
        scanRunId: permit.scanRunId,
        headerId: permit.headerId,
        workspaceId: permit.workspaceId,
        grantId: permit.grantId,
        meter: METER,
        collectorId: COLLECTOR_ID,
        collectorSourceHash: sourceHash,
        cutoverAt: permit.cutoverAt,
        totals,
        entries,
        entryCount: entries.length,
        entryHash,
        sourceSummaryHash,
      };
    },
  };
}
