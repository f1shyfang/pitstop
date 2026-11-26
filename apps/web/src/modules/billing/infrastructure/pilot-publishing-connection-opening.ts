import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createPilotPublishingConnectionOpeningSource } from "@/modules/publishing/infrastructure/pilot-connection-opening";
import sourceManifest from "@/modules/publishing/infrastructure/pilot-connection-opening-source.json";
import type {
  PilotConnectionInventoryObservation,
  PilotConnectionOpeningPermit,
  PilotConnectionOpeningSummary,
} from "../application/pilot-publishing-connection-contract";
import { PILOT_POLICY_VERSION } from "../domain/pilot-policy";
import {
  connectionGeneration,
  invalidConnection,
  lockConnectionOwner,
} from "./pilot-publishing-connection-repository";
import { derivePilotPublishingSessionBinding } from "./pilot-publishing-session";

const permits = new WeakMap<
  object,
  { tx: AppTx; sourceHash: string; deadline: number }
>();
const stages = ["publishing_account", "publishing_oauth_flow"] as const;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const backingFields = [
  "reason",
  "allocation_id",
  "generation",
  "reservation_id",
  "reservation_operation_id",
  "reservation_line_version",
  "opening_header_id",
  "opening_entry_ordinal",
  "opening_audit_id",
  "current_effect_id",
  "effect_operation_id",
  "effect_audit_id",
  "request_binding_id",
  "domain_receipt_id",
  "domain_operation_id",
  "domain_audit_id",
  "resource_version",
  "backing_state",
  "backing_quantity",
];
export function assertConnectionOpeningPermit(
  tx: AppTx,
  permit: PilotConnectionOpeningPermit,
  sourceHash: string,
) {
  const bound = permits.get(permit);
  if (
    !bound ||
    bound.tx !== tx ||
    bound.sourceHash !== sourceHash ||
    bound.deadline <= performance.now()
  )
    invalidConnection(
      "The current inventory permit is not bound to this transaction and source.",
    );
}
async function readSummary(
  tx: AppTx,
  workspaceId: string,
): Promise<PilotConnectionOpeningSummary> {
  const [row] = await tx.execute(
    sql`SELECT totals_state,used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text,unavailable_reason,opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId}::uuid AND meter='publishing.connections'`,
  );
  if (!row) invalidConnection("The publishing opening snapshot is missing.");
  const base = {
    snapshotSequence:
      row.opening_meter_sequence === null
        ? null
        : String(row.opening_meter_sequence),
    knownUsedLowerBound: String(row.known_used_lower_bound),
    knownHeldLowerBound: String(row.known_held_lower_bound),
  };
  return row.totals_state === "verified"
    ? {
        ...base,
        state: "verified",
        used: String(row.used),
        held: String(row.held),
        reason: null,
      }
    : {
        ...base,
        state: "unavailable",
        used: null,
        held: null,
        reason: row.unavailable_reason as Extract<
          PilotConnectionOpeningSummary,
          { state: "unavailable" }
        >["reason"],
      };
}
export async function readConnectionOpening(
  tx: AppTx,
  current: WorkspaceContext,
): Promise<PilotConnectionOpeningSummary> {
  await lockConnectionOwner(tx, current);
  return readSummary(tx, current.workspaceId);
}
export async function recoverConnectionOpening(
  tx: AppTx,
  current: WorkspaceContext,
  raw: {
    operationId: string;
    expectedSnapshotSequence: string;
    disclosureVersion: "current-publishing-connections-v1";
  },
): Promise<PilotConnectionOpeningSummary> {
  const input = Object.freeze(
    z
      .object({
        operationId: z.string().uuid(),
        expectedSnapshotSequence: z.string().regex(/^[1-9][0-9]{0,15}$/),
        disclosureVersion: z.literal("current-publishing-connections-v1"),
      })
      .strict()
      .parse(raw),
  );
  const grant = await lockConnectionOwner(tx, current);
  const [replay] = await tx.execute(
    sql`SELECT issuer_actor_id,provenance FROM billing_pilot_opening_headers WHERE workspace_id=${current.workspaceId}::uuid AND provenance->>'protocol'='mvp-current-publishing-connections-v1' AND provenance->>'operation_id'=${input.operationId}`,
  );
  if (replay) {
    const p = replay.provenance as Record<string, unknown>;
    if (
      replay.issuer_actor_id !== current.actor.userId ||
      p.expected_snapshot_sequence !== input.expectedSnapshotSequence ||
      p.disclosure_version !== input.disclosureVersion ||
      p.session_hash !==
        (
          await derivePilotPublishingSessionBinding(
            current,
            String(p.session_key_id),
          )
        ).hash
    )
      invalidConnection(
        "The recovery operation belongs to another command or session.",
      );
    return readSummary(tx, current.workspaceId);
  }
  if (grant.state !== "active")
    invalidConnection("The pilot grant is revoked.");
  const before = await readSummary(tx, current.workspaceId);
  if (
    before.snapshotSequence !== input.expectedSnapshotSequence ||
    before.state !== "unavailable"
  )
    invalidConnection(
      "Reload the unavailable opening before requesting recovery.",
    );
  const [predecessor] = await tx.execute(
    sql`SELECT id,sequence::text,cutover_at FROM billing_pilot_opening_headers WHERE grant_id=${grant.id}::uuid ORDER BY sequence DESC LIMIT 1`,
  );
  if (!predecessor) invalidConnection();
  const headerId = randomUUID(),
    sequence = String(BigInt(String(predecessor.sequence)) + BigInt(1)),
    source = createPilotPublishingConnectionOpeningSource(
      sourceManifest.sha256,
    );
  const permit = Object.freeze({
    workspaceId: current.workspaceId,
    grantId: grant.id,
    snapshotSequence: sequence,
    collectorSourceSha256: source.sourceSha256,
    pageSize: 200,
    maximumEntries: 10000,
  }) as unknown as PilotConnectionOpeningPermit;
  const deadline = performance.now() + 10000;
  permits.set(permit, { tx, sourceHash: source.sourceSha256, deadline });
  const observations: PilotConnectionInventoryObservation[] = [],
    manifests: Record<string, unknown>[] = [];
  const [settings] = await tx.execute(
    sql`SELECT current_setting('statement_timeout') AS timeout`,
  );
  try {
    for (const stage of stages) {
      let after: string | null = null,
        exhausted = false;
      const selected: PilotConnectionInventoryObservation[] = [];
      while (!exhausted) {
        assertConnectionOpeningPermit(tx, permit, source.sourceSha256);
        const remaining = Math.max(1, Math.floor(deadline - performance.now()));
        await tx.execute(
          sql`SELECT set_config('statement_timeout',${String(remaining)},true)`,
        );
        const page = await source.readPageInTransaction(
          tx,
          permit,
          stage,
          after,
          200,
        );
        if (
          page.entries.length > 200 ||
          (!page.exhausted && !page.entries.length)
        )
          invalidConnection(
            "The inventory reader did not advance its bounded keyset.",
          );
        for (const entry of page.entries) {
          if (
            entry.source !== stage ||
            (after !== null && entry.sourceId <= after) ||
            observations.length >= 10000
          )
            invalidConnection(
              "The current inventory exceeds its verified scan bounds.",
            );
          observations.push(entry);
          selected.push(entry);
          after = entry.sourceId;
        }
        exhausted = page.exhausted;
      }
      manifests.push({
        sourceKind: stage,
        entryCount: selected.length,
        firstSourceId: selected[0]?.sourceId ?? null,
        lastSourceId: selected.at(-1)?.sourceId ?? null,
        exhausted,
      });
    }
  } finally {
    permits.delete(permit);
    await tx.execute(
      sql`SELECT set_config('statement_timeout',${String(settings.timeout)},true)`,
    );
  }
  const seen = new Set<string>();
  for (const entry of observations)
    if (
      entry.classification === "used" ||
      entry.classification === "held" ||
      (entry.classification === "unresolved" &&
        (entry.knownUsedLowerBound === "1" ||
          entry.knownHeldLowerBound === "1"))
    ) {
      if (seen.has(entry.canonicalConnectionId))
        invalidConnection(
          "The current inventory has ambiguous logical connection backing.",
        );
      seen.add(entry.canonicalConnectionId);
    }
  const existing = await tx.execute(
    sql`SELECT a.resource_id,g.state FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=${current.workspaceId}::uuid AND a.grant_id=${grant.id}::uuid AND a.meter='publishing.connections' AND g.state IN ('used','held')`,
  );
  for (const g of existing)
    if (
      !observations.some(
        (e) =>
          e.canonicalConnectionId === g.resource_id &&
          e.classification === g.state,
      )
    )
      invalidConnection(
        "Existing allocation backing cannot be erased by inventory recovery.",
      );
  const entryRows: Record<string, unknown>[] = [];
  for (const [ordinal, entry] of observations.entries()) {
    const classification =
      entry.classification === "represented"
        ? "released"
        : entry.classification;
    const used =
      entry.classification === "used"
        ? "1"
        : entry.classification === "unresolved"
          ? entry.knownUsedLowerBound
          : "0";
    const held =
      entry.classification === "held"
        ? "1"
        : entry.classification === "unresolved"
          ? entry.knownHeldLowerBound
          : "0";
    const backing = {
      ...Object.fromEntries(backingFields.map((k) => [k, null])),
      protocol: "mvp-opening-backing-v1",
      kind: "current_inventory",
      resource_version: entry.sourceRevision,
      backing_state: classification,
      backing_quantity: classification === "unresolved" ? null : "1",
      domain_receipt_id:
        entry.classification === "released" ? entry.closureResultId : null,
      reason: entry.classification === "unresolved" ? entry.reason : null,
    };
    const row = {
      header_id: headerId,
      workspace_id: current.workspaceId,
      grant_id: grant.id,
      meter: "publishing.connections",
      entry_ordinal: ordinal,
      source_kind: entry.source,
      source_id: entry.sourceId,
      source_fingerprint: entry.sourceFingerprint,
      resource_kind: "publishing_connection",
      resource_id: entry.canonicalConnectionId,
      classification,
      quantity: classification === "unresolved" ? null : "1",
      known_lower_bound: String(BigInt(used) + BigInt(held)),
      known_used_lower_bound: used,
      known_held_lower_bound: held,
      source_version: entry.sourceRevision,
      backing_provenance: backing,
    };
    const [digest] = await tx.execute(
      sql`SELECT billing_pilot_entry_backing_hash(jsonb_populate_record(NULL::billing_pilot_opening_entries,${JSON.stringify(row)}::jsonb)) AS hash`,
    );
    entryRows.push({ ...row, backing_hash: String(digest.hash) });
  }
  const used = entryRows
      .reduce((n, e) => n + BigInt(String(e.known_used_lower_bound)), BigInt(0))
      .toString(),
    held = entryRows
      .reduce((n, e) => n + BigInt(String(e.known_held_lower_bound)), BigInt(0))
      .toString();
  const unavailable = observations.some(
    (e) => e.classification === "unresolved",
  );
  const totalsState = unavailable ? "unavailable" : "verified",
    reason = unavailable ? "reconciliation_required" : null;
  const entryHash = hash(
    entryRows.map((e) => `${e.entry_ordinal}:${e.backing_hash}`).join("\n"),
  );
  const sourceSummaryHash = hash(
    entryRows
      .map((e) =>
        [e.source_kind, e.source_id, e.source_fingerprint, e.source_version]
          .map((v) => `${Buffer.byteLength(String(v))}:${v}`)
          .join(""),
      )
      .join("\n"),
  );
  const inventoryHash = hash(
    [
      "publishing.connections",
      totalsState,
      unavailable ? "~" : used,
      unavailable ? "~" : held,
      used,
      held,
      reason ?? "~",
      String(entryRows.length),
      entryHash,
      sourceSummaryHash,
    ].join(":"),
  );
  const session = await derivePilotPublishingSessionBinding(current);
  const provenance = {
    protocol: "mvp-current-publishing-connections-v1",
    operation_id: input.operationId,
    disclosure_version: input.disclosureVersion,
    expected_snapshot_sequence: input.expectedSnapshotSequence,
    session_hash: session.hash,
    session_key_id: session.keyId,
    collector_id: source.id,
    collector_source_hash: source.sourceSha256,
    stage_manifests: manifests,
  };
  const auditId = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "billing.pilot.opening_recorded",
    targetType: "pilot_grant",
    targetId: grant.id,
    metadata: { sequence: Number(sequence), opening_id: headerId },
  });
  await tx.execute(
    sql`INSERT INTO billing_pilot_opening_headers(id,workspace_id,grant_id,policy_version,policy_hash,sequence,predecessor_id,cutover_at,captured_at,issuer_actor_id,source_kind,collector_version,collector_source_hash,inventory_hash,provenance,audit_id) VALUES(${headerId}::uuid,${current.workspaceId}::uuid,${grant.id}::uuid,${PILOT_POLICY_VERSION},${grant.policy_hash},${sequence}::bigint,${predecessor.id}::uuid,${new Date(String(predecessor.cutover_at)).toISOString()}::timestamptz,clock_timestamp(),${current.actor.userId}::uuid,'reconciliation',${source.id},${source.sourceSha256},${inventoryHash},${JSON.stringify(provenance)}::jsonb,${auditId}::uuid)`,
  );
  await tx.execute(
    sql`INSERT INTO billing_pilot_opening_meter_snapshots(header_id,workspace_id,grant_id,header_sequence,meter,totals_state,used,held,known_used_lower_bound,known_held_lower_bound,reason,entry_count,entry_hash,collector_version,source_summary_hash) VALUES(${headerId}::uuid,${current.workspaceId}::uuid,${grant.id}::uuid,${sequence}::bigint,'publishing.connections',${totalsState},${unavailable ? null : used}::bigint,${unavailable ? null : held}::bigint,${used}::bigint,${held}::bigint,${reason},${entryRows.length},${entryHash},${source.id},${sourceSummaryHash})`,
  );
  for (const entry of entryRows)
    await tx.execute(
      sql`INSERT INTO billing_pilot_opening_entries SELECT (jsonb_populate_record(NULL::billing_pilot_opening_entries,${JSON.stringify(entry)}::jsonb)).*`,
    );
  for (const [ordinal, entry] of observations.entries()) {
    if (entry.classification !== "used" && entry.classification !== "held")
      continue;
    const prior = await connectionGeneration(
      tx,
      current.workspaceId,
      grant.id,
      entry.canonicalConnectionId,
    );
    if (prior) {
      if (prior.state !== entry.classification) invalidConnection();
      continue;
    }
    const allocationId = randomUUID();
    await tx.execute(
      sql`INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) VALUES(${allocationId}::uuid,${current.workspaceId}::uuid,${grant.id}::uuid,'publishing.connections','publishing','publishing_connection',${entry.canonicalConnectionId}::uuid,1,1)`,
    );
    await tx.execute(
      sql`INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,backing,opening_header_id,opening_entry_ordinal,birth_operation_id,state,quantity,row_version) VALUES(${allocationId}::uuid,1,${current.workspaceId}::uuid,${grant.id}::uuid,'publishing.connections','opening_capacity',${headerId}::uuid,${ordinal},${headerId}::uuid,${entry.classification},1,1)`,
    );
  }
  await tx.execute(
    sql`UPDATE billing_pilot_usage SET totals_state=${totalsState},used=${unavailable ? null : used}::bigint,held=${unavailable ? null : held}::bigint,known_used_lower_bound=${used}::bigint,known_held_lower_bound=${held}::bigint,unavailable_reason=${reason},opening_header_id=${headerId}::uuid,opening_meter_sequence=${sequence}::bigint,version=version+1,updated_at=clock_timestamp() WHERE workspace_id=${current.workspaceId}::uuid AND grant_id=${grant.id}::uuid AND meter='publishing.connections'`,
  );
  return readSummary(tx, current.workspaceId);
}
