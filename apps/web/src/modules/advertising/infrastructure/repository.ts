import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { conflict, notFound } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  CreativeAssetUnavailableError,
  createCreativeAssetPort,
} from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";
import {
  AdvertisingDependencyUnavailableError,
  AdvertisingValidationError,
  currencyMinorUnitExponent,
  formatMinorUnits,
  parseMoneyToMinorUnits,
  validateDestinationUrl,
} from "../domain/advertising";
import {
  advertisingAccounts,
  advertisingAdSets,
  advertisingAds,
  advertisingCampaigns,
  advertisingConnections,
  advertisingReviews,
} from "./schema";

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

const creativeAssets = createCreativeAssetPort();
const adImageConstraints = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] as const,
  maxBytes: 10 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
};

async function withValidatedAdAsset<T>(
  tx: AppTx,
  workspaceId: string,
  input: AdDraftInput,
  persist: (creativeVersion: string | null) => Promise<T>,
): Promise<T> {
  if (!input.creativeReference) {
    if (input.creativeVersion)
      throw new AdvertisingValidationError([
        {
          path: "creativeVersion",
          code: "orphan_version",
          message: "Select a ready image asset before setting its version.",
        },
      ]);
    return persist(null);
  }
  if (!input.creativeVersion)
    throw new AdvertisingValidationError([
      {
        path: "creativeVersion",
        code: "required",
        message:
          "Refresh the selected image asset and choose its current version.",
      },
    ]);
  try {
    return await creativeAssets.withReadyAssets(
      tx,
      [
        {
          workspaceId: brandWorkspaceId(workspaceId),
          assetId: input.creativeReference,
          usage: "advertising",
          expectedVersion: input.creativeVersion,
          constraints: adImageConstraints,
        },
      ],
      async ([asset]) => {
        if (!asset)
          throw new AdvertisingDependencyUnavailableError(
            "Creative asset validation",
          );
        return persist(asset.version);
      },
    );
  } catch (error) {
    if (!(error instanceof CreativeAssetUnavailableError)) throw error;
    throw new AdvertisingValidationError([
      {
        path: "creativeReference",
        code: "unavailable",
        message:
          "The selected image is unavailable. Refresh the images and choose a current version.",
      },
    ]);
  }
}

function getBudgetValues(
  input: CampaignDraftInput,
  account: typeof advertisingAccounts.$inferSelect | null,
) {
  const hasAmount = input.amount !== undefined && input.amount !== null;
  const hasMode = input.budgetMode !== undefined && input.budgetMode !== null;
  const hasCurrency = input.currency !== undefined && input.currency !== null;
  const hasAny = hasAmount || hasMode;
  if (account && input.currency && input.currency !== account.currency)
    throw new AdvertisingValidationError([
      {
        path: "currency",
        code: "currency_mismatch",
        message: "Campaign currency must match the selected ad account.",
      },
    ]);
  if (!hasAny) {
    if (!account && hasCurrency)
      throw new AdvertisingValidationError([
        {
          path: "budgetAmount",
          code: "incomplete_budget",
          message:
            "Provide a budget mode and amount with the selected currency, or leave the budget empty.",
        },
      ]);
    return { budgetMode: null, amountMinor: null, currency: null };
  }
  if (hasAmount && !hasMode)
    throw new AdvertisingValidationError([
      {
        path: "budgetMode",
        code: "required",
        message: "Choose a daily or lifetime budget mode.",
      },
    ]);
  if (hasAny && (!hasAmount || !hasMode || (!account && !hasCurrency)))
    throw new AdvertisingValidationError([
      {
        path: "budgetAmount",
        code: "incomplete_budget",
        message:
          "Leave every budget field empty or provide mode, amount and a recognized currency.",
      },
    ]);
  const exponent =
    account?.minorUnitExponent ??
    (input.currency ? currencyMinorUnitExponent(input.currency) : null);
  return {
    budgetMode: input.budgetMode ?? null,
    amountMinor:
      input.amount && exponent !== null
        ? BigInt(parseMoneyToMinorUnits(input.amount, exponent))
        : null,
    currency: hasAny ? (account?.currency ?? input.currency ?? null) : null,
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
  if (campaign.lifecycle !== "draft" || campaign.cancellationState !== "none")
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
  const [account] = campaign.accountId
    ? await tx
        .select({
          id: advertisingAccounts.id,
          externalAccountId: advertisingAccounts.externalAccountId,
          name: advertisingAccounts.name,
          currency: advertisingAccounts.currency,
          minorUnitExponent: advertisingAccounts.minorUnitExponent,
          providerTimezone: advertisingAccounts.providerTimezone,
          state: advertisingAccounts.state,
          revision: advertisingAccounts.revision,
          capabilities: advertisingAccounts.capabilities,
        })
        .from(advertisingAccounts)
        .where(
          and(
            eq(advertisingAccounts.workspaceId, workspaceId),
            eq(advertisingAccounts.id, campaign.accountId),
          ),
        )
        .limit(1)
    : [null];
  return {
    ...campaign,
    account: account ?? null,
    adSets: adSets.map((set) => ({
      ...set,
      ads: ads.filter((ad) => ad.adSetId === set.id),
    })),
  };
}

export async function resolveCampaignDraftMaterialInTransaction(
  tx: AppTx,
  workspaceId: string,
  input: CampaignDraftInput,
) {
  const accounts = await lockAccounts(tx, workspaceId, [input.accountId]);
  const account = input.accountId
    ? (accounts.get(input.accountId) ?? null)
    : null;
  const budget = getBudgetValues(input, account);
  return {
    accountId: account?.id ?? null,
    name: input.name.trim(),
    objective: input.objective ?? null,
    ...budget,
    startsAt: dateOrNull(input.startsAt),
    endsAt: dateOrNull(input.endsAt),
    displayTimezone: input.timezone ?? account?.providerTimezone ?? null,
  };
}

export async function createCampaign(
  tx: AppTx,
  workspaceId: string,
  input: CampaignDraftInput,
) {
  const material = await resolveCampaignDraftMaterialInTransaction(
    tx,
    workspaceId,
    input,
  );
  const [campaign] = await tx
    .insert(advertisingCampaigns)
    .values({ workspaceId, lifecycle: "draft", ...material })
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
  const currentExponent =
    oldAccount?.minorUnitExponent ??
    (current.currency ? currencyMinorUnitExponent(current.currency) : null);
  if (
    effectiveAmount === undefined &&
    current.amountMinor !== null &&
    currentExponent !== null
  )
    effectiveAmount = formatMinorUnits(
      current.amountMinor.toString(),
      currentExponent,
    );
  const accountChanged = requestedAccountId !== current.accountId;
  const currentCurrency = current.currency ?? oldAccount?.currency ?? null;
  const requestedCurrency =
    account?.currency ??
    (input.currency === undefined
      ? accountChanged && current.accountId
        ? null
        : currentCurrency
      : input.currency);
  const currencyChanged = currentCurrency !== requestedCurrency;
  if (currencyChanged && effectiveAmount && input.amount === undefined) {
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
    if (current.accountId && !input.acknowledgeBudgetClear)
      throw new AdvertisingValidationError([
        {
          path: "acknowledgeBudgetClear",
          code: "budget_clear_acknowledgement_required",
          message:
            "Detaching this account requires explicit confirmation to clear the existing budget.",
        },
      ]);
    if (current.accountId) {
      effectiveAmount = null;
      effectiveBudgetMode = null;
    }
  }
  const budget = getBudgetValues(
    {
      ...input,
      name: input.name ?? current.name,
      accountId: requestedAccountId,
      budgetMode: effectiveBudgetMode,
      amount: effectiveAmount,
      currency: requestedCurrency,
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
      // Reading a database timestamp through Date would drop submillisecond precision.
      ...(input.startsAt !== undefined
        ? { startsAt: dateOrNull(input.startsAt) }
        : {}),
      ...(input.endsAt !== undefined
        ? { endsAt: dateOrNull(input.endsAt) }
        : {}),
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
  beforeInsert?: (childId: string) => Promise<void>,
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
  const childId = beforeInsert ? randomUUID() : undefined;
  if (childId) await beforeInsert?.(childId);
  const [created] = await tx
    .insert(advertisingAdSets)
    .values({
      ...(childId ? { id: childId } : {}),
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
  await tx.execute(
    sql`select id from advertising_ad_sets where workspace_id = ${workspaceId} and campaign_id = ${campaignId} and id = ${adSetId} for update`,
  );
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
        sql`${advertisingAdSets.archivedAt} is null`,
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
  beforeInsert?: (childId: string) => Promise<void>,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  assertAdInput(input);
  if (input.providerImageHash)
    throw new AdvertisingValidationError([
      {
        path: "providerImageHash",
        code: "server_managed",
        message:
          "Provider image hashes are assigned by a verified upload and cannot be supplied by the browser.",
      },
    ]);
  const [adSet] = await tx
    .select({
      id: advertisingAdSets.id,
      archivedAt: advertisingAdSets.archivedAt,
    })
    .from(advertisingAdSets)
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
        eq(advertisingAdSets.id, adSetId),
      ),
    )
    .limit(1);
  if (!adSet || adSet.archivedAt) throw notFound();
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
  const created = await withValidatedAdAsset(
    tx,
    workspaceId,
    input,
    async (creativeVersion) => {
      const childId = beforeInsert ? randomUUID() : undefined;
      if (childId) await beforeInsert?.(childId);
      const [row] = await tx
        .insert(advertisingAds)
        .values({
          workspaceId,
          campaignId,
          adSetId,
          ...input,
          ...(childId ? { id: childId } : {}),
          creativeVersion,
          providerImageHash: null,
          name: input.name.trim(),
        })
        .returning();
      return row;
    },
  );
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
  if (input.providerImageHash)
    throw new AdvertisingValidationError([
      {
        path: "providerImageHash",
        code: "server_managed",
        message:
          "Provider image hashes are assigned by a verified upload and cannot be supplied by the browser.",
      },
    ]);
  const updated = await withValidatedAdAsset(
    tx,
    workspaceId,
    input,
    async (creativeVersion) => {
      const [row] = await tx
        .update(advertisingAds)
        .set({
          ...input,
          creativeVersion,
          providerImageHash: null,
          name: input.name.trim(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(advertisingAds.workspaceId, workspaceId),
            eq(advertisingAds.campaignId, campaignId),
            eq(advertisingAds.adSetId, adSetId),
            eq(advertisingAds.id, adId),
            sql`${advertisingAds.archivedAt} is null`,
          ),
        )
        .returning();
      return row;
    },
  );
  if (!updated) throw notFound();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return updated;
}

export async function archiveAdSet(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  adSetId: string,
  expectedRevision: number,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  await tx.execute(
    sql`select id from advertising_ad_sets where workspace_id = ${workspaceId} and campaign_id = ${campaignId} and id = ${adSetId} for update`,
  );
  const now = new Date();
  const [archived] = await tx
    .update(advertisingAdSets)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(advertisingAdSets.workspaceId, workspaceId),
        eq(advertisingAdSets.campaignId, campaignId),
        eq(advertisingAdSets.id, adSetId),
        sql`${advertisingAdSets.archivedAt} is null`,
      ),
    )
    .returning();
  if (!archived) throw notFound();
  await tx
    .update(advertisingAds)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
        eq(advertisingAds.adSetId, adSetId),
        sql`${advertisingAds.archivedAt} is null`,
      ),
    );
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return archived;
}

export async function archiveAd(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  adSetId: string,
  adId: string,
  expectedRevision: number,
) {
  const campaign = await requireDraftCampaign(tx, workspaceId, campaignId);
  if (campaign.revision !== expectedRevision)
    throw conflict("Campaign changed. Refresh and try again.");
  await tx.execute(
    sql`select id from advertising_ad_sets where workspace_id = ${workspaceId} and campaign_id = ${campaignId} and id = ${adSetId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_ads where workspace_id = ${workspaceId} and campaign_id = ${campaignId} and ad_set_id = ${adSetId} and id = ${adId} for update`,
  );
  const now = new Date();
  const [archived] = await tx
    .update(advertisingAds)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(advertisingAds.workspaceId, workspaceId),
        eq(advertisingAds.campaignId, campaignId),
        eq(advertisingAds.adSetId, adSetId),
        eq(advertisingAds.id, adId),
        sql`${advertisingAds.archivedAt} is null`,
      ),
    )
    .returning();
  if (!archived) throw notFound();
  await bumpCampaignRevision(tx, workspaceId, campaignId);
  return archived;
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
