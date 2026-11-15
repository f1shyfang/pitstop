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
import { sha256, stableJson } from "../application/operations";
import {
  type RemoteAdvertisingStopReviewBinding,
  remoteAdvertisingPauseConfirmationSchema,
  remoteAdvertisingPauseReviewSchema,
  remoteAdvertisingStopRequestHash,
  remoteAdvertisingStopReviewHash,
} from "../application/remote-stopping";
import { localAdvertisingCampaignIdSchema } from "../application/stopping";
import {
  metaStopReadSequence,
  type VerifiedMetaStopTarget,
  verifiedMetaStopTargetFacts,
} from "./meta-stop-provider";

import {
  type OriginalSnapshot,
  readOriginalAdvertisingDispatchSnapshot,
} from "./remote-stop-observations";

const reviewBoundaries = new WeakMap<
  AdvertisingStopCampaignFacts,
  Readonly<{
    snapshot: OriginalSnapshot;
    checkedAt: string;
    minimumReadSequence: number;
  }>
>();

registerAuditActions("advertising", {
  "remote_stop.reviewed": { targetType: "campaign", metadata: {} },
  "remote_stop.requested": {
    targetType: "campaign",
    metadata: {
      coalesced: { kind: "boolean" },
      superseded: { kind: "boolean" },
    },
  },
});

export type AdvertisingStopCampaignFacts = Readonly<{
  workspaceId: string;
  actorId: string;
  campaignId: string;
  campaignRevision: number;
  intentGeneration: number;
  stopState: string;
  currentStopId: string | null;
  accountId: string;
  accountState: "connected" | "error";
  accountRevision: number;
  connectionId: string;
  connectionRevision: number;
  remoteAccountId: string;
  remoteCampaignId: string;
  credentialRef: string;
}>;
const normalizeAccount = (value: string) => value.replace(/^act_/u, "");

async function lockedCampaignFacts(
  tx: AppTx,
  workspaceId: string,
  actorId: string,
  campaignId: string,
): Promise<AdvertisingStopCampaignFacts> {
  const [parent] = await tx.execute(sql`SELECT c.account_id,a.connection_id
    FROM advertising_campaigns c LEFT JOIN advertising_accounts a ON a.workspace_id=c.workspace_id AND a.id=c.account_id
    WHERE c.workspace_id=${workspaceId}::uuid AND c.id=${campaignId}::uuid`);
  if (!parent) throw notFound();
  if (!parent.account_id || !parent.connection_id)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "No verified remote campaign target is available; use the provider console.",
    );
  await tx.execute(
    sql`SELECT id FROM advertising_connections WHERE workspace_id=${workspaceId}::uuid AND id=${parent.connection_id}::uuid FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT id FROM advertising_accounts WHERE workspace_id=${workspaceId}::uuid AND id=${parent.account_id}::uuid FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT id FROM advertising_campaigns WHERE workspace_id=${workspaceId}::uuid AND id=${campaignId}::uuid FOR UPDATE`,
  );
  const [row] =
    await tx.execute(sql`SELECT c.revision::text,c.intent_generation::text,c.stop_state,c.current_stop_id,
    a.id AS account_id,a.account_revision::text AS account_revision,a.external_account_id,a.state AS account_state,
    n.id AS connection_id,n.connection_revision::text AS connection_revision,n.state AS connection_state,n.revoked_at,n.secret_ref
    FROM advertising_campaigns c JOIN advertising_accounts a ON a.workspace_id=c.workspace_id AND a.id=c.account_id
    JOIN advertising_connections n ON n.workspace_id=a.workspace_id AND n.id=a.connection_id
    WHERE c.workspace_id=${workspaceId}::uuid AND c.id=${campaignId}::uuid`);
  if (!row) throw notFound();
  if (
    [
      row.revision,
      row.intent_generation,
      row.account_revision,
      row.connection_revision,
    ].some(
      (value) =>
        !Number.isSafeInteger(Number(value)) ||
        Number(value) < 1 ||
        Number(value) > 9_000_000_000_000_000,
    )
  )
    throw conflict("Current campaign/account versions are unavailable.");
  if (
    !["connected", "error"].includes(String(row.account_state)) ||
    row.connection_state !== "connected" ||
    row.revoked_at ||
    !row.secret_ref
  )
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Current verified account access is required for remote pause. Local cancellation remains available.",
    );
  const candidates =
    await tx.execute(sql`SELECT s.request,s.request_hash,s.provider_id,r.provider_id AS terminal_provider_id,
      r.outcome AS terminal_outcome,d.request_hash AS original_request_hash
    FROM advertising_operations o JOIN advertising_operation_steps s ON s.workspace_id=o.workspace_id AND s.operation_id=o.id
    LEFT JOIN advertising_dispatch_reservations d ON d.id=s.dispatch_reservation_id AND d.workspace_id=o.workspace_id AND d.campaign_id=o.campaign_id
    LEFT JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id AND r.workspace_id=d.workspace_id AND r.campaign_id=d.campaign_id
    WHERE o.workspace_id=${workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND o.kind='create_paused' AND s.kind='campaign'`);
  const remoteIds = new Set<string>();
  for (const candidate of candidates) {
    const request = candidate.request as Record<string, unknown>;
    const body = request?.body as Record<string, unknown> | undefined;
    if (
      !request ||
      request.kind !== "campaign" ||
      request.localId !== campaignId ||
      request.method !== "POST" ||
      body?.status !== "PAUSED" ||
      request.path !==
        `act_${normalizeAccount(String(row.external_account_id))}/campaigns` ||
      candidate.request_hash !== sha256(stableJson(request))
    )
      continue;
    for (const id of [
      candidate.provider_id,
      candidate.terminal_outcome === "confirmed_response" &&
      candidate.original_request_hash === candidate.request_hash
        ? candidate.terminal_provider_id
        : null,
    ]) {
      if (typeof id === "string" && /^[1-9][0-9]{0,63}$/u.test(id))
        remoteIds.add(id);
    }
  }
  if (remoteIds.size !== 1)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "An unambiguous original remote campaign is required; use the provider console.",
    );
  return Object.freeze({
    workspaceId,
    actorId,
    campaignId,
    campaignRevision: Number(row.revision),
    intentGeneration: Number(row.intent_generation),
    stopState: String(row.stop_state),
    currentStopId: row.current_stop_id ? String(row.current_stop_id) : null,
    accountId: String(row.account_id),
    accountState: row.account_state === "error" ? "error" : "connected",
    accountRevision: Number(row.account_revision),
    connectionId: String(row.connection_id),
    connectionRevision: Number(row.connection_revision),
    remoteAccountId: String(row.external_account_id),
    remoteCampaignId: [...remoteIds][0] as string,
    credentialRef: String(row.secret_ref),
  });
}

/** Setup read uses actual owner authority and returns INTERNAL facts/credential
 * reference only. The route constructs a safe review DTO after provider proof. */
export async function loadRemoteAdvertisingStopForOwnerInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
  raw: unknown,
) {
  const parsed = remoteAdvertisingPauseReviewSchema.safeParse(raw);
  if (
    !parsed.success ||
    !localAdvertisingCampaignIdSchema.safeParse(campaignId).success
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Remote stop review is invalid.",
    );
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const facts = await lockedCampaignFacts(
    tx,
    current.workspaceId,
    current.actor.userId,
    campaignId,
  );
  if (
    facts.campaignRevision !== parsed.data.expectedRevision ||
    facts.intentGeneration !== parsed.data.expectedIntentGeneration
  )
    throw conflict("Campaign changed; reload before reviewing remote pause.");
  const snapshot = await readOriginalAdvertisingDispatchSnapshot(
    tx,
    current.workspaceId,
    campaignId,
  );
  const [boundary] = await tx.execute(
    sql`SELECT clock_timestamp()::text AS at`,
  );
  reviewBoundaries.set(
    facts,
    Object.freeze({
      snapshot,
      checkedAt: String(boundary.at),
      minimumReadSequence: metaStopReadSequence(),
    }),
  );
  return facts;
}

/** Recheck ALL local binding facts after external readback and before persisting
 * a review. A caller-supplied boolean/IDs cannot manufacture the issued proof. */
export async function storeRemoteAdvertisingStopReviewInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  before: AdvertisingStopCampaignFacts,
  target: VerifiedMetaStopTarget,
) {
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const readBoundary = reviewBoundaries.get(before);
  if (!readBoundary)
    throw conflict(
      "The original current-owner review preparation is required.",
    );
  reviewBoundaries.delete(before);
  const facts = await lockedCampaignFacts(
    tx,
    current.workspaceId,
    current.actor.userId,
    before.campaignId,
  );
  if (stableJson(facts) !== stableJson(before))
    throw conflict(
      "Remote stop authority changed during review; reload and review again.",
    );
  const verified = verifiedMetaStopTargetFacts(target);
  if (
    !verified ||
    verified.startedSequence <= readBoundary.minimumReadSequence ||
    normalizeAccount(verified.accountId) !==
      normalizeAccount(facts.remoteAccountId) ||
    verified.campaignId !== facts.remoteCampaignId
  )
    throw conflict("A genuine exact-account/campaign readback is required.");
  const [stamp] = await tx.execute(sql`SELECT clock_timestamp() AS at`),
    now = new Date(String(stamp.at)),
    observedAt = new Date(verified.observedAt);
  if (
    !Number.isFinite(observedAt.getTime()) ||
    observedAt > now ||
    now.getTime() - observedAt.getTime() > 60_000
  )
    throw conflict("Remote campaign readback is stale; review again.");
  const snapshot = await readOriginalAdvertisingDispatchSnapshot(
    tx,
    current.workspaceId,
    before.campaignId,
  );
  const originalsQuiescentAtReview =
    readBoundary.snapshot.quiescent &&
    snapshot.quiescent &&
    snapshot.hash === readBoundary.snapshot.hash;
  const expires = new Date(now.getTime() + 600_000),
    id = randomUUID();
  const binding: RemoteAdvertisingStopReviewBinding = {
    protocol: "advertising-remote-pause-v1",
    workspaceId: facts.workspaceId,
    actorId: facts.actorId,
    campaignId: facts.campaignId,
    campaignRevision: facts.campaignRevision,
    intentGeneration: facts.intentGeneration,
    connectionId: facts.connectionId,
    connectionRevision: facts.connectionRevision,
    accountId: facts.accountId,
    accountRevision: facts.accountRevision,
    provider: "meta",
    remoteAccountId: facts.remoteAccountId,
    remoteCampaignId: facts.remoteCampaignId,
    targetStatus: "PAUSED",
    configuredStatus: verified.configuredStatus,
    dispatchSnapshotHash: snapshot.hash,
    originalsQuiescentAtReview,
    readBoundaryAt: new Date(readBoundary.checkedAt).toISOString(),
    observedAt: observedAt.toISOString(),
    expiresAt: expires.toISOString(),
  };
  const reviewHash = remoteAdvertisingStopReviewHash(binding);
  const audit = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "advertising.remote_stop.reviewed",
    targetType: "campaign",
    targetId: facts.campaignId,
    metadata: {},
  });
  await tx.execute(sql`INSERT INTO advertising_stop_reviews
    (id,workspace_id,campaign_id,actor_id,campaign_revision,intent_generation,connection_id,connection_revision,account_id,account_revision,remote_account_id,remote_campaign_id,review_hash,configured_status,dispatch_snapshot_hash,originals_quiescent_at_review,read_boundary_at,observed_at,expires_at,audit_id,created_at)
    VALUES(${id}::uuid,${facts.workspaceId}::uuid,${facts.campaignId}::uuid,${facts.actorId}::uuid,${facts.campaignRevision}::bigint,${facts.intentGeneration}::bigint,${facts.connectionId}::uuid,${facts.connectionRevision}::bigint,${facts.accountId}::uuid,${facts.accountRevision}::bigint,${facts.remoteAccountId},${facts.remoteCampaignId},${reviewHash},${verified.configuredStatus},${snapshot.hash},${originalsQuiescentAtReview},${readBoundary.checkedAt}::timestamptz,${observedAt.toISOString()}::timestamptz,${expires.toISOString()}::timestamptz,${audit}::uuid,${now.toISOString()}::timestamptz)`);
  return {
    id,
    campaignId: facts.campaignId,
    reviewHash,
    expectedRevision: facts.campaignRevision,
    expectedIntentGeneration: facts.intentGeneration,
    remoteAccountId: facts.remoteAccountId,
    remoteCampaignId: facts.remoteCampaignId,
    targetStatus: "PAUSED" as const,
    configuredStatus: verified.configuredStatus,
    observedAt: verified.observedAt,
    expiresAt: expires.toISOString(),
  };
}

function reviewBinding(
  row: Record<string, unknown>,
): RemoteAdvertisingStopReviewBinding {
  return {
    protocol: "advertising-remote-pause-v1",
    workspaceId: String(row.workspace_id),
    actorId: String(row.actor_id),
    campaignId: String(row.campaign_id),
    campaignRevision: Number(row.campaign_revision),
    intentGeneration: Number(row.intent_generation),
    connectionId: String(row.connection_id),
    connectionRevision: Number(row.connection_revision),
    accountId: String(row.account_id),
    accountRevision: Number(row.account_revision),
    provider: "meta",
    remoteAccountId: String(row.remote_account_id),
    remoteCampaignId: String(row.remote_campaign_id),
    targetStatus: "PAUSED",
    configuredStatus: row.configured_status === "PAUSED" ? "PAUSED" : "ACTIVE",
    dispatchSnapshotHash: String(row.dispatch_snapshot_hash),
    originalsQuiescentAtReview: row.originals_quiescent_at_review === true,
    readBoundaryAt: new Date(String(row.read_boundary_at)).toISOString(),
    observedAt: new Date(String(row.observed_at)).toISOString(),
    expiresAt: new Date(String(row.expires_at)).toISOString(),
  };
}
function recordedCommand(row: Record<string, unknown>, replayed: boolean) {
  return {
    id: String(row.id),
    campaignId: String(row.campaign_id),
    intentGeneration: Number(row.intent_generation),
    recorded: true as const,
    remotePauseConfirmed: false as const,
    deliveryOrSpendStopped: false as const,
    replayed,
  };
}

/** Owner authorization precedes key replay. Credential access is supplied by the
 * actual narrow Publishing facade and is required only for a NEW remote intent,
 * so replay after eligibility/key loss cannot silently initiate another write. */
export async function confirmRemoteAdvertisingStopInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
  raw: unknown,
  validateCurrentCredential: (
    tx: AppTx,
    current: WorkspaceContext,
    credentialRef: string,
  ) => Promise<boolean>,
) {
  const parsed = remoteAdvertisingPauseConfirmationSchema.safeParse(raw);
  if (
    !parsed.success ||
    !localAdvertisingCampaignIdSchema.safeParse(campaignId).success
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Explicit remote-pause confirmation is required.",
    );
  const command = parsed.data;
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const requestHash = remoteAdvertisingStopRequestHash({
    workspaceId: current.workspaceId,
    actorId: current.actor.userId,
    campaignId,
    reviewId: command.reviewId,
    reviewHash: command.reviewHash,
    confirmRemotePause: true,
  });
  const [prior] = await tx.execute(
    sql`SELECT k.request_hash,p.* FROM advertising_stop_requests k JOIN advertising_stop_intents p ON p.workspace_id=k.workspace_id AND p.campaign_id=k.campaign_id AND p.id=k.stop_id WHERE k.workspace_id=${current.workspaceId}::uuid AND k.actor_id=${current.actor.userId}::uuid AND k.request_key=${command.requestKey}`,
  );
  if (prior) {
    if (prior.request_hash !== requestHash || prior.campaign_id !== campaignId)
      throw conflict(
        "This request key belongs to another remote-stop command.",
      );
    return recordedCommand(prior, true);
  }
  const [discovered] = await tx.execute(
    sql`SELECT id FROM advertising_campaigns WHERE workspace_id=${current.workspaceId}::uuid AND id=${campaignId}::uuid`,
  );
  if (!discovered) throw notFound();
  const currentFacts = await lockedCampaignFacts(
    tx,
    current.workspaceId,
    current.actor.userId,
    campaignId,
  );
  const [review] = await tx.execute(
    sql`SELECT * FROM advertising_stop_reviews WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid AND id=${command.reviewId}::uuid FOR UPDATE`,
  );
  if (!review) throw notFound();
  const bound = reviewBinding(review);
  if (
    bound.actorId !== current.actor.userId ||
    command.reviewHash !== review.review_hash ||
    remoteAdvertisingStopReviewHash(bound) !== command.reviewHash
  )
    throw conflict(
      "The remote-stop review does not belong to this owner and exact command.",
    );
  let stop: Record<string, unknown> | undefined;
  // A consumed review can bind another lookup key only to its exact current
  // decision. It never authorizes a second provider write or a new generation.
  if (review.consumed_stop_id) {
    const [consumed] = await tx.execute(
      sql`SELECT p.* FROM advertising_stop_intents p JOIN advertising_campaigns c ON c.workspace_id=p.workspace_id AND c.id=p.campaign_id WHERE p.workspace_id=${current.workspaceId}::uuid AND p.campaign_id=${campaignId}::uuid AND p.id=${review.consumed_stop_id}::uuid AND c.current_stop_id=p.id AND c.intent_generation=p.intent_generation AND p.actor_id=${current.actor.userId}::uuid FOR UPDATE OF p`,
    );
    if (!consumed)
      throw conflict(
        "This stop review belongs to an earlier superseded decision.",
      );
    stop = consumed;
  }
  let coalesced = !!stop,
    superseded = false;
  let facts: AdvertisingStopCampaignFacts | undefined;
  if (!stop) {
    facts = currentFacts;
    const [stamp] = await tx.execute(sql`SELECT clock_timestamp() AS at`),
      now = new Date(String(stamp.at));
    if (
      new Date(bound.expiresAt) <= now ||
      (facts.accountState === "error" &&
        (new Date(bound.observedAt) > now ||
          now.getTime() - Date.parse(bound.observedAt) > 60_000)) ||
      bound.campaignRevision !== facts.campaignRevision ||
      bound.intentGeneration !== facts.intentGeneration ||
      bound.accountId !== facts.accountId ||
      bound.accountRevision !== facts.accountRevision ||
      bound.connectionId !== facts.connectionId ||
      bound.connectionRevision !== facts.connectionRevision ||
      bound.remoteAccountId !== facts.remoteAccountId ||
      bound.remoteCampaignId !== facts.remoteCampaignId
    )
      throw conflict(
        "Remote-stop review expired or its current authority changed; review again.",
      );
    const [existing] = facts.currentStopId
      ? await tx.execute(
          sql`SELECT p.*,r.expires_at AS authorization_expires_at,EXISTS(SELECT 1 FROM advertising_dispatch_reservations d WHERE d.stop_id=p.id) AS has_original_reservation FROM advertising_stop_intents p JOIN advertising_stop_reviews r ON r.workspace_id=p.workspace_id AND r.campaign_id=p.campaign_id AND r.id=p.review_id WHERE p.workspace_id=${facts.workspaceId}::uuid AND p.campaign_id=${campaignId}::uuid AND p.id=${facts.currentStopId}::uuid FOR UPDATE OF p`,
        )
      : [];
    const unresolved =
      existing &&
      [
        "requested",
        "reserved",
        "reconciling",
        "manual_resolution_required",
      ].includes(String(existing.state));
    let repause = false;
    if (
      existing?.has_original_reservation &&
      bound.configuredStatus === "ACTIVE" &&
      bound.originalsQuiescentAtReview
    ) {
      const currentSnapshot = await readOriginalAdvertisingDispatchSnapshot(
        tx,
        current.workspaceId,
        campaignId,
      );
      repause =
        currentSnapshot.quiescent &&
        currentSnapshot.hash === bound.dispatchSnapshotHash;
    }
    if (
      (unresolved ||
        (existing?.state === "configured_paused_observed" &&
          bound.configuredStatus === "PAUSED" &&
          bound.originalsQuiescentAtReview)) &&
      !repause &&
      !(
        existing.state === "requested" &&
        !existing.has_original_reservation &&
        new Date(String(existing.authorization_expires_at)) <= now
      ) &&
      Number(existing.intent_generation) === facts.intentGeneration &&
      existing.actor_id === current.actor.userId &&
      existing.account_id === facts.accountId &&
      Number(existing.account_revision) === facts.accountRevision &&
      existing.connection_id === facts.connectionId &&
      Number(existing.connection_revision) === facts.connectionRevision &&
      existing.remote_account_id === facts.remoteAccountId &&
      existing.remote_campaign_id === facts.remoteCampaignId
    ) {
      stop = existing;
      coalesced = true;
    } else {
      if (!(await validateCurrentCredential(tx, current, facts.credentialRef)))
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          "Current authorized Meta access is unavailable. Local cancellation remains available.",
        );
      const [commitStamp] = await tx.execute(
        sql`SELECT clock_timestamp() AS at`,
      );
      if (
        facts.accountState === "error" &&
        (new Date(bound.observedAt) > new Date(String(commitStamp.at)) ||
          new Date(String(commitStamp.at)).getTime() -
            Date.parse(bound.observedAt) >
            60_000)
      )
        throw conflict(
          "Fresh dedicated Meta stop access expired during credential verification; review again.",
        );
      if (new Date(bound.expiresAt) <= new Date(String(commitStamp.at)))
        throw conflict(
          "Remote-stop review expired during current credential verification; review again.",
        );
      if (
        facts.campaignRevision >= 9_000_000_000_000_000 ||
        facts.intentGeneration >= 9_000_000_000_000_000
      )
        throw conflict("Campaign version cannot advance.");
      superseded = !!unresolved;
      if (unresolved)
        await tx.execute(
          sql`UPDATE advertising_stop_intents SET state='superseded',lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE workspace_id=${facts.workspaceId}::uuid AND id=${existing.id}::uuid`,
        );
      const audit = await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: current.actor.userId,
        actorKind: "user",
        action: "advertising.remote_stop.requested",
        targetType: "campaign",
        targetId: campaignId,
        metadata: { coalesced: false, superseded },
      });
      const [created] =
        await tx.execute(sql`INSERT INTO advertising_stop_intents
        (workspace_id,campaign_id,actor_id,review_id,supersedes_id,expected_revision,expected_intent_generation,revision,intent_generation,connection_id,connection_revision,account_id,account_revision,remote_account_id,remote_campaign_id,audit_id)
        VALUES(${facts.workspaceId}::uuid,${campaignId}::uuid,${current.actor.userId}::uuid,${command.reviewId}::uuid,${facts.currentStopId}::uuid,${facts.campaignRevision}::bigint,${facts.intentGeneration}::bigint,${facts.campaignRevision + 1}::bigint,${facts.intentGeneration + 1}::bigint,${facts.connectionId}::uuid,${facts.connectionRevision}::bigint,${facts.accountId}::uuid,${facts.accountRevision}::bigint,${facts.remoteAccountId},${facts.remoteCampaignId},${audit}::uuid) RETURNING *`);
      stop = created;
      const changed = await tx.execute(
        sql`UPDATE advertising_campaigns SET revision=revision+1,intent_generation=intent_generation+1,current_stop_id=${created.id}::uuid,stop_state='requested',updated_at=clock_timestamp() WHERE workspace_id=${facts.workspaceId}::uuid AND id=${campaignId}::uuid AND revision=${facts.campaignRevision}::bigint AND intent_generation=${facts.intentGeneration}::bigint RETURNING id`,
      );
      if (changed.length !== 1)
        throw conflict("Campaign changed during remote-stop confirmation.");
      await tx.execute(
        sql`SELECT id FROM advertising_reviews WHERE workspace_id=${facts.workspaceId}::uuid AND campaign_id=${campaignId}::uuid ORDER BY id FOR UPDATE`,
      );
      await tx.execute(
        sql`SELECT id FROM advertising_operations WHERE workspace_id=${facts.workspaceId}::uuid AND campaign_id=${campaignId}::uuid ORDER BY id FOR UPDATE`,
      );
      await tx.execute(
        sql`SELECT s.id FROM advertising_operation_steps s JOIN advertising_operations o ON o.workspace_id=s.workspace_id AND o.id=s.operation_id WHERE o.workspace_id=${facts.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid ORDER BY o.id,s.ordinal FOR UPDATE OF s`,
      );
      await tx.execute(
        sql`UPDATE advertising_reviews SET invalidated_at=clock_timestamp() WHERE workspace_id=${facts.workspaceId}::uuid AND campaign_id=${campaignId}::uuid AND consumed_at IS NULL AND invalidated_at IS NULL`,
      );
      await tx.execute(
        sql`UPDATE advertising_operations o SET state=CASE WHEN dispatch_started_at IS NULL AND NOT EXISTS(SELECT 1 FROM advertising_operation_steps s WHERE s.workspace_id=o.workspace_id AND s.operation_id=o.id AND s.state IN ('dispatching','confirmed','unknown')) THEN 'rejected' ELSE 'manual_resolution_required' END,lease_owner=NULL,lease_expires_at=NULL,next_reconcile_at=NULL,safe_error='Explicit remote-stop intent superseded further local execution; remote effects remain unresolved.',outcome=coalesce(o.outcome,'{}'::jsonb)||jsonb_build_object('remoteStopId',${created.id}::text),updated_at=clock_timestamp() WHERE workspace_id=${facts.workspaceId}::uuid AND campaign_id=${campaignId}::uuid AND state IN ('queued','running','reconciliation_required')`,
      );
      // This audit is also the immutable request binding's genuine command audit.
      await tx.execute(
        sql`INSERT INTO advertising_stop_requests(workspace_id,campaign_id,actor_id,request_key,request_hash,stop_id,audit_id) VALUES(${facts.workspaceId}::uuid,${campaignId}::uuid,${current.actor.userId}::uuid,${command.requestKey},${requestHash},${created.id}::uuid,${audit}::uuid)`,
      );
    }
    if (!stop) throw conflict("Remote-stop decision is unavailable.");
    const consumed = await tx.execute(
      sql`UPDATE advertising_stop_reviews SET consumed_stop_id=${stop.id}::uuid,consumed_at=clock_timestamp() WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid AND id=${command.reviewId}::uuid AND consumed_stop_id IS NULL AND expires_at>clock_timestamp() RETURNING id`,
    );
    if (consumed.length !== 1)
      throw conflict(
        "Remote-stop review expired or was consumed before commit.",
      );
  }
  if (coalesced) {
    const audit = await appendAuditReturningId(tx, {
      workspaceId: current.workspaceId,
      actorUserId: current.actor.userId,
      actorKind: "user",
      action: "advertising.remote_stop.requested",
      targetType: "campaign",
      targetId: campaignId,
      metadata: { coalesced: true, superseded: false },
    });
    await tx.execute(
      sql`INSERT INTO advertising_stop_requests(workspace_id,campaign_id,actor_id,request_key,request_hash,stop_id,audit_id) VALUES(${current.workspaceId}::uuid,${campaignId}::uuid,${current.actor.userId}::uuid,${command.requestKey},${requestHash},${stop.id}::uuid,${audit}::uuid)`,
    );
  }
  return recordedCommand(stop, false);
}

/** The worker's workspace/initiator comes from this stored command, never a
 * caller-provided tenant envelope. Global purpose is checked before lookup. */
export async function remoteStopJobInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  stopId: string,
) {
  assertServiceCapability(capability, "advertising.jobs.run");
  const [row] = await tx.execute(
    sql`SELECT id,workspace_id,campaign_id,actor_id FROM advertising_stop_intents WHERE id=${stopId}::uuid`,
  );
  return row
    ? {
        stopId: String(row.id),
        workspaceId: String(row.workspace_id),
        campaignId: String(row.campaign_id),
        initiatorUserId: String(row.actor_id),
      }
    : null;
}

/** An existing reservation always makes this a GET-only claim. Unknown or
 * expired PAUSED transport is NEVER turned into another provider write. */
export async function claimRemoteAdvertisingStopInTransaction(
  tx: AppTx,
  context: ServiceWorkspaceContext,
  input: {
    stopId: string;
    workerId: string;
    leaseMs: number;
    readOnly?: boolean;
  },
) {
  assertServiceCapability(context.service, "advertising.jobs.run");
  if (
    !Number.isSafeInteger(input.leaseMs) ||
    input.leaseMs < 1 ||
    input.leaseMs > 60_000 ||
    !/^[!-~]{1,128}$/u.test(input.workerId)
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "The bounded stop lease is invalid.",
    );
  const current = await requireServiceWorkspaceInTransaction(
    tx,
    context.service,
    {
      workspaceId: context.workspaceId,
      initiatorUserId: context.initiatorUserId,
    },
    "owner",
  );
  const [reference] = await tx.execute(
    sql`SELECT campaign_id FROM advertising_stop_intents WHERE workspace_id=${current.workspaceId}::uuid AND id=${input.stopId}::uuid`,
  );
  if (!reference) throw notFound();
  const facts = await lockedCampaignFacts(
    tx,
    current.workspaceId,
    current.initiatorUserId,
    String(reference.campaign_id),
  );
  const [stop] =
    await tx.execute(sql`SELECT p.*,r.expires_at AS authorization_expires_at,EXISTS(SELECT 1 FROM advertising_dispatch_reservations d WHERE d.stop_id=p.id) AS has_original_reservation
    FROM advertising_stop_intents p JOIN advertising_stop_reviews r ON r.workspace_id=p.workspace_id AND r.campaign_id=p.campaign_id AND r.id=p.review_id
    WHERE p.workspace_id=${current.workspaceId}::uuid AND p.campaign_id=${facts.campaignId}::uuid AND p.id=${input.stopId}::uuid FOR UPDATE OF p`);
  const [stamp] = await tx.execute(sql`SELECT clock_timestamp() AS at`),
    now = new Date(String(stamp.at));
  if (
    !stop ||
    facts.currentStopId !== stop.id ||
    facts.intentGeneration !== Number(stop.intent_generation) ||
    stop.state === "superseded"
  )
    return null;
  if (stop.lease_owner && new Date(String(stop.lease_expires_at)) > now)
    return null;
  if (Number(stop.fence) >= 9_000_000_000_000_000)
    throw conflict("Stop fence cannot advance.");
  const mayDispatch =
    !input.readOnly &&
    stop.state === "requested" &&
    !stop.has_original_reservation &&
    stop.actor_id === current.initiatorUserId &&
    new Date(String(stop.authorization_expires_at)) > now &&
    stop.account_id === facts.accountId &&
    Number(stop.account_revision) === facts.accountRevision &&
    stop.connection_id === facts.connectionId &&
    Number(stop.connection_revision) === facts.connectionRevision &&
    stop.remote_account_id === facts.remoteAccountId &&
    stop.remote_campaign_id === facts.remoteCampaignId;
  const [claimed] = await tx.execute(
    sql`UPDATE advertising_stop_intents SET fence=fence+1,lease_owner=${input.workerId},lease_expires_at=clock_timestamp()+${input.leaseMs}*interval '1 millisecond',updated_at=clock_timestamp() WHERE workspace_id=${current.workspaceId}::uuid AND id=${input.stopId}::uuid RETURNING *`,
  );
  return {
    id: String(claimed.id),
    workspaceId: current.workspaceId,
    campaignId: facts.campaignId,
    initiatorUserId: current.initiatorUserId,
    intentGeneration: Number(claimed.intent_generation),
    fence: Number(claimed.fence),
    mode: mayDispatch ? ("pause" as const) : ("read" as const),
    remoteAccountId: facts.remoteAccountId,
    remoteCampaignId: facts.remoteCampaignId,
    credentialRef: facts.credentialRef,
    workerId: input.workerId,
  };
}

/** Owner reconciliation grants only a bounded GET lease. It cannot create a
 * pause reservation, change intent generation, or refresh write consent. */
export async function claimRemoteAdvertisingStopOwnerReadInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
  workerId: string,
) {
  if (
    !localAdvertisingCampaignIdSchema.safeParse(campaignId).success ||
    !/^[!-~]{1,128}$/u.test(workerId)
  )
    throw new IdentityError("VALIDATION_ERROR", "The stop read is invalid.");
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const facts = await lockedCampaignFacts(
    tx,
    current.workspaceId,
    current.actor.userId,
    campaignId,
  );
  if (!facts.currentStopId) throw notFound();
  const [stop] = await tx.execute(
    sql`SELECT p.*,(p.lease_owner IS NOT NULL AND p.lease_expires_at>clock_timestamp()) AS busy FROM advertising_stop_intents p WHERE p.workspace_id=${current.workspaceId}::uuid AND p.campaign_id=${campaignId}::uuid AND p.id=${facts.currentStopId}::uuid FOR UPDATE`,
  );
  if (
    !stop ||
    stop.state === "superseded" ||
    Number(stop.intent_generation) !== facts.intentGeneration
  )
    throw notFound();
  if (stop.busy) return null;
  if (Number(stop.fence) >= 9_000_000_000_000_000)
    throw conflict("Stop fence cannot advance.");
  const [claimed] = await tx.execute(
    sql`UPDATE advertising_stop_intents SET fence=fence+1,lease_owner=${workerId},lease_expires_at=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp() WHERE id=${stop.id}::uuid AND workspace_id=${current.workspaceId}::uuid RETURNING fence::text`,
  );
  return {
    stopId: String(stop.id),
    workerId,
    fence: Number(claimed.fence),
    remoteAccountId: facts.remoteAccountId,
    remoteCampaignId: facts.remoteCampaignId,
    credentialRef: facts.credentialRef,
  };
}
