import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as identitySchema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import { applyAdvertisingCancellationColumns } from "@/test/advertising-cancellation-columns";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import {
  createReviewState,
  sha256,
  stableJson,
} from "../application/operations";
import type { CampaignSnapshot } from "../domain/advertising";
import { createMetaProvider } from "./meta-provider";
import { enqueueAdvertisingOperation } from "./operations-repository";
import * as schema from "./schema";

const databases = setupPgliteTestPool();

const fixedNow = () => new Date();

async function readMigration(file: string) {
  return readFile(
    new URL(`../../../../drizzle/${file}`, import.meta.url),
    "utf8",
  );
}

async function fixture() {
  const client = await databases.acquire();
  for (const file of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
  ])
    await client.exec(await readMigration(file));
  await client.exec(await readMigration("0008_advertising.sql"));
  await applyAdvertisingCancellationColumns(client);

  const db = drizzle(client, {
    schema: { ...identitySchema, ...schema },
  }) as unknown as AppDb;
  const ownerId = randomUUID();
  const foreignOwnerId = randomUUID();
  const workspaceId = randomUUID();
  const foreignWorkspaceId = randomUUID();
  const actor = {
    userId: userId(ownerId),
    clerkUserId: `clerk-${ownerId}`,
    sessionId: `session-${ownerId}`,
  } as Actor;
  const foreignActor = {
    userId: userId(foreignOwnerId),
    clerkUserId: `clerk-${foreignOwnerId}`,
    sessionId: `session-${foreignOwnerId}`,
  } as Actor;
  await db.insert(identitySchema.users).values([
    { id: ownerId, clerkUserId: actor.clerkUserId },
    { id: foreignOwnerId, clerkUserId: `clerk-${foreignOwnerId}` },
  ]);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set constraints all deferred`);
    await tx.insert(identitySchema.identityWorkspaces).values([
      { id: workspaceId, name: "Parent binding", ownerUserId: ownerId },
      {
        id: foreignWorkspaceId,
        name: "Foreign review",
        ownerUserId: foreignOwnerId,
      },
    ]);
    await tx.insert(identitySchema.identityMemberships).values([
      { workspaceId, userId: ownerId },
      { workspaceId: foreignWorkspaceId, userId: foreignOwnerId },
    ]);
  });

  const workspaceConnectionId = randomUUID();
  const foreignConnectionId = randomUUID();
  const workspaceAccountId = randomUUID();
  const foreignAccountId = randomUUID();
  await db.insert(schema.advertisingConnections).values([
    {
      id: workspaceConnectionId,
      workspaceId,
      provider: "meta",
      providerSubject: `confirm-test-${workspaceConnectionId}`,
      state: "connected",
      revision: 1,
      verifiedAt: fixedNow(),
    },
    {
      id: foreignConnectionId,
      workspaceId: foreignWorkspaceId,
      provider: "meta",
      providerSubject: `confirm-test-${foreignConnectionId}`,
      state: "connected",
      revision: 1,
      verifiedAt: fixedNow(),
    },
  ]);
  await db.insert(schema.advertisingAccounts).values([
    {
      id: workspaceAccountId,
      workspaceId,
      connectionId: workspaceConnectionId,
      provider: "meta",
      externalAccountId: "act_100",
      name: "Test account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      capabilities: {
        trafficOptimizationGoal: "LINK_CLICKS",
        trafficBillingEvent: "IMPRESSIONS",
      },
      state: "connected",
      revision: 1,
      verifiedAt: fixedNow(),
    },
    {
      id: foreignAccountId,
      workspaceId: foreignWorkspaceId,
      connectionId: foreignConnectionId,
      provider: "meta",
      externalAccountId: "act_101",
      name: "Test account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      capabilities: {
        trafficOptimizationGoal: "LINK_CLICKS",
        trafficBillingEvent: "IMPRESSIONS",
      },
      state: "connected",
      revision: 1,
      verifiedAt: fixedNow(),
    },
  ]);
  const firstCampaignId = randomUUID();
  const reviewedCampaignId = randomUUID();
  const foreignCampaignId = randomUUID();
  const campaignIds: string[] = [
    firstCampaignId,
    reviewedCampaignId,
    foreignCampaignId,
  ];
  await db.insert(schema.advertisingCampaigns).values([
    {
      id: firstCampaignId,
      workspaceId,
      accountId: workspaceAccountId,
      name: "Campaign 0",
      objective: "OUTCOME_TRAFFIC",
      lifecycle: "draft",
      revision: 1,
      budgetMode: "daily",
      amountMinor: BigInt(10_000),
      currency: "USD",
      displayTimezone: "UTC",
    },
    {
      id: reviewedCampaignId,
      workspaceId,
      accountId: workspaceAccountId,
      name: "Campaign 1",
      objective: "OUTCOME_TRAFFIC",
      lifecycle: "draft",
      revision: 1,
      budgetMode: "daily",
      amountMinor: BigInt(10_000),
      currency: "USD",
      displayTimezone: "UTC",
    },
    {
      id: foreignCampaignId,
      workspaceId: foreignWorkspaceId,
      accountId: foreignAccountId,
      name: "Campaign 2",
      objective: "OUTCOME_TRAFFIC",
      lifecycle: "draft",
      revision: 1,
      budgetMode: "daily",
      amountMinor: BigInt(10_000),
      currency: "USD",
      displayTimezone: "UTC",
    },
  ]);

  const campaigns = {
    first: firstCampaignId,
    reviewed: reviewedCampaignId,
    foreign: foreignCampaignId,
  };
  async function seedReview(campaignId: string, foreign = false) {
    const selectedWorkspace = foreign ? foreignWorkspaceId : workspaceId;
    const selectedAccount = foreign ? foreignAccountId : workspaceAccountId;
    const index = foreign ? 2 : campaignIds.indexOf(campaignId);
    const snapshot: CampaignSnapshot = {
      schemaVersion: 1,
      campaign: {
        id: campaignId,
        workspaceId: selectedWorkspace,
        accountId: selectedAccount,
        name: `Campaign ${index}`,
        objective: "OUTCOME_TRAFFIC",
        lifecycle: "draft",
        revision: 1,
        budgetMode: "daily",
        amountMinor: "10000",
        currency: "USD",
        startsAt: null,
        endsAt: null,
        timezone: "UTC",
      },
      account: {
        id: selectedAccount,
        provider: "meta",
        externalAccountId: foreign ? "act_101" : "act_100",
        name: "Test account",
        currency: "USD",
        timezone: "UTC",
        revision: 1,
        trafficOptimizationGoal: "LINK_CLICKS",
        trafficBillingEvent: "IMPRESSIONS",
      },
      adSets: [
        {
          id: randomUUID(),
          name: "Set",
          targeting: { geo_locations: { countries: ["US"] } },
          placements: { publisher_platforms: ["facebook"] },
          startsAt: null,
          endsAt: null,
          ads: [
            {
              id: randomUUID(),
              name: "Ad",
              creativeReference: null,
              creativeVersion: null,
              providerImageHash: "immutable-image-hash",
              pageId: "page",
              message: "Hello",
              destinationUrl: "https://example.test/landing",
            },
          ],
        },
      ],
    };
    const steps = createMetaProvider({
      appId: "test-app",
      appSecret: "test-secret",
    }).buildPausedSteps(snapshot);
    const dependencies = {
      advertisingExecution: {
        accountRevision: 1,
        connectionRevision: 1,
        providerSteps: steps,
        providerPlanHash: sha256(stableJson(steps)),
      },
    };
    const review = createReviewState({
      id: randomUUID(),
      workspaceId: selectedWorkspace,
      actorId: ownerId,
      snapshot,
      dependencyVersions: dependencies,
      connectionRevision: 1,
      now: fixedNow(),
    });
    await db.insert(schema.advertisingReviews).values({
      id: review.id,
      workspaceId: review.workspaceId,
      campaignId: review.campaignId,
      actorId: ownerId,
      campaignRevision: review.campaignRevision,
      canonicalSnapshot: review.snapshot as CampaignSnapshot,
      snapshotHash: review.snapshotHash,
      dependencyVersions: review.dependencyVersions,
      expiresAt: new Date(review.expiresAt),
    });
    return review.id;
  }
  return {
    client,
    db,
    actor,
    foreignActor,
    ownerId,
    workspaceId,
    foreignWorkspaceId,
    workspaceConnectionId,
    workspaceAccountId,
    campaigns,
    seedReview,
  };
}

async function confirm(
  db: AppDb,
  actor: Actor,
  workspaceId: string,
  campaignId: string,
  reviewId: string,
  requestKey: string,
  operationId = randomUUID(),
) {
  const [review] = await db
    .select({ snapshotHash: schema.advertisingReviews.snapshotHash })
    .from(schema.advertisingReviews)
    .where(eq(schema.advertisingReviews.id, reviewId))
    .limit(1);
  if (!review) throw new Error("Expected a seeded review");
  return withWorkspaceMutationInDb(db, actor, workspaceId, "owner", (tx) =>
    enqueueAdvertisingOperation(tx as unknown as AppTx, {
      actor,
      workspaceId,
      campaignId,
      reviewId,
      snapshotHash: review.snapshotHash,
      requestKey,
      operationId,
      now: fixedNow(),
    }),
  );
}

async function stateSnapshot(
  client: PGlite,
  campaignIds: string[],
  reviewIds: string[],
) {
  const campaigns = await client.query(
    "select id, revision, lifecycle, activation_state, accepted_activation_operation_id from advertising_campaigns where id = any($1::uuid[]) order by id",
    [campaignIds],
  );
  const accounts = await client.query(
    "select id, account_revision from advertising_accounts order by id",
  );
  const connections = await client.query(
    "select id, connection_revision from advertising_connections order by id",
  );
  const reviews = await client.query(
    "select id, consumed_at, invalidated_at from advertising_reviews where id = any($1::uuid[]) order by id",
    [reviewIds],
  );
  const operations = await client.query(
    "select id, campaign_id, review_id from advertising_operations order by id",
  );
  const steps = await client.query(
    "select operation_id, ordinal from advertising_operation_steps order by operation_id, ordinal",
  );
  const audits = await client.query(
    "select action, target_type, target_id, metadata from identity_audit_events where action = 'advertising.operation.enqueued' order by id",
  );
  return {
    campaigns: campaigns.rows,
    accounts: accounts.rows,
    connections: connections.rows,
    reviews: reviews.rows,
    operations: operations.rows,
    steps: steps.rows,
    audits: audits.rows,
  };
}

function rejectingFetchGuard() {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("Unexpected provider HTTP during confirmation");
  };
  return {
    get calls() {
      return calls;
    },
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

describe("advertising confirmation persistence parent binding", () => {
  it("rejects the old same-workspace wrong-parent counterexample without persisted effects", async () => {
    const f = await fixture();
    try {
      const reviewId = await f.seedReview(f.campaigns.reviewed);
      const before = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed],
        [reviewId],
      );
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.first,
          reviewId,
          "wrong-parent-request-key-1",
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [reviewId],
        ),
      ).toEqual(before);
    } finally {
      databases.release(f.client);
    }
  });

  it("confirms correct-parent once, replays idempotently, and rejects that replay through another campaign URL", async () => {
    const f = await fixture();
    try {
      const reviewId = await f.seedReview(f.campaigns.reviewed);
      const key = "correct-parent-replay-request-1";
      const first = await confirm(
        f.db,
        f.actor,
        f.workspaceId,
        f.campaigns.reviewed,
        reviewId,
        key,
      );
      const afterFirst = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed],
        [reviewId],
      );
      const replay = await confirm(
        f.db,
        f.actor,
        f.workspaceId,
        f.campaigns.reviewed,
        reviewId,
        key,
      );
      expect(replay.id).toBe(first.id);
      expect(
        await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [reviewId],
        ),
      ).toEqual(afterFirst);

      await expect(
        confirm(f.db, f.actor, f.workspaceId, f.campaigns.first, reviewId, key),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [reviewId],
        ),
      ).toEqual(afterFirst);
      expect(first.campaignId).toBe(f.campaigns.reviewed);
      expect(afterFirst.steps.length).toBeGreaterThan(0);
      expect(afterFirst.audits).toHaveLength(1);
    } finally {
      databases.release(f.client);
    }
  });

  it("hides a foreign-workspace review and rejects reuse of a request key for another valid review", async () => {
    const f = await fixture();
    try {
      const reviewId = await f.seedReview(f.campaigns.reviewed);
      const foreignReview = await f.seedReview(f.campaigns.foreign, true);
      const key = "same-request-key-different-review";
      await confirm(
        f.db,
        f.actor,
        f.workspaceId,
        f.campaigns.reviewed,
        reviewId,
        key,
      );
      const before = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed, f.campaigns.foreign],
        [reviewId, foreignReview],
      );
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.first,
          foreignReview,
          "foreign-review-request-key-1",
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.first,
          await f.seedReview(f.campaigns.first),
          key,
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const after = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed, f.campaigns.foreign],
        [reviewId, foreignReview],
      );
      expect(after.operations).toEqual(before.operations);
      expect(after.steps).toEqual(before.steps);
      expect(after.audits).toEqual(before.audits);
    } finally {
      databases.release(f.client);
    }
  });

  it("rejects a foreign actor, an expired review and an invalidated review", async () => {
    const f = await fixture();
    try {
      const expiredReview = await f.seedReview(f.campaigns.reviewed);
      const invalidatedReview = await f.seedReview(f.campaigns.first);
      await f.db
        .update(schema.advertisingReviews)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(schema.advertisingReviews.id, expiredReview));
      await f.db
        .update(schema.advertisingReviews)
        .set({ invalidatedAt: fixedNow() })
        .where(eq(schema.advertisingReviews.id, invalidatedReview));
      const before = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed],
        [expiredReview, invalidatedReview],
      );

      await expect(
        confirm(
          f.db,
          f.foreignActor,
          f.workspaceId,
          f.campaigns.reviewed,
          expiredReview,
          "foreign-actor-confirm-key-1",
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.reviewed,
          expiredReview,
          "expired-review-confirm-key-1",
        ),
      ).rejects.toThrow(/expired/);
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.first,
          invalidatedReview,
          "invalidated-review-key-001",
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(
        await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [expiredReview, invalidatedReview],
        ),
      ).toEqual(before);
    } finally {
      databases.release(f.client);
    }
  });

  it("rejects a wrong-parent activation review before activation evidence or provider work", async () => {
    const f = await fixture();
    try {
      const creationReview = await f.seedReview(f.campaigns.reviewed);
      const creation = await confirm(
        f.db,
        f.actor,
        f.workspaceId,
        f.campaigns.reviewed,
        creationReview,
        "create-paused-before-activation",
      );
      await f.db
        .update(schema.advertisingOperations)
        .set({ state: "accepted", acceptedAt: fixedNow() })
        .where(eq(schema.advertisingOperations.id, creation.id));
      await f.db
        .update(schema.advertisingCampaigns)
        .set({ lifecycle: "accepted", acceptedOperationId: creation.id })
        .where(eq(schema.advertisingCampaigns.id, f.campaigns.reviewed));
      const activationReview = randomUUID();
      await f.db.insert(schema.advertisingReviews).values({
        id: activationReview,
        workspaceId: f.workspaceId,
        campaignId: f.campaigns.reviewed,
        kind: "activate",
        creationOperationId: creation.id,
        actorId: f.ownerId,
        campaignRevision: 1,
        canonicalSnapshot: { expected: { campaignId: "provider-campaign" } },
        snapshotHash: "b".repeat(64),
        dependencyVersions: {},
        providerInventory: {
          adSetIds: ["provider-set"],
          adIds: ["provider-ad"],
        },
        providerFingerprint: "c".repeat(64),
        providerObservedAt: fixedNow(),
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      const before = await stateSnapshot(
        f.client,
        [f.campaigns.first, f.campaigns.reviewed],
        [activationReview],
      );
      await expect(
        confirm(
          f.db,
          f.actor,
          f.workspaceId,
          f.campaigns.first,
          activationReview,
          "activation-wrong-parent-key-1",
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [activationReview],
        ),
      ).toEqual(before);
    } finally {
      databases.release(f.client);
    }
  });

  it.each(["campaign", "account", "connection"] as const)(
    "rejects a review after its %s revision changes without HTTP or persisted effects",
    async (changedRevision) => {
      const f = await fixture();
      try {
        const reviewId = await f.seedReview(f.campaigns.reviewed);
        if (changedRevision === "campaign")
          await f.db
            .update(schema.advertisingCampaigns)
            .set({ revision: 2 })
            .where(eq(schema.advertisingCampaigns.id, f.campaigns.reviewed));
        if (changedRevision === "account")
          await f.db
            .update(schema.advertisingAccounts)
            .set({ revision: 2 })
            .where(eq(schema.advertisingAccounts.id, f.workspaceAccountId));
        if (changedRevision === "connection")
          await f.db
            .update(schema.advertisingConnections)
            .set({ revision: 2 })
            .where(
              eq(schema.advertisingConnections.id, f.workspaceConnectionId),
            );

        const before = await stateSnapshot(
          f.client,
          [f.campaigns.first, f.campaigns.reviewed],
          [reviewId],
        );
        const fetchGuard = rejectingFetchGuard();
        try {
          await expect(
            confirm(
              f.db,
              f.actor,
              f.workspaceId,
              f.campaigns.reviewed,
              reviewId,
              `revision-${changedRevision}-confirm-key`,
            ),
          ).rejects.toMatchObject({ code: "CONFLICT" });
          expect(fetchGuard.calls).toBe(0);
        } finally {
          fetchGuard.restore();
        }
        expect(
          await stateSnapshot(
            f.client,
            [f.campaigns.first, f.campaigns.reviewed],
            [reviewId],
          ),
        ).toEqual(before);
      } finally {
        databases.release(f.client);
      }
    },
  );
});
