import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { workspaceId as toWorkspaceId } from "@/modules/identity/domain/ids";
import { sha256, stableJson } from "../application/operations";
import type { RemoteAdvertisingStopView } from "../application/remote-stopping";
import { localAdvertisingCampaignIdSchema } from "../application/stopping";
import {
  metaStopReadSequence,
  type VerifiedMetaStopTarget,
  verifiedMetaStopTargetFacts,
} from "./meta-stop-provider";

registerAuditActions("advertising", {
  "remote_stop.observed": {
    targetType: "campaign",
    metadata: {
      stop_id: { kind: "uuid" },
      observation_id: { kind: "uuid" },
      authoritative: { kind: "boolean" },
      originals_quiescent: { kind: "boolean" },
    },
  },
});

export type OriginalSnapshot = Readonly<{
  hash: string;
  quiescent: boolean;
  possibleWrites: number;
  unprovenWrites: number;
}>;
/** Original completion is proved by the exact immutable reservation, its exact
 * original terminal receipt and actual system audit tuple. A mutable step state,
 * expired lease, abort or a later lookup cannot replace any missing proof. */
export async function readOriginalAdvertisingDispatchSnapshot(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
): Promise<OriginalSnapshot> {
  const operationRows =
    await tx.execute(sql`SELECT o.id AS operation_id,o.intent_generation::text AS operation_generation,
    s.id AS step_id,s.ordinal,s.request_hash,s.dispatch_reservation_id,
    d.id AS reservation_id,d.source_kind,d.operation_id AS reserved_operation_id,d.step_ordinal,
    d.intent_generation::text AS reserved_generation,d.fence::text AS original_fence,d.request_hash AS reserved_request_hash,d.created_at::text AS created_at,
    r.id AS receipt_id,r.outcome,r.recorded_at::text AS recorded_at,
    (r.recorded_at>=d.created_at AND r.recorded_at<=clock_timestamp()) AS receipt_time_valid,
    (a.workspace_id=o.workspace_id AND a.actor_kind='system' AND a.actor_user_id IS NULL
      AND a.action='advertising.dispatch.original_response' AND a.target_type='campaign' AND a.target_id=o.campaign_id::text
      AND a.metadata->>'reservation_id'=d.id::text AND a.metadata->>'outcome'=r.outcome) AS audit_valid
    FROM advertising_operations o LEFT JOIN advertising_operation_steps s ON s.workspace_id=o.workspace_id AND s.operation_id=o.id
    LEFT JOIN advertising_dispatch_reservations d ON d.id=s.dispatch_reservation_id AND d.workspace_id=o.workspace_id AND d.campaign_id=o.campaign_id
    LEFT JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id AND r.workspace_id=d.workspace_id AND r.campaign_id=d.campaign_id
    LEFT JOIN identity_audit_events a ON a.id=r.audit_id
    WHERE o.workspace_id=${workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND
      (s.dispatched_at IS NOT NULL OR s.state IN ('dispatching','confirmed','unknown') OR d.id IS NOT NULL
       OR ((o.dispatch_started_at IS NOT NULL OR o.state IN ('accepted','reconciliation_required','manual_resolution_required'))
         AND NOT EXISTS(SELECT 1 FROM advertising_operation_steps marked WHERE marked.workspace_id=o.workspace_id AND marked.operation_id=o.id AND (marked.dispatched_at IS NOT NULL OR marked.state IN ('dispatching','confirmed','unknown') OR marked.dispatch_reservation_id IS NOT NULL))))
    ORDER BY o.id,s.ordinal,s.id`);
  const pauseRows =
    await tx.execute(sql`SELECT p.id AS stop_id,p.intent_generation::text AS operation_generation,p.remote_account_id,p.remote_campaign_id,
    d.id AS reservation_id,d.source_kind,d.stop_id AS reserved_stop_id,d.intent_generation::text AS reserved_generation,d.fence::text AS original_fence,d.request_hash AS reserved_request_hash,d.created_at::text AS created_at,
    r.id AS receipt_id,r.outcome,r.recorded_at::text AS recorded_at,r.provider_id,
    (r.recorded_at>=d.created_at AND r.recorded_at<=clock_timestamp()) AS receipt_time_valid,
    (a.workspace_id=p.workspace_id AND a.actor_kind='system' AND a.actor_user_id IS NULL AND a.action='advertising.dispatch.original_response' AND a.target_type='campaign' AND a.target_id=p.campaign_id::text
      AND a.metadata->>'reservation_id'=d.id::text AND a.metadata->>'outcome'=r.outcome) AS audit_valid
    FROM advertising_dispatch_reservations d JOIN advertising_stop_intents p ON p.workspace_id=d.workspace_id AND p.campaign_id=d.campaign_id AND p.id=d.stop_id
    LEFT JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id AND r.workspace_id=d.workspace_id AND r.campaign_id=d.campaign_id
    LEFT JOIN identity_audit_events a ON a.id=r.audit_id
    WHERE d.workspace_id=${workspaceId}::uuid AND d.campaign_id=${campaignId}::uuid AND d.source_kind='pause' ORDER BY d.id`);
  const rows = [...operationRows, ...pauseRows];
  let unprovenWrites = 0;
  for (const row of rows) {
    let originalValid = false;
    if (row.source_kind === "operation")
      originalValid =
        !!row.step_id &&
        row.reserved_operation_id === row.operation_id &&
        row.step_ordinal === row.ordinal &&
        String(row.reserved_generation) === String(row.operation_generation) &&
        row.reserved_request_hash === row.request_hash;
    if (row.source_kind === "pause")
      originalValid =
        row.reserved_stop_id === row.stop_id &&
        String(row.reserved_generation) === String(row.operation_generation) &&
        row.reserved_request_hash ===
          sha256(
            stableJson({
              protocol: "advertising-status-pause-v1",
              accountId: String(row.remote_account_id),
              campaignId: String(row.remote_campaign_id),
              status: "PAUSED",
            }),
          ) &&
        (row.outcome !== "confirmed_response" ||
          row.provider_id === row.remote_campaign_id);
    if (
      !row.reservation_id ||
      !originalValid ||
      !row.receipt_id ||
      (row.outcome !== "confirmed_response" &&
        row.outcome !== "definitive_no_effect") ||
      row.audit_valid !== true ||
      row.receipt_time_valid !== true
    )
      unprovenWrites++;
  }
  return Object.freeze({
    hash: sha256(stableJson(rows)),
    quiescent: unprovenWrites === 0,
    possibleWrites: rows.length,
    unprovenWrites,
  });
}

type ObservationBoundary = Readonly<{
  authority: "owner" | "service";
  workspaceId: string;
  campaignId: string;
  stopId: string;
  actorId: string;
  intentGeneration: number;
  fence: number;
  workerId: string;
  remoteAccountId: string;
  remoteCampaignId: string;
  checkedAt: string;
  minimumReadSequence: number;
  snapshot: OriginalSnapshot;
}>;
const observationTag: unique symbol = Symbol("advertising-stop-observation");
export type AdvertisingStopObservationTicket = Readonly<{
  [observationTag]: true;
}>;
const observations = new WeakMap<
  AdvertisingStopObservationTicket,
  ObservationBoundary
>();

/** Issued AFTER all relevant original facts/current stop locks, before the GET.
 * Request-start sequence prevents an older, delayed PAUSED read response from
 * being promoted merely because it finishes after original ACTIVE completion. */
export async function beginRemoteStopObservationInTransaction(
  tx: AppTx,
  context: ServiceWorkspaceContext,
  input: { stopId: string; workerId: string; fence: number },
) {
  assertServiceCapability(context.service, "advertising.jobs.run");
  const current = await requireServiceWorkspaceInTransaction(
    tx,
    context.service,
    {
      workspaceId: context.workspaceId,
      initiatorUserId: context.initiatorUserId,
    },
    "owner",
  );
  return issueStopObservationInTransaction(
    tx,
    current.workspaceId,
    current.initiatorUserId,
    "service",
    input,
  );
}
export async function beginRemoteStopOwnerObservationInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  input: { stopId: string; workerId: string; fence: number },
) {
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  return issueStopObservationInTransaction(
    tx,
    current.workspaceId,
    current.actor.userId,
    "owner",
    input,
  );
}
async function issueStopObservationInTransaction(
  tx: AppTx,
  workspaceId: string,
  actorId: string,
  authority: "owner" | "service",
  input: { stopId: string; workerId: string; fence: number },
) {
  const [row] =
    await tx.execute(sql`SELECT p.* FROM advertising_stop_intents p JOIN advertising_campaigns c ON c.workspace_id=p.workspace_id AND c.id=p.campaign_id
    WHERE p.workspace_id=${workspaceId}::uuid AND p.id=${input.stopId}::uuid
      AND c.current_stop_id=p.id AND c.intent_generation=p.intent_generation AND p.state<>'superseded'
      AND p.fence=${input.fence}::bigint AND p.lease_owner=${input.workerId} AND p.lease_expires_at>clock_timestamp() FOR UPDATE OF p,c`);
  if (!row)
    throw conflict("The exact live remote-stop read lease is required.");
  const snapshot = await readOriginalAdvertisingDispatchSnapshot(
    tx,
    workspaceId,
    String(row.campaign_id),
  );
  const [stamp] = await tx.execute(sql`SELECT clock_timestamp()::text AS at`);
  const ticket: AdvertisingStopObservationTicket = Object.freeze({
    [observationTag]: true as const,
  });
  observations.set(
    ticket,
    Object.freeze({
      authority,
      workspaceId,
      campaignId: String(row.campaign_id),
      stopId: String(row.id),
      actorId: actorId,
      intentGeneration: Number(row.intent_generation),
      fence: input.fence,
      workerId: input.workerId,
      remoteAccountId: String(row.remote_account_id),
      remoteCampaignId: String(row.remote_campaign_id),
      checkedAt: String(stamp.at),
      minimumReadSequence: metaStopReadSequence(),
      snapshot,
    }),
  );
  return ticket;
}

/** Appends only this already-issued read's evidence if role/fence expires in
 * flight. Positive current authority is rechecked from the actual DB clock and
 * current owner; this function never loads credentials or initiates transport. */
export async function retainRemoteStopObservationInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  ticket: AdvertisingStopObservationTicket,
  target: VerifiedMetaStopTarget | null,
) {
  assertServiceCapability(capability, "advertising.jobs.run");
  if (observations.get(ticket)?.authority !== "service")
    throw new IdentityError(
      "FORBIDDEN",
      "The original service observation is required.",
    );
  return retainStopObservation(tx, ticket, target);
}
export async function retainRemoteStopOwnerObservationInTransaction(
  tx: AppTx,
  ticket: AdvertisingStopObservationTicket,
  target: VerifiedMetaStopTarget | null,
) {
  if (observations.get(ticket)?.authority !== "owner")
    throw new IdentityError(
      "FORBIDDEN",
      "The original owner observation is required.",
    );
  return retainStopObservation(tx, ticket, target);
}
async function retainStopObservation(
  tx: AppTx,
  ticket: AdvertisingStopObservationTicket,
  target: VerifiedMetaStopTarget | null,
) {
  const boundary = observations.get(ticket);
  if (!boundary || ticket[observationTag] !== true)
    throw new IdentityError(
      "FORBIDDEN",
      "The original stop observation is required.",
    );
  // One ticket records at most one read response, including failures/late data.
  observations.delete(ticket);
  const verified = target ? verifiedMetaStopTargetFacts(target) : null;
  if (
    target &&
    (!verified ||
      verified.startedSequence <= boundary.minimumReadSequence ||
      verified.campaignId !== boundary.remoteCampaignId ||
      verified.accountId.replace(/^act_/u, "") !==
        boundary.remoteAccountId.replace(/^act_/u, ""))
  )
    throw conflict(
      "A subsequent exact-target read is required after the original-dispatch boundary.",
    );
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${boundary.workspaceId}::uuid FOR UPDATE`,
  );
  const [row] =
    await tx.execute(sql`SELECT p.id,p.campaign_id,p.intent_generation::text,
      (c.current_stop_id=p.id AND c.intent_generation=p.intent_generation AND p.state<>'superseded'
       AND p.fence=${boundary.fence}::bigint AND p.lease_owner=${boundary.workerId} AND p.lease_expires_at>clock_timestamp()
       AND w.owner_user_id=${boundary.actorId}::uuid AND m.user_id IS NOT NULL) AS live
    FROM advertising_stop_intents p JOIN advertising_campaigns c ON c.workspace_id=p.workspace_id AND c.id=p.campaign_id
    JOIN identity_workspaces w ON w.id=p.workspace_id LEFT JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=${boundary.actorId}::uuid
    WHERE p.workspace_id=${boundary.workspaceId}::uuid AND p.campaign_id=${boundary.campaignId}::uuid AND p.id=${boundary.stopId}::uuid FOR UPDATE OF p,c`);
  if (!row || Number(row.intent_generation) !== boundary.intentGeneration)
    throw conflict("Original stop observation binding changed.");
  const snapshot = await readOriginalAdvertisingDispatchSnapshot(
    tx,
    boundary.workspaceId,
    boundary.campaignId,
  );
  const authoritative = row.live === true;
  const quiescent =
    authoritative &&
    !!verified &&
    boundary.snapshot.quiescent &&
    snapshot.quiescent &&
    boundary.snapshot.hash === snapshot.hash;
  const id = randomUUID();
  const audit = await appendAuditReturningId(tx, {
    workspaceId: toWorkspaceId(boundary.workspaceId),
    actorUserId: null,
    actorKind: "system",
    action: "advertising.remote_stop.observed",
    targetType: "campaign",
    targetId: boundary.campaignId,
    metadata: {
      stop_id: boundary.stopId,
      observation_id: id,
      authoritative,
      originals_quiescent: quiescent,
    },
  });
  await tx.execute(sql`INSERT INTO advertising_stop_observations
    (id,workspace_id,campaign_id,stop_id,remote_account_id,remote_campaign_id,configured_status,provider_observed_at,fence,read_started_at,authoritative,dispatch_snapshot_hash,audit_id,original_dispatches_quiescent,quiescence_checked_at,observed_at)
    VALUES(${id}::uuid,${boundary.workspaceId}::uuid,${boundary.campaignId}::uuid,${boundary.stopId}::uuid,${boundary.remoteAccountId},${boundary.remoteCampaignId},${verified?.configuredStatus ?? null},${verified?.observedAt ?? null}::timestamptz,${boundary.fence}::bigint,${boundary.checkedAt}::timestamptz,${authoritative},${snapshot.hash},${audit}::uuid,${quiescent},${quiescent ? boundary.checkedAt : null}::timestamptz,clock_timestamp())`);
  const [timing] = await tx.execute(
    sql`SELECT (${verified?.observedAt ?? null}::timestamptz<=clock_timestamp() AND ${verified?.observedAt ?? null}::timestamptz>=clock_timestamp()-interval '60 seconds') AS fresh`,
  );
  const freshRead = timing.fresh === true;
  let state = "manual_resolution_required";
  if (quiescent && freshRead && verified?.configuredStatus === "PAUSED")
    state = "configured_paused_observed";
  if (authoritative) {
    const updated =
      await tx.execute(sql`UPDATE advertising_stop_intents SET state=${state},lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
      WHERE workspace_id=${boundary.workspaceId}::uuid AND id=${boundary.stopId}::uuid AND fence=${boundary.fence}::bigint
        AND lease_owner=${boundary.workerId} AND lease_expires_at>clock_timestamp() RETURNING id`);
    if (updated.length !== 1)
      throw conflict(
        "Read lease expired before evidence could commit; no finality was established.",
      );
    await tx.execute(
      sql`UPDATE advertising_campaigns SET stop_state=${state},updated_at=clock_timestamp() WHERE workspace_id=${boundary.workspaceId}::uuid AND id=${boundary.campaignId}::uuid AND current_stop_id=${boundary.stopId}::uuid AND intent_generation=${boundary.intentGeneration}::bigint`,
    );
  }
  return {
    id,
    authoritative,
    originalDispatchesQuiescent: quiescent,
    remotePauseConfirmed:
      authoritative &&
      quiescent &&
      freshRead &&
      verified?.configuredStatus === "PAUSED",
    deliveryOrSpendStopped: false as const,
  };
}

/** Public current truth is rederived from the receipt set AND its exact system
 * audit. Cached operational state or an arbitrary PAUSED observation is not a
 * completion certificate. Failed reads preserve last observed status as history. */
export async function getRemoteAdvertisingStopForOwnerInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
): Promise<RemoteAdvertisingStopView | null> {
  if (!localAdvertisingCampaignIdSchema.safeParse(campaignId).success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Campaign identifier is invalid.",
    );
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const [row] = await tx.execute(
    sql`SELECT p.*,c.id AS local_campaign_id,c.current_stop_id,c.intent_generation::text AS current_generation FROM advertising_campaigns c LEFT JOIN advertising_stop_intents p ON p.workspace_id=c.workspace_id AND p.campaign_id=c.id AND p.id=c.current_stop_id WHERE c.workspace_id=${current.workspaceId}::uuid AND c.id=${campaignId}::uuid`,
  );
  if (!row) throw notFound();
  if (!row.id) return null;
  const [latest] =
    await tx.execute(sql`SELECT o.* FROM advertising_stop_observations o JOIN identity_audit_events a ON a.id=o.audit_id
    WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND o.stop_id=${row.id}::uuid AND o.authoritative
      AND a.workspace_id=o.workspace_id AND a.actor_kind='system' AND a.actor_user_id IS NULL
      AND a.action='advertising.remote_stop.observed' AND a.target_type='campaign' AND a.target_id=o.campaign_id::text
      AND a.metadata->>'stop_id'=o.stop_id::text AND a.metadata->>'observation_id'=o.id::text
      AND (a.metadata->'authoritative')=to_jsonb(o.authoritative) AND (a.metadata->'originals_quiescent')=to_jsonb(o.original_dispatches_quiescent)
    ORDER BY o.read_started_at DESC,o.recorded_at DESC,o.id DESC LIMIT 1`);
  const [positive] =
    await tx.execute(sql`SELECT o.* FROM advertising_stop_observations o JOIN identity_audit_events a ON a.id=o.audit_id
    WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND o.stop_id=${row.id}::uuid AND o.authoritative AND o.configured_status IS NOT NULL
      AND a.workspace_id=o.workspace_id AND a.actor_kind='system' AND a.actor_user_id IS NULL AND a.action='advertising.remote_stop.observed'
      AND a.target_type='campaign' AND a.target_id=o.campaign_id::text AND a.metadata->>'observation_id'=o.id::text
      AND a.metadata->>'stop_id'=o.stop_id::text AND (a.metadata->'authoritative')=to_jsonb(o.authoritative)
      AND (a.metadata->'originals_quiescent')=to_jsonb(o.original_dispatches_quiescent)
    ORDER BY o.read_started_at DESC,o.recorded_at DESC,o.id DESC LIMIT 1`);
  const snapshot = await readOriginalAdvertisingDispatchSnapshot(
    tx,
    current.workspaceId,
    campaignId,
  );
  const [stamp] = await tx.execute(sql`SELECT clock_timestamp() AS at`),
    now = new Date(String(stamp.at));
  const currentIntent =
    row.current_stop_id === row.id &&
    String(row.current_generation) === String(row.intent_generation);
  const fresh =
    !!latest &&
    !!latest.provider_observed_at &&
    now.getTime() - new Date(String(latest.provider_observed_at)).getTime() <=
      60_000 &&
    new Date(String(latest.provider_observed_at)) <= now;
  const quiescent =
    currentIntent &&
    !!latest &&
    latest.original_dispatches_quiescent === true &&
    latest.dispatch_snapshot_hash === snapshot.hash &&
    snapshot.quiescent;
  const originalsCurrentlyQuiescent = currentIntent && snapshot.quiescent;
  const confirmed = quiescent && fresh && latest.configured_status === "PAUSED";
  const state: RemoteAdvertisingStopView["state"] = !currentIntent
    ? "superseded"
    : confirmed
      ? "configured_paused_observed"
      : row.state === "requested"
        ? "requested"
        : row.state === "reserved"
          ? "reserved"
          : "manual_resolution_required";
  return {
    id: String(row.id),
    campaignId,
    intentGeneration: Number(row.intent_generation),
    state,
    remoteCampaignId: String(row.remote_campaign_id),
    configuredStatus:
      positive?.configured_status === "PAUSED" ||
      positive?.configured_status === "ACTIVE"
        ? positive.configured_status
        : null,
    configuredStatusObservedAt: positive
      ? new Date(String(positive.provider_observed_at)).toISOString()
      : null,
    originalDispatchesQuiescent: originalsCurrentlyQuiescent,
    remotePauseConfirmed: confirmed,
    deliveryOrSpendStopped: false,
    manualResolutionRequired:
      !confirmed && state !== "requested" && state !== "reserved",
    lastCheckedAt: latest
      ? new Date(String(latest.observed_at)).toISOString()
      : null,
  };
}
