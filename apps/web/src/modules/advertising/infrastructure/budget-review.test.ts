import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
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
  reviewSnapshotHash,
  sha256,
  stableJson,
} from "../application/operations";
import {
  type CampaignSnapshot,
  projectCampaignBudgetLimits,
} from "../domain/advertising";
import { createMetaProvider } from "./meta-provider";
import {
  createAdvertisingReview,
  enqueueAdvertisingOperation,
} from "./operations-repository";
import { getCampaign, updateCampaign } from "./repository";
import * as schema from "./schema";

const databases = setupPgliteTestPool();

type PgliteResult = { rows: unknown[] };

function appTx(transaction: object): AppTx {
  return new Proxy(transaction, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property === "execute" && typeof value === "function") {
        return async (...args: unknown[]) => {
          const result = (await Reflect.apply(value, target, args)) as unknown;
          if (Array.isArray(result)) return result;
          if (
            result &&
            typeof result === "object" &&
            Array.isArray((result as PgliteResult).rows)
          )
            return (result as PgliteResult).rows;
          throw new TypeError("Unsupported embedded SQL execute result shape");
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as AppTx;
}

function appDb(db: ReturnType<typeof drizzle>): AppDb {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === "transaction") {
        return (run: (tx: AppTx) => Promise<unknown>, config?: unknown) =>
          target.transaction((tx) => run(appTx(tx)), config as never);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as AppDb;
}

async function readMigration(file: string) {
  return readFile(
    new URL(`../../../../drizzle/${file}`, import.meta.url),
    "utf8",
  );
}

async function fixture(budgetMode: "daily" | "lifetime" = "daily") {
  const client = await databases.acquire();
  for (const file of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0006_creative.sql",
    "0008_advertising.sql",
  ])
    await client.exec(await readMigration(file));
  await applyAdvertisingCancellationColumns(client);

  const rawDb = drizzle(client, { schema: { ...identitySchema, ...schema } });
  const db = appDb(rawDb);
  const owner = randomUUID();
  const member = randomUUID();
  const workspace = randomUUID();
  const accountId = randomUUID();
  const connectionId = randomUUID();
  const campaignId = randomUUID();
  const adSetId = randomUUID();
  const adId = randomUUID();
  const mediaId = randomUUID();
  const actor = {
    userId: userId(owner),
    clerkUserId: `budget-${owner}`,
    sessionId: `session-${owner}`,
  } as Actor;
  await db.insert(identitySchema.users).values([
    { id: owner, clerkUserId: actor.clerkUserId },
    { id: member, clerkUserId: `budget-member-${member}` },
  ]);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set constraints all deferred`);
    await tx.insert(identitySchema.identityWorkspaces).values({
      id: workspace,
      name: "Budget review fixture",
      ownerUserId: owner,
    });
    await tx.insert(identitySchema.identityMemberships).values([
      { workspaceId: workspace, userId: owner },
      { workspaceId: workspace, userId: member },
    ]);
  });
  await db.insert(schema.advertisingConnections).values({
    id: connectionId,
    workspaceId: workspace,
    provider: "meta",
    providerSubject: `budget-${connectionId}`,
    state: "connected",
    revision: 4,
    verifiedAt: new Date("2026-10-26T00:00:00Z"),
  });
  const capabilities = {
    trafficOptimizationGoal: "LINK_CLICKS",
    trafficBillingEvent: "IMPRESSIONS",
    minimumDailyMinor: "0001",
    minimumLifetimeMinor: "100",
    maximumBudgetMinor: "999999999999999999999",
  };
  await db.insert(schema.advertisingAccounts).values({
    id: accountId,
    workspaceId: workspace,
    connectionId,
    provider: "meta",
    externalAccountId: "act_100",
    name: "Synthetic budget account",
    currency: "USD",
    minorUnitExponent: 2,
    providerTimezone: "UTC",
    capabilities,
    state: "connected",
    revision: 3,
    verifiedAt: new Date("2026-10-26T00:00:00Z"),
  });
  await db.insert(schema.advertisingCampaigns).values({
    id: campaignId,
    workspaceId: workspace,
    accountId,
    name: "Exact budget fixture",
    objective: "OUTCOME_TRAFFIC",
    lifecycle: "draft",
    revision: 7,
    budgetMode,
    amountMinor: BigInt(12_345_678_901),
    currency: "USD",
    displayTimezone: "UTC",
  });
  await db.insert(schema.advertisingAdSets).values([
    {
      id: adSetId,
      workspaceId: workspace,
      campaignId,
      name: "Active",
      targeting: { geo_locations: { countries: ["US"] } },
      placements: {
        publisher_platforms: ["facebook"],
        facebook_positions: ["feed"],
      },
    },
    {
      id: randomUUID(),
      workspaceId: workspace,
      campaignId,
      name: "Archived",
      targeting: {},
      placements: {},
      archivedAt: new Date("2026-10-25T00:00:00Z"),
    },
  ]);
  await db.insert(schema.advertisingAds).values([
    {
      id: adId,
      workspaceId: workspace,
      campaignId,
      adSetId,
      name: "Ready image",
      creativeReference: mediaId,
      creativeVersion: "5",
      pageId: "page-1",
      message: "Synthetic ad",
      destinationUrl: "https://example.test/landing",
    },
    {
      id: randomUUID(),
      workspaceId: workspace,
      campaignId,
      adSetId,
      name: "Archived child",
      archivedAt: new Date("2026-10-25T00:00:00Z"),
    },
  ]);
  await client.query(
    `
    INSERT INTO creative_media (
      id, workspace_id, created_by, object_key, storage_version, context,
      declared_bytes, byte_size, mime, checksum_sha256, width, height,
      status, upload_state, quota_state, expires_at, version
    ) VALUES ($1, $2, $3, $4, 'synthetic-version', 'product_image',
      32, 32, 'image/png', repeat('a', 64), 16, 16,
      'ready', 'complete', 'committed', now() + interval '1 hour', 5)
  `,
    [
      mediaId,
      workspace,
      owner,
      `creative/private/${workspace}/uploads/${mediaId}`,
    ],
  );

  const runOwner = <T>(run: (tx: AppTx) => Promise<T>) =>
    withWorkspaceMutationInDb(db, actor, workspace, "owner", (tx) => run(tx));
  const snapshot = await runOwner(async (tx) => {
    const detail = await getCampaign(tx, workspace, campaignId);
    if (!detail.account) throw new Error("fixture account missing");
    return {
      schemaVersion: 1,
      campaign: {
        id: detail.id,
        workspaceId: detail.workspaceId,
        accountId: detail.accountId,
        name: detail.name,
        objective: detail.objective,
        lifecycle:
          detail.lifecycle as CampaignSnapshot["campaign"]["lifecycle"],
        revision: detail.revision,
        budgetMode:
          detail.budgetMode as CampaignSnapshot["campaign"]["budgetMode"],
        amountMinor: detail.amountMinor?.toString() ?? null,
        currency: detail.currency,
        startsAt: detail.startsAt?.toISOString() ?? null,
        endsAt: detail.endsAt?.toISOString() ?? null,
        timezone: detail.displayTimezone,
      },
      account: {
        id: detail.account.id,
        provider: "meta" as const,
        externalAccountId: detail.account.externalAccountId,
        name: detail.account.name,
        currency: detail.account.currency,
        timezone: detail.account.providerTimezone,
        revision: detail.account.revision,
        ...projectCampaignBudgetLimits(detail.account.capabilities),
        trafficOptimizationGoal: detail.account.capabilities
          .trafficOptimizationGoal as string,
        trafficBillingEvent: detail.account.capabilities
          .trafficBillingEvent as string,
        trafficPromotedObject: null,
      },
      adSets: detail.adSets
        .filter((set) => !set.archivedAt)
        .map((set) => ({
          id: set.id,
          name: set.name,
          targeting: set.targeting,
          placements: set.placements,
          startsAt: set.startsAt?.toISOString() ?? null,
          endsAt: set.endsAt?.toISOString() ?? null,
          ads: set.ads
            .filter((ad) => !ad.archivedAt)
            .map((ad) => ({
              id: ad.id,
              name: ad.name,
              creativeReference: ad.creativeReference,
              creativeVersion: ad.creativeVersion,
              providerImageHash: ad.providerImageHash,
              pageId: ad.pageId,
              message: ad.message,
              destinationUrl: ad.destinationUrl,
            })),
        })),
    } satisfies CampaignSnapshot;
  });
  const provider = createMetaProvider(
    { appId: "synthetic-test-app", appSecret: "synthetic-test-secret" },
    async () => {
      throw new Error("offline review fixture must not perform HTTP");
    },
  );
  const createReview = (inputSnapshot = snapshot, id = randomUUID()) =>
    runOwner((tx) =>
      createAdvertisingReview(tx, {
        actor,
        workspaceId: workspace,
        campaignId,
        id,
        snapshot: inputSnapshot,
        buildProviderSteps: (current) => provider.buildPausedSteps(current),
        dependencyVersions: {},
        connectionRevision: 4,
      }),
    );
  const memberActor = {
    userId: userId(member),
    clerkUserId: `budget-member-${member}`,
    sessionId: `session-${member}`,
  } as Actor;
  return {
    client,
    db,
    actor,
    memberActor,
    workspace,
    accountId,
    connectionId,
    campaignId,
    adSetId,
    adId,
    mediaId,
    snapshot,
    provider,
    runOwner,
    createReview,
  };
}

async function counts(client: PGlite, workspace: string) {
  const result = await client.query<{
    reviews: string;
    operations: string;
    steps: string;
    audits: string;
  }>(
    `
    SELECT
      (SELECT count(*) FROM advertising_reviews WHERE workspace_id = $1)::text AS reviews,
      (SELECT count(*) FROM advertising_operations WHERE workspace_id = $1)::text AS operations,
      (SELECT count(*) FROM advertising_operation_steps WHERE workspace_id = $1)::text AS steps,
      (SELECT count(*) FROM identity_audit_events WHERE workspace_id = $1)::text AS audits
  `,
    [workspace],
  );
  return result.rows[0];
}

describe("Advertising locked budget review persistence (embedded PGlite adapter)", () => {
  it.each(["daily", "lifetime"] as const)(
    "reconstructs %s budgets through both projections and hashes persisted limits",
    async (budgetMode) => {
      const f = await fixture(budgetMode);
      try {
        const review = await f.createReview();
        const canonical =
          review.canonicalSnapshot as unknown as CampaignSnapshot;
        expect(canonical.campaign.budgetMode).toBe(budgetMode);
        expect(canonical.campaign.amountMinor).toBe("12345678901");
        expect(canonical.account).toMatchObject({
          id: f.accountId,
          revision: 3,
          minimumDailyMinor: "0001",
          minimumLifetimeMinor: "100",
          maximumBudgetMinor: "999999999999999999999",
        });
        const parents = await f.client.query<{
          connection_id: string;
          account_revision: string;
          connection_revision: string;
        }>(
          `
        SELECT a.connection_id, a.account_revision::text, c.connection_revision::text
          FROM advertising_accounts a
          JOIN advertising_connections c ON c.workspace_id = a.workspace_id AND c.id = a.connection_id
         WHERE a.workspace_id = $1 AND a.id = $2
      `,
          [f.workspace, f.accountId],
        );
        expect(parents.rows[0]).toMatchObject({
          connection_id: f.connectionId,
          account_revision: "3",
          connection_revision: "4",
        });
        expect(canonical.adSets).toHaveLength(1);
        expect(canonical.adSets[0]?.ads).toHaveLength(1);
        expect(review.snapshotHash).toBe(
          reviewSnapshotHash({
            kind: "create_paused",
            snapshot: canonical,
            dependencyVersions: review.dependencyVersions as Record<
              string,
              unknown
            >,
            accountRevision: canonical.account.revision,
            connectionRevision: 4,
          }),
        );
        const dependency = review.dependencyVersions as {
          advertisingExecution: {
            providerSteps: Array<{
              kind: string;
              body: Record<string, unknown>;
            }>;
          };
        };
        const campaignStep = dependency.advertisingExecution.providerSteps.find(
          (step) => step.kind === "campaign",
        );
        expect(campaignStep?.body).toMatchObject({
          [budgetMode === "daily" ? "daily_budget" : "lifetime_budget"]:
            "12345678901",
          status: "PAUSED",
        });
        expect(campaignStep?.body).not.toHaveProperty(
          budgetMode === "daily" ? "lifetime_budget" : "daily_budget",
        );
        for (const adSetStep of dependency.advertisingExecution.providerSteps.filter(
          (step) => step.kind === "ad_set",
        )) {
          expect(adSetStep.body).not.toHaveProperty("daily_budget");
          expect(adSetStep.body).not.toHaveProperty("lifetime_budget");
        }
        expect((await counts(f.client, f.workspace))?.audits).toBe("1");
      } finally {
        databases.release(f.client);
      }
    },
  );

  it.each([
    [
      "account revision change",
      { minimumDailyMinor: "2", maximumBudgetMinor: "999999999999999999999" },
      4,
    ],
    [
      "valid capability change without revision",
      { minimumDailyMinor: "2", maximumBudgetMinor: "999999999999999999999" },
      3,
    ],
    [
      "missing selected limit",
      { maximumBudgetMinor: "999999999999999999999" },
      3,
    ],
    [
      "malformed selected limit",
      { minimumDailyMinor: 2, maximumBudgetMinor: "999999999999999999999" },
      3,
    ],
  ] as const)(
    "keeps a prior review and evidence unchanged after %s",
    async (_name, replacement, revision) => {
      const f = await fixture();
      try {
        const prior = await f.createReview();
        const beforeCounts = await counts(f.client, f.workspace);
        await f.db
          .update(schema.advertisingAccounts)
          .set({
            capabilities: {
              trafficOptimizationGoal: "LINK_CLICKS",
              trafficBillingEvent: "IMPRESSIONS",
              ...replacement,
            },
            revision,
          })
          .where(
            and(
              eq(schema.advertisingAccounts.workspaceId, f.workspace),
              eq(schema.advertisingAccounts.id, f.accountId),
            ),
          );
        await expect(f.createReview(f.snapshot)).rejects.toThrow();
        const current = await f.client.query<{
          invalidated_at: Date | null;
          snapshot_hash: string;
        }>(
          "SELECT invalidated_at, snapshot_hash FROM advertising_reviews WHERE workspace_id = $1 AND id = $2",
          [f.workspace, prior.id],
        );
        expect(current.rows[0]).toMatchObject({
          invalidated_at: null,
          snapshot_hash: prior.snapshotHash,
        });
        expect(await counts(f.client, f.workspace)).toEqual(beforeCounts);
      } finally {
        databases.release(f.client);
      }
    },
  );

  it("rejects a persisted amount outside locked provider limits before mutating review evidence", async () => {
    const f = await fixture();
    try {
      const prior = await f.createReview();
      const beforeCounts = await counts(f.client, f.workspace);
      await f.db
        .update(schema.advertisingAccounts)
        .set({
          capabilities: {
            trafficOptimizationGoal: "LINK_CLICKS",
            trafficBillingEvent: "IMPRESSIONS",
            minimumDailyMinor: "999999999999",
            minimumLifetimeMinor: "100",
            maximumBudgetMinor: "999999999999999999999",
          },
        })
        .where(
          and(
            eq(schema.advertisingAccounts.workspaceId, f.workspace),
            eq(schema.advertisingAccounts.id, f.accountId),
          ),
        );
      const current = {
        ...f.snapshot,
        account: { ...f.snapshot.account, minimumDailyMinor: "999999999999" },
      };
      await expect(f.createReview(current)).rejects.toThrow();
      const reviewRows = await f.client.query<{ invalidated_at: Date | null }>(
        "SELECT invalidated_at FROM advertising_reviews WHERE workspace_id = $1 AND id = $2",
        [f.workspace, prior.id],
      );
      expect(reviewRows.rows[0]?.invalidated_at).toBeNull();
      expect(await counts(f.client, f.workspace)).toEqual(beforeCounts);
    } finally {
      databases.release(f.client);
    }
  });

  it("invalidates on a real budget edit, rejects stale confirmation, then confirms/replays once", async () => {
    const f = await fixture();
    try {
      const stale = await f.createReview();
      const edited = await f.runOwner((tx) =>
        updateCampaign(tx, f.workspace, f.campaignId, 7, {
          budgetMode: "lifetime",
          amount: "20.00",
          currency: "USD",
        }),
      );
      expect(edited.revision).toBe(8);
      const oldReview = await f.client.query<{ invalidated_at: Date | null }>(
        "SELECT invalidated_at FROM advertising_reviews WHERE workspace_id = $1 AND id = $2",
        [f.workspace, stale.id],
      );
      expect(oldReview.rows[0]?.invalidated_at).toBeInstanceOf(Date);
      const beforeStaleConfirm = await counts(f.client, f.workspace);
      await expect(
        f.runOwner((tx) =>
          enqueueAdvertisingOperation(tx, {
            actor: f.actor,
            workspaceId: f.workspace,
            campaignId: f.campaignId,
            reviewId: stale.id,
            snapshotHash: stale.snapshotHash,
            requestKey: "stale-budget-confirm-key",
            operationId: randomUUID(),
          }),
        ),
      ).rejects.toThrow();
      expect(await counts(f.client, f.workspace)).toEqual(beforeStaleConfirm);

      const freshSnapshot = await f.runOwner(async (tx) => {
        const detail = await getCampaign(tx, f.workspace, f.campaignId);
        if (!detail.account) throw new Error("fixture account missing");
        return {
          ...f.snapshot,
          campaign: {
            ...f.snapshot.campaign,
            name: detail.name,
            revision: detail.revision,
            budgetMode: detail.budgetMode as "daily" | "lifetime",
            amountMinor: detail.amountMinor?.toString() ?? null,
            currency: detail.currency,
          },
        };
      });
      const fresh = await f.createReview(freshSnapshot);
      const input = {
        actor: f.actor,
        workspaceId: f.workspace,
        campaignId: f.campaignId,
        reviewId: fresh.id,
        snapshotHash: fresh.snapshotHash,
        requestKey: "fresh-budget-confirm-key",
        operationId: randomUUID(),
      };
      const first = await f.runOwner((tx) =>
        enqueueAdvertisingOperation(tx, input),
      );
      const afterFirst = await counts(f.client, f.workspace);
      const replay = await f.runOwner((tx) =>
        enqueueAdvertisingOperation(tx, {
          ...input,
          operationId: randomUUID(),
        }),
      );
      expect(replay.id).toBe(first.id);
      expect(await counts(f.client, f.workspace)).toEqual(afterFirst);
      await expect(
        f.runOwner((tx) =>
          enqueueAdvertisingOperation(tx, {
            ...input,
            snapshotHash: "f".repeat(64),
            operationId: randomUUID(),
          }),
        ),
      ).rejects.toThrow();
      expect(await counts(f.client, f.workspace)).toEqual(afterFirst);
      const operation = await f.client.query<{ snapshot: CampaignSnapshot }>(
        "SELECT snapshot FROM advertising_operations WHERE workspace_id = $1 AND id = $2",
        [f.workspace, first.id],
      );
      expect(operation.rows[0]?.snapshot.campaign.budgetMode).toBe("lifetime");
      expect(
        (
          await f.client.query(
            "SELECT id FROM advertising_operation_steps WHERE workspace_id = $1 AND operation_id = $2",
            [f.workspace, first.id],
          )
        ).rows.length,
      ).toBeGreaterThan(0);
    } finally {
      databases.release(f.client);
    }
  });

  it("rejects a mismatched snapshot account without persistence", async () => {
    const f = await fixture();
    try {
      const before = await counts(f.client, f.workspace);
      const mismatched = {
        ...f.snapshot,
        account: { ...f.snapshot.account, id: randomUUID() },
      };
      await expect(f.createReview(mismatched)).rejects.toThrow();
      expect(await counts(f.client, f.workspace)).toEqual(before);
    } finally {
      databases.release(f.client);
    }
  });

  it("keeps owner-only review construction neutral for a member and a foreign workspace", async () => {
    const f = await fixture();
    try {
      const before = await counts(f.client, f.workspace);
      await expect(
        withWorkspaceMutationInDb(
          f.db,
          f.memberActor,
          f.workspace,
          "owner",
          async (tx) =>
            createAdvertisingReview(tx, {
              actor: f.memberActor,
              workspaceId: f.workspace,
              campaignId: f.campaignId,
              id: randomUUID(),
              snapshot: f.snapshot,
              buildProviderSteps: (current) =>
                f.provider.buildPausedSteps(current),
              dependencyVersions: {},
              connectionRevision: 4,
            }),
        ),
      ).rejects.toThrow();
      await expect(
        withWorkspaceMutationInDb(
          f.db,
          f.actor,
          randomUUID(),
          "owner",
          async () => null,
        ),
      ).rejects.toThrow();
      expect(await counts(f.client, f.workspace)).toEqual(before);
    } finally {
      databases.release(f.client);
    }
  });
});
