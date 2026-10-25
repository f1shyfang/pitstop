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
  AdvertisingDependencyUnavailableError,
  formatMinorUnits,
  parseMoneyToMinorUnits,
  validateDestinationUrl,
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
export type CampaignUpdateInput = Omit<CampaignDraftInput, "name"> & {
  name?: string;
  acknowledgeBudgetClear?: boolean;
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

export type AdSetUpdateInput = AdSetDraftInput;
export type AdUpdateInput = AdDraftInput;

const dateOrNull = (value: string | null | undefined) =>
  value ? new Date(value) : null;

function getBudgetValues(
  input: CampaignDraftInput,
  account: typeof advertisingAccounts.$inferSelect | null,
) {
  const hasAny = Boolean(input.amount || input.budgetMode);
  if (!account && (hasAny || input.currency))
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
  if (hasAny && (!input.amount || !input.budgetMode || !account))
    throw new AdvertisingValidationError([
      {
        path: "budgetAmount",
        code: "incomplete_budget",
        message:
          "Leave all budget fields empty or provide a verified account, mode and amount.",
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
    currency: hasAny ? (account?.currency ?? null) : null,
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
  requireConnectedIds: Array<string | null | undefined> = accountIds,
) {
  const ids = [
    ...new Set(accountIds.filter((id): id is string => Boolean(id))),
  ].sort();
  const connectedIds = new Set(
    requireConnectedIds.filter((id): id is string => Boolean(id)),
  );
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
    locked.some(
      (account) =>
        connectedIds.has(account.id) && account.state !== "connected",
    )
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
  input: CampaignUpdateInput,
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
  const requestedAccountId =
    input.accountId === undefined ? discovered.accountId : input.accountId;
  const isNewAttachment =
    requestedAccountId !== discovered.accountId && requestedAccountId !== null;
  const accounts = await lockAccounts(
    tx,
    workspaceId,
    [discovered.accountId, requestedAccountId],
    isNewAttachment ? [requestedAccountId] : [],
  );
  const current = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (current.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  const account = requestedAccountId
    ? (accounts.get(requestedAccountId) ?? null)
    : null;
  const oldAccount = discovered.accountId
    ? (accounts.get(discovered.accountId) ?? null)
    : null;
  const previousBudgetMode =
    current.budgetMode === "daily" || current.budgetMode === "lifetime"
      ? current.budgetMode
      : null;
  let effectiveBudgetMode: CampaignDraftInput["budgetMode"] =
    input.budgetMode === undefined ? previousBudgetMode : input.budgetMode;
  let effectiveAmount = input.amount;
  if (
    effectiveAmount === undefined &&
    current.amountMinor !== null &&
    oldAccount
  )
    effectiveAmount = formatMinorUnits(
      current.amountMinor.toString(),
      oldAccount.minorUnitExponent,
    );
  const accountChanged = requestedAccountId !== current.accountId;
  const currencyChanged =
    accountChanged &&
    (oldAccount?.currency ?? null) !== (account?.currency ?? null);
  if (currencyChanged && effectiveAmount) {
    if (!input.acknowledgeBudgetClear)
      throw new AdvertisingValidationError([
        {
          path: "acknowledgeBudgetClear",
          code: "budget_clear_acknowledgement_required",
          message:
            "Changing to a different currency requires explicit confirmation to clear the existing budget.",
        },
      ]);
    effectiveAmount = null;
    effectiveBudgetMode = null;
  }
  if (!account && effectiveAmount) {
    if (!input.acknowledgeBudgetClear)
      throw new AdvertisingValidationError([
        {
          path: "acknowledgeBudgetClear",
          code: "budget_clear_acknowledgement_required",
          message:
            "Detaching this account requires explicit confirmation to clear the existing budget.",
        },
      ]);
    effectiveAmount = null;
    effectiveBudgetMode = null;
  }
  const budget = getBudgetValues(
    {
      ...input,
      name: input.name ?? current.name,
      accountId: requestedAccountId,
      budgetMode: effectiveBudgetMode,
      amount: effectiveAmount,
      currency: account?.currency ?? null,
    },
    account,
  );
  const [updated] = await tx
    .update(advertisingCampaigns)
    .set({
      accountId: account?.id ?? null,
      name: input.name?.trim() ?? current.name,
      objective:
        input.objective === undefined ? current.objective : input.objective,
      ...budget,
      startsAt:
        input.startsAt === undefined
          ? current.startsAt
          : dateOrNull(input.startsAt),
      endsAt:
        input.endsAt === undefined ? current.endsAt : dateOrNull(input.endsAt),
      displayTimezone:
        input.timezone === undefined
          ? accountChanged
            ? (account?.providerTimezone ?? null)
            : current.displayTimezone
          : input.timezone,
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

export async function archiveCampaign(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  expectedRevision: number,
) {
  const current = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (current.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  const [archived] = await tx
    .update(advertisingCampaigns)
    .set({
      lifecycle: "archived",
      archivedAt: new Date(),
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
  if (!archived) throw conflict("Campaign changed. Refresh and try again.");
  await tx
    .update(advertisingReviews)
    .set({ invalidatedAt: new Date() })
    .where(
      and(
        eq(advertisingReviews.workspaceId, workspaceId),
        eq(advertisingReviews.campaignId, campaignId),
      ),
    );
  return archived;
}

export async function createAdSet(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  expectedRevision: number,
  input: AdSetDraftInput,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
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

export async function updateAdSet(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  expectedRevision: number,
  adSetId: string,
  input: AdSetUpdateInput,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  const [updated] = await tx
    .update(advertisingAdSets)
    .set({
      name: input.name.trim(),
      targeting: input.targeting ?? {},
      placements: input.placements ?? {},
      startsAt: dateOrNull(input.startsAt),
      endsAt: dateOrNull(input.endsAt),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
        eq(advertisingAdSets.id, adSetId),
      ),
    )
    .returning();
  if (!updated) throw notFound();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return updated;
}

export async function createAd(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  adSetId: string,
  expectedRevision: number,
  input: AdDraftInput,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  assertAdInput(input);
  if (input.creativeReference)
    throw new AdvertisingDependencyUnavailableError(
      "Creative approval and workspace lookup",
    );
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

export async function updateAd(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  adSetId: string,
  adId: string,
  expectedRevision: number,
  input: AdUpdateInput,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  assertAdInput(input);
  if (input.creativeReference)
    throw new AdvertisingDependencyUnavailableError(
      "Creative approval and workspace lookup",
    );
  const [updated] = await tx
    .update(advertisingAds)
    .set({ ...input, name: input.name.trim(), updatedAt: new Date() })
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
        eq(advertisingAds.adSetId, adSetId),
        eq(advertisingAds.id, adId),
      ),
    )
    .returning();
  if (!updated) throw notFound();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return updated;
}

function assertAdInput(input: AdDraftInput) {
  if (!input.destinationUrl) return;
  const issues = validateDestinationUrl(input.destinationUrl);
  if (issues.length) throw new AdvertisingValidationError(issues);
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
