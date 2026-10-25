import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { conflict, notFound } from "@/lib/api/errors";
import {
  advertisingAccounts,
  advertisingAdSets,
  advertisingAds,
  advertisingCampaigns,
  advertisingConnections,
  advertisingReviews,
} from "./schema";
import {
  AdvertisingValidationError,
  parseMoneyToMinorUnits,
} from "../domain/advertising";

export type CampaignDraftInput = {
  name: string;
  objective?: string | null;
  accountId?: string | null;
  budgetMode?: "daily" | "lifetime" | null;
  amount?: string | null;
  currency?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  timezone?: string | null;
};

export type AdSetDraftInput = {
  name: string;
  targeting?: Record<string, unknown>;
  placements?: Record<string, unknown>;
  startsAt?: string | null;
  endsAt?: string | null;
};

export type AdDraftInput = {
  name: string;
  creativeReference?: string | null;
  creativeVersion?: string | null;
  providerImageHash?: string | null;
  pageId?: string | null;
  message?: string | null;
  destinationUrl?: string | null;
};

const dateOrNull = (value: string | null | undefined) =>
  value ? new Date(value) : null;

function getBudgetValues(
  input: CampaignDraftInput,
  account: typeof advertisingAccounts.$inferSelect | null,
) {
  if (!account && (input.amount || input.currency))
    throw new AdvertisingValidationError([
      {
        path: "budgetAmount",
        code: "account_required",
        message:
          "Attach a verified ad account before entering a currency or budget amount.",
      },
    ]);
  if (account && input.currency && input.currency !== account.currency)
    throw new AdvertisingValidationError([
      {
        path: "currency",
        code: "currency_mismatch",
        message: "Campaign currency must match the selected ad account.",
      },
    ]);
  if (input.amount && !input.budgetMode)
    throw new AdvertisingValidationError([
      {
        path: "budgetMode",
        code: "required",
        message: "Choose a daily or lifetime budget mode.",
      },
    ]);
  return {
    budgetMode: input.budgetMode ?? null,
    amountMinor:
      input.amount && account
        ? BigInt(
            parseMoneyToMinorUnits(input.amount, account.minorUnitExponent),
          )
        : null,
    currency: account?.currency ?? null,
  };
}

async function requireDraftCampaign(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
) {
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${workspaceId} and id = ${campaignId} for update`,
  );
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspaceId),
        eq(advertisingCampaigns.id, campaignId),
      ),
    )
    .limit(1);
  if (!campaign) throw notFound();
  if (campaign.lifecycle !== "draft")
    throw conflict("Only an unattached draft campaign can be changed.");
  return campaign;
}

async function lockAccounts(
  tx: AppTx,
  workspaceId: string,
  accountIds: Array<string | null | undefined>,
) {
  const ids = [
    ...new Set(accountIds.filter((id): id is string => Boolean(id))),
  ].sort();
  if (!ids.length)
    return new Map<string, typeof advertisingAccounts.$inferSelect>();
  const accounts = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, workspaceId),
        inArray(advertisingAccounts.id, ids),
      ),
    );
  if (accounts.length !== ids.length) throw notFound();
  const connectionIds = [
    ...new Set(accounts.map((account) => account.connectionId)),
  ].sort();
  for (const connectionId of connectionIds)
    await tx.execute(
      sql`select id from advertising_connections where workspace_id = ${workspaceId} and id = ${connectionId} for update`,
    );
  for (const id of ids)
    await tx.execute(
      sql`select id from advertising_accounts where workspace_id = ${workspaceId} and id = ${id} for update`,
    );
  const locked = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, workspaceId),
        inArray(advertisingAccounts.id, ids),
      ),
    );
  if (
    locked.length !== ids.length ||
    locked.some((account) => account.state !== "connected")
  )
    throw notFound();
  return new Map(locked.map((account) => [account.id, account]));
}

export async function listCampaigns(tx: AppTx, workspaceId: string) {
  return tx
    .select()
    .from(advertisingCampaigns)
    .where(eq(advertisingCampaigns.workspaceId, workspaceId))
    .orderBy(asc(advertisingCampaigns.updatedAt), asc(advertisingCampaigns.id));
}

export async function getCampaign(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
) {
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspaceId),
        eq(advertisingCampaigns.id, campaignId),
      ),
    )
    .limit(1);
  if (!campaign) throw notFound();
  const adSets = await tx
    .select()
    .from(advertisingAdSets)
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
      ),
    )
    .orderBy(asc(advertisingAdSets.id));
  const ads = await tx
    .select()
    .from(advertisingAds)
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
      ),
    )
    .orderBy(asc(advertisingAds.id));
  return {
    ...campaign,
    adSets: adSets.map((set) => ({
      ...set,
      ads: ads.filter((ad) => ad.adSetId === set.id),
    })),
  };
}

export async function createCampaign(
  tx: AppTx,
  workspaceId: string,
  input: CampaignDraftInput,
) {
  const accounts = await lockAccounts(tx, workspaceId, [input.accountId]);
  const account = input.accountId
    ? (accounts.get(input.accountId) ?? null)
    : null;
  const budget = getBudgetValues(input, account);
  const [campaign] = await tx
    .insert(advertisingCampaigns)
    .values({
      workspaceId,
      accountId: account?.id ?? null,
      name: input.name.trim(),
      objective: input.objective ?? null,
      lifecycle: "draft",
      ...budget,
      startsAt: dateOrNull(input.startsAt),
      endsAt: dateOrNull(input.endsAt),
      displayTimezone: input.timezone ?? account?.providerTimezone ?? null,
    })
    .returning();
  return campaign;
}

export async function updateCampaign(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  expectedRevision: number,
  input: CampaignDraftInput,
) {
  const [discovered] = await tx
    .select({ accountId: advertisingCampaigns.accountId })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspaceId),
        eq(advertisingCampaigns.id, campaignId),
      ),
    )
    .limit(1);
  if (!discovered) throw notFound();
  const accounts = await lockAccounts(tx, workspaceId, [
    discovered.accountId,
    input.accountId,
  ]);
  const current = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (current.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  const account = input.accountId
    ? (accounts.get(input.accountId) ?? null)
    : null;
  const budget = getBudgetValues(input, account);
  const [updated] = await tx
    .update(advertisingCampaigns)
    .set({
      accountId: account?.id ?? null,
      name: input.name.trim(),
      objective: input.objective ?? null,
      ...budget,
      startsAt: dateOrNull(input.startsAt),
      endsAt: dateOrNull(input.endsAt),
      displayTimezone: input.timezone ?? account?.providerTimezone ?? null,
      revision: current.revision + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspaceId),
        eq(advertisingCampaigns.id, campaignId),
        eq(advertisingCampaigns.revision, expectedRevision),
      ),
    )
    .returning();
  if (!updated) throw conflict("Campaign changed. Refresh and try again.");
  await tx
    .update(advertisingReviews)
    .set({ invalidatedAt: new Date() })
    .where(
      and(
        eq(advertisingReviews.workspaceId, workspaceId),
        eq(advertisingReviews.campaignId, campaignId),
      ),
    );
  return updated;
}

export async function createAdSet(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  input: AdSetDraftInput,
) {
  await requireDraftCampaign(tx, workspaceId, campaignId);
  const existing = await tx
    .select({ id: advertisingAdSets.id })
    .from(advertisingAdSets)
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
      ),
    );
  if (existing.length >= 100)
    throw conflict("A campaign can contain at most 100 ad sets.");
  const [created] = await tx
    .insert(advertisingAdSets)
    .values({
      workspaceId,
      campaignId,
      name: input.name.trim(),
      targeting: input.targeting ?? {},
      placements: input.placements ?? {},
      startsAt: dateOrNull(input.startsAt),
      endsAt: dateOrNull(input.endsAt),
    })
    .returning();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return created;
}

export async function createAd(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  adSetId: string,
  input: AdDraftInput,
) {
  await requireDraftCampaign(tx, workspaceId, campaignId);
  const [adSet] = await tx
    .select({ id: advertisingAdSets.id })
    .from(advertisingAdSets)
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
        eq(advertisingAdSets.id, adSetId),
      ),
    )
    .limit(1);
  if (!adSet) throw notFound();
  const existing = await tx
    .select({ id: advertisingAds.id })
    .from(advertisingAds)
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
        eq(advertisingAds.adSetId, adSetId),
      ),
    );
  const [campaignAds] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(advertisingAds)
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
      ),
    );
  if (existing.length >= 100 || campaignAds.count >= 500)
    throw conflict(
      "The ad set or campaign has reached its supported ad limit.",
    );
  const [created] = await tx
    .insert(advertisingAds)
    .values({
      workspaceId,
      campaignId,
      adSetId,
      ...input,
      name: input.name.trim(),
    })
    .returning();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return created;
}

async function bumpCampaignRevision(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
) {
  await tx
    .update(advertisingCampaigns)
    .set({
      revision: sql`${advertisingCampaigns.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspaceId),
        eq(advertisingCampaigns.id, campaignId),
      ),
    );
  await tx
    .update(advertisingReviews)
    .set({ invalidatedAt: new Date() })
    .where(
      and(
        eq(advertisingReviews.workspaceId, workspaceId),
        eq(advertisingReviews.campaignId, campaignId),
      ),
    );
}
