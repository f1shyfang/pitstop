import "server-only";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { conflict, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { workspaceId } from "@/modules/identity/domain/ids";
import { recordAdvertisingAudit } from "../application/audit";
import {
  confirmOperation,
  canonicalSnapshot,
  createReviewState,
  operationRequestHash,
  sha256,
  snapshotHash,
  stableJson,
  validatePreparedSteps,
  type OperationKind,
} from "../application/operations";
import type { CampaignSnapshot } from "../domain/advertising";
import type { ProviderDispatchStep } from "../domain/provider";
import {
  advertisingAccounts,
  advertisingAdSets,
  advertisingAds,
  advertisingCampaigns,
  advertisingConnections,
  advertisingOperationSteps,
  advertisingOperations,
  advertisingAuditEvents,
  advertisingReviews,
} from "./schema";

async function lockOperationParents(tx: AppTx, workspace: string, operationId: string) {
  const [ref] = await tx.select({ campaignId: advertisingOperations.campaignId, accountId: advertisingCampaigns.accountId, connectionId: advertisingAccounts.connectionId })
    .from(advertisingOperations)
    .innerJoin(advertisingCampaigns, and(eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId), eq(advertisingCampaigns.id, advertisingOperations.campaignId)))
    .innerJoin(advertisingAccounts, and(eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId), eq(advertisingAccounts.id, advertisingCampaigns.accountId)))
    .where(and(eq(advertisingOperations.workspaceId, workspace), eq(advertisingOperations.id, operationId))).limit(1);
  if (!ref) throw notFound();
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${workspace} and id = ${ref.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${workspace} and id = ${ref.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${workspace} and id = ${ref.campaignId} for update`);
  await tx.execute(sql`select id from advertising_operations where workspace_id = ${workspace} and id = ${operationId} for update`);
  return ref;
}

/**
 * Create a 10 minute immutable review after external preflight has completed.
 * The caller must be inside withWorkspaceMutation (which locks the workspace
 * row before this function). This function re-locks and re-reads every local
 * prerequisite so the preflight snapshot cannot race a local edit.
 */
export async function createAdvertisingReview(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    campaignId: string;
    id: string;
    snapshot: CampaignSnapshot;
    dependencyVersions: Record<string, unknown>;
    connectionRevision: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const [discovered] = await tx
    .select({ accountId: advertisingCampaigns.accountId })
    .from(advertisingCampaigns)
    .where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, input.campaignId)))
    .limit(1);
  if (!discovered) throw notFound();
  const account = discovered.accountId
    ? (await tx.select({ connectionId: advertisingAccounts.connectionId }).from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, discovered.accountId))).limit(1))[0]
    : undefined;
  if (!discovered.accountId || !account) throw conflict("A verified ad account is required for review.");
  // Global lock order: workspace (caller), connection, account, campaign, review.
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${account.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${discovered.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${input.campaignId} for update`);
  const [campaign] = await tx.select().from(advertisingCampaigns).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, input.campaignId))).limit(1);
  const [lockedAccount] = await tx.select().from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, discovered.accountId))).limit(1);
  const [connection] = await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, account.connectionId))).limit(1);
  if (!campaign || !lockedAccount || !connection) throw notFound();
  if (campaign.lifecycle !== "draft" || campaign.revision !== input.snapshot.campaign.revision || campaign.accountId !== input.snapshot.account.id || campaign.accountId !== lockedAccount.id || lockedAccount.state !== "connected" || connection.state !== "connected" || connection.revision !== input.connectionRevision || lockedAccount.revision !== input.snapshot.account.revision)
    throw conflict("Campaign, account or connection changed; review the campaign again.");
  const [existingReviews, adSets, ads] = await Promise.all([
    tx.select().from(advertisingReviews).where(and(eq(advertisingReviews.workspaceId, input.workspaceId), eq(advertisingReviews.campaignId, input.campaignId), isNull(advertisingReviews.consumedAt), isNull(advertisingReviews.invalidatedAt))),
    tx.select().from(advertisingAdSets).where(and(eq(advertisingAdSets.workspaceId, input.workspaceId), eq(advertisingAdSets.campaignId, input.campaignId))).orderBy(asc(advertisingAdSets.id)),
    tx.select().from(advertisingAds).where(and(eq(advertisingAds.workspaceId, input.workspaceId), eq(advertisingAds.campaignId, input.campaignId))).orderBy(asc(advertisingAds.id)),
  ]);
  if (existingReviews.length) await tx.update(advertisingReviews).set({ invalidatedAt: now }).where(and(eq(advertisingReviews.workspaceId, input.workspaceId), eq(advertisingReviews.campaignId, input.campaignId), isNull(advertisingReviews.consumedAt), isNull(advertisingReviews.invalidatedAt)));
  const currentSnapshot: CampaignSnapshot = {
    schemaVersion: 1,
    campaign: {
      id: campaign.id, workspaceId: campaign.workspaceId, accountId: campaign.accountId,
      name: campaign.name, objective: campaign.objective, lifecycle: campaign.lifecycle,
      revision: campaign.revision, budgetMode: campaign.budgetMode as CampaignSnapshot["campaign"]["budgetMode"],
      amountMinor: campaign.amountMinor?.toString() ?? null, currency: campaign.currency,
      startsAt: campaign.startsAt?.toISOString() ?? null, endsAt: campaign.endsAt?.toISOString() ?? null,
      timezone: campaign.displayTimezone,
    },
    account: {
      id: lockedAccount.id, provider: "meta", externalAccountId: lockedAccount.externalAccountId,
      name: lockedAccount.name, currency: lockedAccount.currency, timezone: lockedAccount.providerTimezone,
      revision: lockedAccount.revision,
    },
    adSets: adSets.map((set) => ({
      id: set.id, name: set.name, targeting: set.targeting, placements: set.placements,
      startsAt: set.startsAt?.toISOString() ?? null, endsAt: set.endsAt?.toISOString() ?? null,
      ads: ads.filter((ad) => ad.adSetId === set.id).map((ad) => ({
        id: ad.id, name: ad.name, creativeReference: ad.creativeReference,
        creativeVersion: ad.creativeVersion, providerImageHash: ad.providerImageHash,
        pageId: ad.pageId, message: ad.message, destinationUrl: ad.destinationUrl,
      })),
    })),
  };
  const review = createReviewState({ id: input.id, workspaceId: input.workspaceId, actorId: input.actor.userId, snapshot: currentSnapshot, dependencyVersions: input.dependencyVersions, connectionRevision: connection.revision, now });
  if (snapshotHash(canonicalSnapshot(input.snapshot)) !== review.snapshotHash) throw conflict("Campaign content changed during preflight; review it again.");
  const [created] = await tx.insert(advertisingReviews).values({
    id: review.id, workspaceId: review.workspaceId, campaignId: review.campaignId,
    kind: "create_paused", actorId: input.actor.userId, campaignRevision: review.campaignRevision,
    canonicalSnapshot: review.snapshot as unknown as Record<string, unknown>, snapshotHash: review.snapshotHash,
    dependencyVersions: review.dependencyVersions, expiresAt: new Date(review.expiresAt), createdAt: now,
  }).returning();
  await recordAdvertisingAudit(tx, { actor: input.actor, workspaceId: workspaceId(input.workspaceId), action: "review.created", targetType: "review", targetId: created.id, metadata: {} });
  return created;
}

/** Separate activation review bound to a locally accepted paused-create operation. */
export async function createAdvertisingActivationReview(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    campaignId: string;
    id: string;
    creationOperationId: string;
    snapshot: Record<string, unknown>;
    dependencyVersions: Record<string, unknown>;
    providerInventory: { adSetIds: string[]; adIds: string[] };
    providerStatuses: { campaign: string; adSets: Record<string, string>; ads: Record<string, string> };
    providerFingerprint: string;
    providerObservedAt: Date;
    connectionRevision: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const [campaignRef] = await tx.select({ accountId: advertisingCampaigns.accountId }).from(advertisingCampaigns).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, input.campaignId))).limit(1);
  if (!campaignRef?.accountId) throw notFound();
  const [accountRef] = await tx.select({ connectionId: advertisingAccounts.connectionId }).from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, campaignRef.accountId))).limit(1);
  if (!accountRef) throw notFound();
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${accountRef.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${campaignRef.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${input.campaignId} for update`);
  const [campaign] = await tx.select().from(advertisingCampaigns).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, input.campaignId))).limit(1);
  const [account] = await tx.select().from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, campaignRef.accountId))).limit(1);
  const [connection] = await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, accountRef.connectionId))).limit(1);
  if (!campaign || !account || !connection) throw notFound();
  if (campaign.lifecycle !== "accepted" || campaign.acceptedOperationId !== input.creationOperationId || account.state !== "connected" || connection.state !== "connected" || connection.revision !== input.connectionRevision || !/^[a-f0-9]{64}$/.test(input.providerFingerprint))
    throw conflict("Only the current provider-accepted paused campaign can be reviewed for activation.");
  await tx.execute(sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${input.creationOperationId} for update`);
  const [creationOperation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.creationOperationId))).limit(1);
  if (!creationOperation || creationOperation.kind !== "create_paused" || creationOperation.state !== "accepted" || creationOperation.campaignId !== campaign.id)
    throw conflict("Activation requires the locally accepted paused-creation operation.");
  const inventory = {
    adSetIds: [...new Set(input.providerInventory.adSetIds)].sort(),
    adIds: [...new Set(input.providerInventory.adIds)].sort(),
  };
  if (inventory.adSetIds.length !== input.providerInventory.adSetIds.length || inventory.adIds.length !== input.providerInventory.adIds.length || inventory.adSetIds.length > 100 || inventory.adIds.length > 500 || !inventory.adSetIds.length || !inventory.adIds.length)
    throw conflict("Activation inventory is incomplete or exceeds supported bounds.");
  if (input.providerStatuses.campaign !== "PAUSED" || inventory.adSetIds.some((id) => input.providerStatuses.adSets[id] !== "PAUSED") || inventory.adIds.some((id) => input.providerStatuses.ads[id] !== "PAUSED") || Object.keys(input.providerStatuses.adSets).length !== inventory.adSetIds.length || Object.keys(input.providerStatuses.ads).length !== inventory.adIds.length)
    throw conflict("Activation review requires an exact, fully paused remote hierarchy.");
  const expected = input.snapshot as { adSets?: Array<{ id?: string; ads?: Array<{ id?: string }> }> };
  if (expected.adSets) {
    const expectedSetIds = expected.adSets.map((set) => set.id).filter((id): id is string => typeof id === "string").sort();
    const expectedAdIds = expected.adSets.flatMap((set) => set.ads ?? []).map((ad) => ad.id).filter((id): id is string => typeof id === "string").sort();
    if (stableJson(expectedSetIds) !== stableJson(inventory.adSetIds) || stableJson(expectedAdIds) !== stableJson(inventory.adIds))
      throw conflict("Activation inventory does not exactly match the reviewed local hierarchy.");
  } else {
    throw conflict("Activation snapshot is missing the expected full hierarchy.");
  }
  const evidence = { schemaVersion: 1, campaignId: campaign.id, campaignRevision: campaign.revision, accountId: account.id, accountRevision: account.revision, connectionRevision: connection.revision, creationOperationId: input.creationOperationId, providerFingerprint: input.providerFingerprint, providerObservedAt: input.providerObservedAt.toISOString(), providerInventory: inventory, providerStatuses: input.providerStatuses, dependencies: input.dependencyVersions, expected: input.snapshot };
  const canonical = JSON.parse(stableJson(evidence)) as Record<string, unknown>;
  const [created] = await tx.insert(advertisingReviews).values({
    id: input.id, workspaceId: input.workspaceId, campaignId: campaign.id, kind: "activate",
    creationOperationId: input.creationOperationId, actorId: input.actor.userId,
    campaignRevision: campaign.revision, canonicalSnapshot: canonical,
    snapshotHash: snapshotHash(canonical), dependencyVersions: input.dependencyVersions,
    providerInventory: inventory, providerFingerprint: input.providerFingerprint,
    providerObservedAt: input.providerObservedAt, expiresAt: new Date(now.getTime() + 10 * 60_000), createdAt: now,
  }).returning();
  await recordAdvertisingAudit(tx, { actor: input.actor, workspaceId: workspaceId(input.workspaceId), action: "activation.reviewed", targetType: "campaign", targetId: campaign.id, metadata: {} });
  return created;
}

/** Consume review and atomically persist operation identity plus immutable steps. */
export async function enqueueAdvertisingOperation(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    reviewId: string;
    snapshotHash: string;
    requestKey: string;
    operationId: string;
    steps: ProviderDispatchStep[];
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const [reviewRef] = await tx.select().from(advertisingReviews).where(and(eq(advertisingReviews.workspaceId, input.workspaceId), eq(advertisingReviews.id, input.reviewId))).limit(1);
  if (!reviewRef) throw notFound();
  const [campaignRef] = await tx.select({ accountId: advertisingCampaigns.accountId }).from(advertisingCampaigns).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, reviewRef.campaignId))).limit(1);
  if (!campaignRef?.accountId) throw conflict("Campaign no longer has a connected ad account.");
  const [accountRef] = await tx.select({ connectionId: advertisingAccounts.connectionId }).from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, campaignRef.accountId))).limit(1);
  if (!accountRef) throw notFound();
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${accountRef.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${campaignRef.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${reviewRef.campaignId} for update`);
  await tx.execute(sql`select id from advertising_reviews where workspace_id = ${input.workspaceId} and id = ${input.reviewId} for update`);
  const [review] = await tx.select().from(advertisingReviews).where(and(eq(advertisingReviews.workspaceId, input.workspaceId), eq(advertisingReviews.id, input.reviewId))).limit(1);
  const [campaign] = await tx.select().from(advertisingCampaigns).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, reviewRef.campaignId))).limit(1);
  const [account] = await tx.select().from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, campaignRef.accountId))).limit(1);
  const [connection] = await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, accountRef.connectionId))).limit(1);
  if (!review || !campaign || !account || !connection) throw notFound();
  if (review.kind === "activate" && review.creationOperationId)
    await tx.execute(sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${review.creationOperationId} for update`);
  const [prior] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.actorId, input.actor.userId), eq(advertisingOperations.requestKey, input.requestKey))).limit(1);
  const reviewState = {
      id: review.id, workspaceId: review.workspaceId, campaignId: review.campaignId, actorId: review.actorId,
      kind: review.kind as OperationKind, campaignRevision: review.campaignRevision,
      snapshot: review.canonicalSnapshot as CampaignSnapshot, snapshotHash: review.snapshotHash,
      dependencyVersions: review.dependencyVersions, accountRevision: account.revision,
      connectionRevision: connection.revision, creationOperationId: review.creationOperationId,
      providerInventory: review.providerInventory as { adSetIds: string[]; adIds: string[] } | null,
      providerFingerprint: review.providerFingerprint, providerObservedAt: review.providerObservedAt?.toISOString() ?? null,
      createdAt: review.createdAt.toISOString(), expiresAt: review.expiresAt.toISOString(),
    };
  if (reviewState.workspaceId !== input.workspaceId || reviewState.actorId !== input.actor.userId || reviewState.snapshotHash !== input.snapshotHash || snapshotHash(reviewState.snapshot) !== reviewState.snapshotHash || !/^[\x21-\x7e]{16,128}$/.test(input.requestKey))
    throw conflict("Review is not valid for this actor, workspace or confirmation request.");
  const replayHash = operationRequestHash(reviewState);
  if (prior) {
    if (prior.requestHash !== replayHash) throw conflict("This idempotency key was already used for a different request.");
    return prior;
  }
  const confirmed = confirmOperation({
    review: reviewState,
    workspaceId: input.workspaceId, actorId: input.actor.userId, requestKey: input.requestKey,
    snapshotHash: input.snapshotHash, now, operationId: input.operationId,
  });
  if (review.consumedAt || review.invalidatedAt) throw conflict("Review has already been consumed or invalidated.");
  if ((review.kind === "create_paused" && campaign.lifecycle !== "draft") || (review.kind === "activate" && (campaign.lifecycle !== "accepted" || campaign.acceptedOperationId !== review.creationOperationId)) || campaign.revision !== review.campaignRevision || campaign.accountId !== account.id || account.revision !== confirmed.accountRevision || connection.revision !== confirmed.connectionRevision || account.state !== "connected" || connection.state !== "connected") throw conflict("Campaign or account changed; review the campaign again.");
  const steps = validatePreparedSteps(input.steps, review.kind as OperationKind);
  if (snapshotHash(confirmed.snapshot as CampaignSnapshot) !== confirmed.snapshotHash) throw conflict("Review snapshot is invalid.");
  await tx.update(advertisingReviews).set({ consumedAt: now }).where(and(eq(advertisingReviews.workspaceId, input.workspaceId), eq(advertisingReviews.id, review.id), isNull(advertisingReviews.consumedAt), isNull(advertisingReviews.invalidatedAt)));
  const [operation] = await tx.insert(advertisingOperations).values({
    id: confirmed.operationId, workspaceId: confirmed.workspaceId, campaignId: confirmed.campaignId,
    reviewId: confirmed.reviewId, kind: confirmed.kind, actorId: confirmed.actorId,
    creationOperationId: confirmed.creationOperationId,
    requestKey: confirmed.requestKey, requestHash: confirmed.requestHash,
    snapshot: confirmed.snapshot as unknown as Record<string, unknown>, snapshotHash: confirmed.snapshotHash,
    accountRevision: confirmed.accountRevision, connectionRevision: confirmed.connectionRevision,
    state: "queued", fence: 0, createdAt: now, updatedAt: now,
  }).returning();
  await tx.insert(advertisingOperationSteps).values(steps.map((step) => ({
    workspaceId: input.workspaceId, operationId: operation.id, ordinal: step.ordinal, kind: step.kind,
    stableProviderKey: step.providerKey, requestHash: sha256(stableJson(step)), request: step as unknown as Record<string, unknown>,
    state: "prepared", fence: 1,
  })));
  if (confirmed.kind === "activate")
    await tx.update(advertisingCampaigns).set({ activationState: "submitting", acceptedActivationOperationId: operation.id, updatedAt: now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, campaign.id), eq(advertisingCampaigns.lifecycle, "accepted")));
  else
    await tx.update(advertisingCampaigns).set({ lifecycle: "submitting", updatedAt: now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, campaign.id), eq(advertisingCampaigns.lifecycle, "draft")));
  await recordAdvertisingAudit(tx, { actor: input.actor, workspaceId: workspaceId(input.workspaceId), action: "operation.enqueued", targetType: "operation", targetId: operation.id, metadata: { kind: operation.kind } });
  return operation;
}

export type ClaimedOperation = {
  operation: typeof advertisingOperations.$inferSelect;
  steps: Array<typeof advertisingOperationSteps.$inferSelect>;
};

/** Bounded claim with workspace first, then connection/account/campaign/op/steps locks. */
export async function claimAdvertisingOperation(
  tx: AppTx,
  input: { workspaceId: string; workerId: string; now: Date; leaseMs: number },
): Promise<ClaimedOperation | null> {
  const [row] = await tx.select({
    id: advertisingOperations.id,
    campaignId: advertisingOperations.campaignId,
    accountId: advertisingCampaigns.accountId,
    connectionId: advertisingAccounts.connectionId,
  }).from(advertisingOperations)
    .innerJoin(advertisingCampaigns, and(eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId), eq(advertisingCampaigns.id, advertisingOperations.campaignId)))
    .innerJoin(advertisingAccounts, and(eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId), eq(advertisingAccounts.id, advertisingCampaigns.accountId)))
    .where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.state, "queued")))
    .orderBy(asc(advertisingOperations.createdAt), asc(advertisingOperations.id)).limit(1);
  if (!row) return null;
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${row.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${row.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${row.campaignId} for update`);
  await tx.execute(sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${row.id} for update`);
  await tx.execute(sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, row.id), eq(advertisingOperations.state, "queued"))).limit(1);
  if (!operation) return null;
  const now = input.now;
  const [claimed] = await tx.update(advertisingOperations).set({
    state: "running", fence: operation.fence + 1, leaseOwner: input.workerId,
    leaseExpiresAt: new Date(now.getTime() + input.leaseMs), updatedAt: now,
  }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, operation.id), eq(advertisingOperations.state, "queued"), eq(advertisingOperations.fence, operation.fence))).returning();
  if (!claimed) return null;
  const steps = await tx.select().from(advertisingOperationSteps).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, operation.id))).orderBy(asc(advertisingOperationSteps.ordinal));
  await tx.update(advertisingOperationSteps).set({ fence: claimed.fence, updatedAt: now }).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, operation.id)));
  return { operation: claimed, steps: steps.map((step) => ({ ...step, fence: claimed.fence })) };
}

/** Claim due rows for lookup-only reconciliation; the caller must never dispatch these steps. */
export async function claimAdvertisingReconciliationOperation(
  tx: AppTx,
  input: { workspaceId: string; workerId: string; now: Date; leaseMs: number },
): Promise<(ClaimedOperation & { reconciliationOnly: true }) | null> {
  const [row] = await tx.select({
    id: advertisingOperations.id,
    campaignId: advertisingOperations.campaignId,
    accountId: advertisingCampaigns.accountId,
    connectionId: advertisingAccounts.connectionId,
  }).from(advertisingOperations)
    .innerJoin(advertisingCampaigns, and(eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId), eq(advertisingCampaigns.id, advertisingOperations.campaignId)))
    .innerJoin(advertisingAccounts, and(eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId), eq(advertisingAccounts.id, advertisingCampaigns.accountId)))
    .where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.state, "reconciliation_required"), lte(advertisingOperations.nextReconcileAt, input.now)))
    .orderBy(asc(advertisingOperations.nextReconcileAt), asc(advertisingOperations.id)).limit(1);
  if (!row) return null;
  await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${row.connectionId} for update`);
  await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${row.accountId} for update`);
  await tx.execute(sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${row.campaignId} for update`);
  await tx.execute(sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${row.id} for update`);
  await tx.execute(sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, row.id), eq(advertisingOperations.state, "reconciliation_required"), lte(advertisingOperations.nextReconcileAt, input.now))).limit(1);
  if (!operation) return null;
  const [claimed] = await tx.update(advertisingOperations).set({ state: "running", fence: operation.fence + 1, leaseOwner: input.workerId, leaseExpiresAt: new Date(input.now.getTime() + input.leaseMs), updatedAt: input.now }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, operation.id), eq(advertisingOperations.state, "reconciliation_required"), eq(advertisingOperations.fence, operation.fence))).returning();
  if (!claimed) return null;
  const steps = await tx.select().from(advertisingOperationSteps).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, operation.id))).orderBy(asc(advertisingOperationSteps.ordinal));
  await tx.update(advertisingOperationSteps).set({ fence: claimed.fence, updatedAt: input.now }).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, operation.id)));
  return { operation: claimed, steps: steps.map((step) => ({ ...step, fence: claimed.fence })), reconciliationOnly: true };
}

/** Persist a step's dispatch reservation before external I/O. */
export async function reserveAdvertisingStep(
  tx: AppTx,
  input: { workspaceId: string; operationId: string; ordinal: number; workerId: string; fence: number; now: Date },
) {
  await lockOperationParents(tx, input.workspaceId, input.operationId);
  await tx.execute(sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${input.operationId} and ordinal = ${input.ordinal} for update`);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId))).limit(1);
  const [step] = await tx.select().from(advertisingOperationSteps).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, input.operationId), eq(advertisingOperationSteps.ordinal, input.ordinal))).limit(1);
  if (!operation || !step) throw notFound();
  if (operation.state !== "running" || operation.leaseOwner !== input.workerId || operation.fence !== input.fence || !operation.leaseExpiresAt || operation.leaseExpiresAt <= input.now || step.state !== "prepared" || step.fence !== input.fence)
    throw conflict("Operation lease is stale; no provider request was sent.");
  const [reserved] = await tx.update(advertisingOperationSteps).set({ state: "dispatching", dispatchedAt: input.now, updatedAt: input.now }).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, input.operationId), eq(advertisingOperationSteps.ordinal, input.ordinal), eq(advertisingOperationSteps.state, "prepared"), eq(advertisingOperationSteps.fence, input.fence))).returning();
  if (!reserved) throw conflict("Step was already reserved.");
  await tx.update(advertisingOperations).set({ dispatchStartedAt: operation.dispatchStartedAt ?? input.now, updatedAt: input.now }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId), eq(advertisingOperations.fence, input.fence)));
  return { operation, step: reserved };
}

export async function renewAdvertisingLease(
  tx: AppTx,
  input: { workspaceId: string; operationId: string; workerId: string; fence: number; now: Date; leaseMs?: number },
) {
  await lockOperationParents(tx, input.workspaceId, input.operationId);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId))).limit(1);
  if (!operation || operation.state !== "running" || operation.leaseOwner !== input.workerId || operation.fence !== input.fence || !operation.leaseExpiresAt || operation.leaseExpiresAt <= input.now) return false;
  const [renewed] = await tx.update(advertisingOperations).set({ leaseExpiresAt: new Date(input.now.getTime() + (input.leaseMs ?? 60_000)), updatedAt: input.now }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId), eq(advertisingOperations.state, "running"), eq(advertisingOperations.leaseOwner, input.workerId), eq(advertisingOperations.fence, input.fence))).returning({ id: advertisingOperations.id });
  return Boolean(renewed);
}

export async function recordAdvertisingStepResult(
  tx: AppTx,
  input: { workspaceId: string; operationId: string; ordinal: number; workerId: string; fence: number; result: { state: "confirmed" | "rejected" | "unknown"; providerId?: string; parentProviderId?: string; safeError?: string; providerStatus?: string }; now: Date },
) {
  await lockOperationParents(tx, input.workspaceId, input.operationId);
  await tx.execute(sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${input.operationId} and ordinal = ${input.ordinal} for update`);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId))).limit(1);
  const [step] = await tx.select().from(advertisingOperationSteps).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, input.operationId), eq(advertisingOperationSteps.ordinal, input.ordinal))).limit(1);
  if (!operation || !step) throw notFound();
  if (operation.state !== "running" || operation.leaseOwner !== input.workerId || operation.fence !== input.fence || step.fence !== input.fence || !operation.leaseExpiresAt || operation.leaseExpiresAt <= input.now) {
    // A stale response remains immutable evidence, but never drives the job forward.
    await tx.insert(advertisingAuditEvents).values({
      workspaceId: input.workspaceId, operationId: operation.id, campaignId: operation.campaignId,
      eventType: "worker.stale_result", fence: input.fence,
      metadata: { ordinal: input.ordinal, state: input.result.state, receivedAt: input.now.toISOString() },
      createdAt: input.now,
    });
    return { acceptedByFence: false, operation };
  }
  const nextState = input.result.state === "confirmed" ? "confirmed" : input.result.state;
  await tx.update(advertisingOperationSteps).set({ state: nextState, providerId: input.result.providerId ?? null, parentProviderId: input.result.parentProviderId ?? null, safeEvidence: { status: input.result.providerStatus ?? null, error: input.result.safeError ?? null }, updatedAt: input.now }).where(and(eq(advertisingOperationSteps.workspaceId, input.workspaceId), eq(advertisingOperationSteps.operationId, input.operationId), eq(advertisingOperationSteps.ordinal, input.ordinal), eq(advertisingOperationSteps.fence, input.fence)));
  return { acceptedByFence: true, operation };
}

export async function finishAdvertisingOperation(
  tx: AppTx,
  input: { workspaceId: string; operationId: string; workerId: string; fence: number; state: "accepted" | "reconciliation_required" | "rejected" | "manual_resolution_required"; outcome: Record<string, unknown>; safeError?: string; reconcileDelayMs?: number; now: Date },
) {
  const parentRef = await lockOperationParents(tx, input.workspaceId, input.operationId);
  const [operation] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId))).limit(1);
  if (!operation) throw notFound();
  if (operation.state !== "running" || operation.leaseOwner !== input.workerId || operation.fence !== input.fence || !operation.leaseExpiresAt || operation.leaseExpiresAt <= input.now) return false;
  await tx.update(advertisingOperations).set({ state: input.state, outcome: input.outcome, safeError: input.safeError?.slice(0, 300) ?? null, acceptedAt: input.state === "accepted" ? input.now : null, leaseOwner: null, leaseExpiresAt: null, nextReconcileAt: input.state === "reconciliation_required" ? new Date(input.now.getTime() + (input.reconcileDelayMs ?? 30_000)) : null, updatedAt: input.now }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, input.operationId), eq(advertisingOperations.fence, input.fence)));
  const lifecycle = input.state === "accepted" ? "accepted" : input.state === "rejected" ? "rejected" : "reconciliation_required";
  if (operation.kind === "activate") {
    const activationState = input.state === "accepted" ? "accepted" : input.state === "rejected" ? "failed_no_effect" : input.state === "manual_resolution_required" ? "reconciliation_required" : "reconciliation_required";
    await tx.update(advertisingCampaigns).set({ activationState, acceptedActivationOperationId: input.state === "rejected" ? null : operation.id, updatedAt: input.now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, parentRef.campaignId)));
  } else {
    await tx.update(advertisingCampaigns).set({ lifecycle, acceptedOperationId: input.state === "accepted" ? operation.id : null, updatedAt: input.now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, parentRef.campaignId)));
  }
  return true;
}

/** Expired running leases never become fresh-write candidates. */
export async function quarantineExpiredAdvertisingOperations(tx: AppTx, input: { workspaceId: string; now: Date; limit?: number }) {
  const ids = await tx.select({ id: advertisingOperations.id, campaignId: advertisingOperations.campaignId }).from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.state, "running"), lt(advertisingOperations.leaseExpiresAt, input.now))).orderBy(asc(advertisingOperations.id)).limit(Math.min(input.limit ?? 25, 25));
  for (const row of ids) {
    const parentRef = await lockOperationParents(tx, input.workspaceId, row.id);
    await tx.execute(sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`);
    const [op] = await tx.select().from(advertisingOperations).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, row.id))).limit(1);
    if (!op || op.state !== "running" || !op.leaseExpiresAt || op.leaseExpiresAt > input.now) continue;
    await tx.update(advertisingOperations).set({ state: "reconciliation_required", leaseOwner: null, leaseExpiresAt: null, nextReconcileAt: new Date(input.now.getTime() + 30_000), safeError: "Worker lease expired after dispatch ownership was established; outcome requires reconciliation.", updatedAt: input.now }).where(and(eq(advertisingOperations.workspaceId, input.workspaceId), eq(advertisingOperations.id, row.id), eq(advertisingOperations.fence, op.fence)));
    if (op.kind === "activate")
      await tx.update(advertisingCampaigns).set({ activationState: "reconciliation_required", updatedAt: input.now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, parentRef.campaignId)));
    else
      await tx.update(advertisingCampaigns).set({ lifecycle: "reconciliation_required", updatedAt: input.now }).where(and(eq(advertisingCampaigns.workspaceId, input.workspaceId), eq(advertisingCampaigns.id, parentRef.campaignId)));
  }
  return ids.length;
}

