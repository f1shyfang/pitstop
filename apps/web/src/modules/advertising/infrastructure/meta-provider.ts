import { createHash, createHmac } from "node:crypto";
import type { CampaignSnapshot, FieldIssue } from "../domain/advertising";
import {
  validateDestinationUrl,
  validateSchedule,
} from "../domain/advertising";
import type {
  AdvertisingProvider,
  ExpectedRemoteHierarchy,
  ProviderAvailability,
  ProviderBodyValue,
  ProviderDispatchStep,
  ProviderStepResult,
} from "../domain/provider";

const SUPPORTED_API_VERSION = "v26.0";
const GRAPH_ROOT = "https://graph.facebook.com";
const REQUEST_TIMEOUT_MS = 20_000;

export type MetaProviderConfig = {
  appId?: string;
  appSecret?: string;
  apiVersion?: string;
};

export type MetaHttpTransport = (
  url: URL,
  init: RequestInit,
) => Promise<Response>;

type MetaGraphError = {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    type?: string;
  };
};
type MetaId = {
  id?: string;
  success?: boolean;
  status?: string;
  configured_status?: string;
  effective_status?: string;
  account_id?: string;
  campaign_id?: string;
  adset_id?: string;
};
type MetaRemoteObject = MetaId & {
  name?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  start_time?: string;
  end_time?: string;
  creative?: { id?: string };
};

export function createMetaProvider(
  config: MetaProviderConfig,
  transport: MetaHttpTransport = fetch,
): AdvertisingProvider {
  const apiVersion = config.apiVersion ?? SUPPORTED_API_VERSION;
  const configured =
    Boolean(config.appId && config.appSecret) &&
    apiVersion === SUPPORTED_API_VERSION;
  const proof = (token: string) =>
    createHmac("sha256", config.appSecret ?? "")
      .update(token)
      .digest("hex");

  const call = async (
    token: string,
    step: { method: "POST"; path: string; body: Record<string, string> },
  ) => {
    if (!configured) throw new Error("Meta integration unavailable");
    const url = new URL(
      `${GRAPH_ROOT}/${apiVersion}/${step.path.replace(/^\/+/, "")}`,
    );
    const form = new URLSearchParams({
      ...step.body,
      access_token: token,
      appsecret_proof: proof(token),
    });
    return transport(url, {
      method: step.method,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  };

  return {
    availability(): ProviderAvailability {
      if (!configured)
        return {
          status: "unavailable",
          provider: "meta",
          reason:
            "Meta provider credentials or approved API version are not configured.",
        };
      return { status: "available", provider: "meta", apiVersion };
    },

    async preflight(snapshot: CampaignSnapshot): Promise<FieldIssue[]> {
      const issues: FieldIssue[] = [];
      const campaign = snapshot.campaign;
      const supported = campaign.objective === "OUTCOME_TRAFFIC";
      if (!configured)
        issues.push(
          issue(
            "provider",
            "provider_unavailable",
            "Meta Ads integration is not configured.",
          ),
        );
      if (campaign.accountId !== snapshot.account.id)
        issues.push(
          issue(
            "accountId",
            "account_mismatch",
            "The selected account does not match the campaign.",
          ),
        );
      if (!supported)
        issues.push(
          issue(
            "objective",
            "unsupported_objective",
            "Meta launch currently supports OUTCOME_TRAFFIC only.",
          ),
        );
      if (campaign.budgetMode !== "daily" && campaign.budgetMode !== "lifetime")
        issues.push(
          issue(
            "budgetMode",
            "required",
            "Choose one campaign-level daily or lifetime budget.",
          ),
        );
      if (!campaign.amountMinor || !/^\d+$/.test(campaign.amountMinor))
        issues.push(
          issue("amountMinor", "required", "Enter a verified campaign budget."),
        );
      if (campaign.currency !== snapshot.account.currency)
        issues.push(
          issue(
            "currency",
            "currency_mismatch",
            "Budget currency must match the verified account currency.",
          ),
        );
      if (snapshot.account.revision < 1)
        issues.push(
          issue(
            "account",
            "account_unverified",
            "Verify the account before reviewing a launch.",
          ),
        );
      issues.push(
        ...validateSchedule({
          startsAt: campaign.startsAt,
          endsAt: campaign.endsAt,
          timezone: campaign.timezone,
        }).map((x) => x),
      );
      if (campaign.timezone !== snapshot.account.timezone)
        issues.push(
          issue(
            "timezone",
            "timezone_mismatch",
            "Campaign schedule timezone must match the verified account timezone.",
          ),
        );
      const accountLimits = snapshot.account as CampaignSnapshot["account"] & {
        minimumDailyMinor?: string;
        minimumLifetimeMinor?: string;
        maximumBudgetMinor?: string;
        trafficOptimizationGoal?: string;
        trafficBillingEvent?: string;
      };
      const minimum =
        campaign.budgetMode === "daily"
          ? accountLimits.minimumDailyMinor
          : accountLimits.minimumLifetimeMinor;
      if (!minimum || !accountLimits.maximumBudgetMinor)
        issues.push(
          issue(
            "budget",
            "limits_unverified",
            "Meta budget limits have not been verified for this account; launch is blocked.",
          ),
        );
      else if (
        campaign.amountMinor &&
        (BigInt(campaign.amountMinor) < BigInt(minimum) ||
          BigInt(campaign.amountMinor) >
            BigInt(accountLimits.maximumBudgetMinor))
      )
        issues.push(
          issue(
            "amountMinor",
            "provider_budget_limit",
            "Budget is outside the verified provider limits.",
          ),
        );
      if (
        !accountLimits.trafficOptimizationGoal ||
        !accountLimits.trafficBillingEvent
      )
        issues.push(
          issue(
            "objective",
            "provider_capability_unverified",
            "The account's traffic optimization and billing fields have not been verified.",
          ),
        );
      if (snapshot.adSets.length < 1 || snapshot.adSets.length > 100)
        issues.push(
          issue("adSets", "ad_set_count", "Add between 1 and 100 ad sets."),
        );
      if (
        snapshot.adSets.reduce((total, group) => total + group.ads.length, 0) >
        500
      )
        issues.push(
          issue("ads", "ad_count", "A campaign may contain at most 500 ads."),
        );
      for (const set of snapshot.adSets) {
        if (set.ads.length < 1 || set.ads.length > 100)
          issues.push(
            issue(
              `adSets.${set.id}.ads`,
              "ad_count",
              "Each ad set needs between 1 and 100 ads.",
            ),
          );
        issues.push(
          ...validateMetaTargetingAndPlacements(
            set.targeting,
            set.placements,
            `adSets.${set.id}`,
          ),
        );
        for (const ad of set.ads) {
          if (
            !ad.providerImageHash ||
            !ad.pageId ||
            !ad.message ||
            !ad.destinationUrl
          )
            issues.push(
              issue(
                `ads.${ad.id}`,
                "creative_not_ready",
                "Creative must have an approved Meta image hash, Page, copy and destination URL.",
              ),
            );
          if (ad.destinationUrl)
            issues.push(
              ...validateDestinationUrl(ad.destinationUrl).map((x) => ({
                ...x,
                path: `ads.${ad.id}.${x.path}`,
              })),
            );
        }
        const effectiveStart = set.startsAt ?? campaign.startsAt;
        const effectiveEnd = set.endsAt ?? campaign.endsAt;
        if (
          !effectiveStart ||
          !effectiveEnd ||
          !hasExplicitOffset(effectiveStart) ||
          !hasExplicitOffset(effectiveEnd)
        )
          issues.push(
            issue(
              `adSets.${set.id}.schedule`,
              "invalid_inherited_schedule",
              "Ad set schedule must inherit or use explicit campaign schedule instants.",
            ),
          );
        else {
          const setStart = Date.parse(effectiveStart);
          const setEnd = Date.parse(effectiveEnd);
          if (
            !Number.isFinite(setStart) ||
            !Number.isFinite(setEnd) ||
            setStart >= setEnd
          )
            issues.push(
              issue(
                `adSets.${set.id}.schedule`,
                "invalid_ad_set_schedule",
                "Ad set end must be later than its start.",
              ),
            );
          if (campaign.startsAt && setStart < Date.parse(campaign.startsAt))
            issues.push(
              issue(
                `adSets.${set.id}.startsAt`,
                "outside_campaign_schedule",
                "Ad set starts before the campaign.",
              ),
            );
          if (campaign.endsAt && setEnd > Date.parse(campaign.endsAt))
            issues.push(
              issue(
                `adSets.${set.id}.endsAt`,
                "outside_campaign_schedule",
                "Ad set ends after the campaign.",
              ),
            );
        }
      }
      return dedupeIssues(issues);
    },

    buildPausedSteps(snapshot: CampaignSnapshot): ProviderDispatchStep[] {
      if (this.availability().status !== "available")
        throw new Error("Meta provider unavailable");
      const issues = buildableSnapshotIssues(snapshot);
      if (issues.length)
        throw new Error("Meta launch snapshot is not supported");
      const account = snapshot.account.externalAccountId.replace(/^act_/, "");
      const campaign = snapshot.campaign;
      const budgetField =
        campaign.budgetMode === "daily" ? "daily_budget" : "lifetime_budget";
      const steps: ProviderDispatchStep[] = [
        {
          ordinal: 0,
          kind: "campaign",
          method: "POST",
          path: `act_${account}/campaigns`,
          body: {
            name: campaign.name,
            objective: "OUTCOME_TRAFFIC",
            special_ad_categories: "[]",
            status: "PAUSED",
            buying_type: "AUCTION",
            [budgetField]: campaign.amountMinor ?? "",
          },
          providerKey: `campaign:${campaign.id}`,
          localId: campaign.id,
        },
      ];
      let ordinal = 1;
      const accountLimits = snapshot.account as CampaignSnapshot["account"] & {
        trafficOptimizationGoal?: string;
        trafficBillingEvent?: string;
      };
      for (const set of snapshot.adSets) {
        const adSetKey = `ad_set:${set.id}`;
        steps.push({
          ordinal: ordinal++,
          kind: "ad_set",
          method: "POST",
          path: `act_${account}/adsets`,
          body: {
            name: set.name,
            optimization_goal: accountLimits.trafficOptimizationGoal ?? "",
            billing_event: accountLimits.trafficBillingEvent ?? "",
            targeting: {
              kind: "json",
              value: mergeTargetingPlacements(set.targeting, set.placements),
            },
            campaign_id: {
              kind: "reference",
              providerKey: `campaign:${campaign.id}`,
            },
            status: "PAUSED",
            ...((set.startsAt ?? campaign.startsAt)
              ? { start_time: set.startsAt ?? campaign.startsAt ?? "" }
              : {}),
            ...((set.endsAt ?? campaign.endsAt)
              ? { end_time: set.endsAt ?? campaign.endsAt ?? "" }
              : {}),
          },
          providerKey: adSetKey,
          localId: set.id,
          parentLocalId: campaign.id,
        });
        for (const ad of set.ads) {
          const creativeLocalId = `creative:${ad.id}`;
          steps.push({
            ordinal: ordinal++,
            kind: "ad_creative",
            method: "POST",
            path: `act_${account}/adcreatives`,
            body: {
              name: ad.name,
              object_story_spec: {
                kind: "json",
                value: {
                  page_id: ad.pageId,
                  link_data: {
                    image_hash: ad.providerImageHash,
                    message: ad.message,
                    link: ad.destinationUrl,
                  },
                },
              },
            },
            providerKey: creativeLocalId,
            localId: ad.id,
          });
          steps.push({
            ordinal: ordinal++,
            kind: "ad",
            method: "POST",
            path: `act_${account}/ads`,
            body: {
              name: ad.name,
              adset_id: { kind: "reference", providerKey: `ad_set:${set.id}` },
              creative: {
                kind: "json",
                value: { creative_id: "" },
                references: [
                  { path: ["creative_id"], providerKey: creativeLocalId },
                ],
              },
              status: "PAUSED",
            },
            providerKey: `ad:${ad.id}`,
            localId: ad.id,
            parentLocalId: set.id,
          });
        }
      }
      return steps;
    },

    async inspectPausedHierarchy(token, expected) {
      const observedAt = new Date().toISOString();
      const blockers: Array<{ code: string; message: string }> = [];
      if (!configured)
        return {
          complete: false,
          observedAt,
          fingerprint: null,
          campaignStatus: null,
          blockers: [
            {
              code: "provider_unavailable",
              message: "Meta provider is not configured.",
            },
          ],
          membership: null,
        };
      if (
        !safeNumericId(expected.campaignId) ||
        !safeAccountPath(expected.accountId)
      )
        return {
          complete: false,
          observedAt,
          fingerprint: null,
          campaignStatus: null,
          blockers: [
            {
              code: "invalid_remote_binding",
              message: "Stored Meta hierarchy identifiers are invalid.",
            },
          ],
          membership: null,
        };
      try {
        const campaign = await getObject<MetaRemoteObject>(
          transport,
          token,
          proof(token),
          apiVersion,
          expected.campaignId,
          "id,account_id,status,configured_status,effective_status,daily_budget,lifetime_budget",
        );
        if (!campaign || campaign.id !== expected.campaignId)
          return {
            complete: false,
            observedAt,
            fingerprint: null,
            campaignStatus: null,
            blockers: [
              {
                code: "campaign_lookup_unknown",
                message: "The provider campaign could not be verified.",
              },
            ],
            membership: null,
          };
        if (
          normalizeAccountId(campaign.account_id) !==
          normalizeAccountId(expected.accountId)
        )
          blockers.push({
            code: "account_mismatch",
            message: "The provider campaign belongs to a different account.",
          });
        const campaignStatus = configuredStatus(campaign);
        if (campaignStatus !== "PAUSED")
          blockers.push({
            code: "campaign_not_paused",
            message: "The campaign is not confirmed paused.",
          });
        const expectedBudgetKey =
          expected.budgetMode === "daily" ? "daily_budget" : "lifetime_budget";
        const otherBudgetKey =
          expected.budgetMode === "daily" ? "lifetime_budget" : "daily_budget";
        if (
          campaign[expectedBudgetKey] !== expected.amountMinor ||
          campaign[otherBudgetKey] != null
        )
          blockers.push({
            code: "budget_drift",
            message:
              "The provider campaign budget no longer matches the reviewed amount and mode.",
          });

        const setList = await readCompleteList<MetaRemoteObject>(
          transport,
          token,
          proof(token),
          apiVersion,
          `${expected.campaignId}/adsets`,
          100,
          100,
        );
        blockers.push(...setList.blockers);
        const sets = setList.items;
        const expectedSets = new Map(
          expected.adSets.map((set) => [set.id, set]),
        );
        const observedSetIds = sets.map((set) => set.id ?? "").sort();
        for (const set of sets) {
          if (!safeNumericId(set.id)) {
            blockers.push({
              code: "invalid_ad_set_id",
              message: "A provider ad set had an invalid identifier.",
            });
            continue;
          }
          if (
            normalizeAccountId(set.account_id) !==
              normalizeAccountId(expected.accountId) ||
            set.campaign_id !== expected.campaignId
          )
            blockers.push({
              code: "ad_set_parent_mismatch",
              message:
                "A provider ad set belongs to a different account or campaign.",
            });
          if (configuredStatus(set) !== "PAUSED")
            blockers.push({
              code: "ad_set_not_paused",
              message: "A provider ad set is not confirmed paused.",
            });
          const expectedSet = expectedSets.get(set.id);
          if (
            expectedSet &&
            (!sameInstant(set.start_time, expectedSet.startsAt) ||
              !sameInstant(set.end_time, expectedSet.endsAt))
          )
            blockers.push({
              code: "schedule_drift",
              message:
                "A provider ad set schedule differs from the reviewed schedule.",
            });
        }
        if (!sameIds(observedSetIds, [...expectedSets.keys()]))
          blockers.push({
            code: "hierarchy_drift",
            message:
              "The provider campaign ad set membership differs from the reviewed hierarchy.",
          });

        const allAds: MetaRemoteObject[] = [];
        const observedAdsBySet = new Map<string, string[]>();
        for (const set of sets) {
          if (!safeNumericId(set.id)) continue;
          const adList = await readCompleteList<MetaRemoteObject>(
            transport,
            token,
            proof(token),
            apiVersion,
            `${set.id}/ads`,
            100,
            100,
          );
          blockers.push(
            ...adList.blockers.map((blocker) => ({
              ...blocker,
              message: `Ad set ${set.id}: ${blocker.message}`,
            })),
          );
          const ads = adList.items;
          allAds.push(...ads);
          observedAdsBySet.set(set.id, ads.map((ad) => ad.id ?? "").sort());
          if (allAds.length > 500)
            blockers.push({
              code: "hierarchy_limit",
              message: "Provider hierarchy exceeds the supported 500 ad limit.",
            });
          for (const ad of ads) {
            if (!safeNumericId(ad.id)) {
              blockers.push({
                code: "invalid_ad_id",
                message: "A provider ad had an invalid identifier.",
              });
              continue;
            }
            if (
              normalizeAccountId(ad.account_id) !==
                normalizeAccountId(expected.accountId) ||
              ad.campaign_id !== expected.campaignId ||
              ad.adset_id !== set.id
            )
              blockers.push({
                code: "ad_parent_mismatch",
                message:
                  "A provider ad belongs to a different account, campaign or ad set.",
              });
            if (configuredStatus(ad) !== "PAUSED")
              blockers.push({
                code: "ad_not_paused",
                message: "A provider ad is not confirmed paused.",
              });
          }
        }
        if (allAds.length > 500)
          blockers.push({
            code: "hierarchy_limit",
            message: "Provider hierarchy exceeds the supported 500 ad limit.",
          });
        for (const [setId, expectedSet] of expectedSets) {
          const observed = observedAdsBySet.get(setId) ?? [];
          const expectedAdIds = expectedSet.ads.map((ad) => ad.id).sort();
          if (!sameIds(observed, expectedAdIds))
            blockers.push({
              code: "hierarchy_drift",
              message:
                "Provider ad membership differs from the reviewed hierarchy.",
            });
          for (const ad of expectedSet.ads) {
            const remote = allAds.find((item) => item.id === ad.id);
            if (remote?.creative?.id !== ad.creativeId)
              blockers.push({
                code: "creative_drift",
                message: "A provider ad no longer uses the reviewed creative.",
              });
          }
        }
        if (setList.items.length > 100 || allAds.length > 500)
          blockers.push({
            code: "hierarchy_limit",
            message:
              "Provider hierarchy exceeds the supported traversal limits.",
          });
        const uniqueBlockers = [
          ...new Map(
            blockers.map((item) => [`${item.code}:${item.message}`, item]),
          ).values(),
        ];
        if (uniqueBlockers.length)
          return {
            complete: false,
            observedAt,
            fingerprint: null,
            campaignStatus,
            blockers: uniqueBlockers,
            membership: null,
          };
        const membership = {
          adSetIds: observedSetIds,
          adIds: allAds.map((ad) => ad.id ?? "").sort(),
        };
        const fingerprint = createHash("sha256")
          .update(
            stableJson({
              accountId: normalizeAccountId(expected.accountId),
              campaign: {
                id: campaign.id,
                status: campaignStatus,
                dailyBudget: campaign.daily_budget ?? null,
                lifetimeBudget: campaign.lifetime_budget ?? null,
              },
              adSets: sets
                .map((set) => ({
                  id: set.id,
                  status: configuredStatus(set),
                  startsAt: set.start_time,
                  endsAt: set.end_time,
                }))
                .sort((a, b) => String(a.id).localeCompare(String(b.id))),
              ads: allAds
                .map((ad) => ({
                  id: ad.id,
                  adSetId: ad.adset_id,
                  creativeId: ad.creative?.id,
                  status: configuredStatus(ad),
                }))
                .sort((a, b) => String(a.id).localeCompare(String(b.id))),
            }),
          )
          .digest("hex");
        return {
          complete: true,
          observedAt,
          fingerprint,
          campaignStatus,
          blockers: [],
          membership,
        };
      } catch {
        return {
          complete: false,
          observedAt,
          fingerprint: null,
          campaignStatus: null,
          blockers: [
            {
              code: "hierarchy_lookup_unknown",
              message: "The provider hierarchy could not be fully verified.",
            },
          ],
          membership: null,
        };
      }
    },

    buildActivationSteps(expected) {
      if (
        !safeNumericId(expected.campaignId) ||
        !safeAccountPath(expected.accountId)
      )
        throw new Error("Invalid Meta hierarchy identifiers");
      const steps: ProviderDispatchStep[] = [];
      let ordinal = 0;
      for (const set of [...expected.adSets].sort((a, b) =>
        a.id.localeCompare(b.id),
      )) {
        for (const ad of [...set.ads].sort((a, b) =>
          a.id.localeCompare(b.id),
        )) {
          steps.push({
            ordinal: ordinal++,
            kind: "activate_ad",
            method: "POST",
            path: ad.id,
            body: { status: "ACTIVE" },
            providerKey: `activate:ad:${ad.id}`,
            localId: ad.id,
            parentLocalId: set.id,
          });
        }
      }
      for (const set of [...expected.adSets].sort((a, b) =>
        a.id.localeCompare(b.id),
      )) {
        steps.push({
          ordinal: ordinal++,
          kind: "activate_ad_set",
          method: "POST",
          path: set.id,
          body: { status: "ACTIVE" },
          providerKey: `activate:ad_set:${set.id}`,
          localId: set.id,
          parentLocalId: expected.campaignId,
        });
      }
      steps.push({
        ordinal,
        kind: "activate_campaign",
        method: "POST",
        path: expected.campaignId,
        body: { status: "ACTIVE" },
        providerKey: `activate:campaign:${expected.campaignId}`,
        localId: expected.campaignId,
      });
      return steps;
    },

    async dispatchStep(
      token: string,
      step: ProviderDispatchStep,
      remoteIds = new Map<string, string>(),
    ): Promise<ProviderStepResult> {
      if (this.availability().status !== "available")
        return {
          state: "rejected",
          safeError: "Meta provider is unavailable.",
        };
      try {
        const resolved = resolvePathAndBody(step, remoteIds);
        const response = await call(token, resolved);
        const payload = await safeJson(response);
        if (!response.ok)
          return {
            state: isDefinitiveNoEffect(response.status, payload)
              ? "rejected"
              : "unknown",
            safeError: safeGraphError(payload),
          };
        const result = payload as MetaId;
        if (step.kind.startsWith("activate_")) {
          if (result.success === true)
            return { state: "confirmed", providerId: step.path };
          return {
            state: "unknown",
            safeError:
              "Meta did not return verifiable activation acceptance; reconcile status before continuing.",
          };
        }
        if (typeof result.id !== "string" || result.id.length > 255)
          return {
            state: "unknown",
            safeError: "Meta response did not include a verifiable object ID.",
          };
        return {
          state: "confirmed",
          providerId: result.id,
          // Create acceptance proves only the object ID; status is verified by readback.
        };
      } catch (error) {
        if (
          error instanceof TypeError &&
          error.message === "invalid provider token"
        )
          return {
            state: "rejected",
            safeError: "Meta connection credentials are unavailable.",
          };
        return {
          state: "unknown",
          safeError:
            "Meta request outcome is unknown; reconcile before any further dispatch.",
        };
      }
    },

    async lookupStep(
      token: string,
      providerId: string,
      expected: {
        kind: "campaign" | "ad_set" | "ad_creative" | "ad";
        accountId: string;
        campaignId: string;
        parentId?: string;
      },
    ): Promise<ProviderStepResult> {
      if (!/^[0-9]+$/.test(providerId))
        return {
          state: "unknown",
          safeError: "Stored provider identifier is invalid.",
        };
      try {
        const url = new URL(`${GRAPH_ROOT}/${apiVersion}/${providerId}`);
        url.searchParams.set(
          "fields",
          "id,status,configured_status,effective_status,account_id,campaign_id,adset_id",
        );
        url.searchParams.set("access_token", token);
        url.searchParams.set("appsecret_proof", proof(token));
        const response = await transport(url, {
          method: "GET",
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const payload = await safeJson(response);
        if (!response.ok)
          return { state: "unknown", safeError: safeGraphError(payload) };
        const result = payload as MetaId;
        const configuredStatus =
          typeof result.configured_status === "string"
            ? result.configured_status
            : result.status;
        if (result.id !== providerId || typeof configuredStatus !== "string")
          return {
            state: "unknown",
            safeError:
              "Meta lookup did not establish the object's configured status.",
          };
        if (
          normalizeAccountId(result.account_id) !==
          normalizeAccountId(expected.accountId)
        )
          return {
            state: "unknown",
            safeError:
              "Meta object belongs to a different advertising account.",
          };
        if (
          expected.kind === "ad_set" &&
          result.campaign_id !== expected.campaignId
        )
          return {
            state: "unknown",
            safeError:
              "Meta ad set parent does not match the reviewed campaign.",
          };
        if (
          expected.kind === "ad" &&
          (result.campaign_id !== expected.campaignId ||
            result.adset_id !== expected.parentId)
        )
          return {
            state: "unknown",
            safeError: "Meta ad parent does not match the reviewed hierarchy.",
          };
        return {
          state: "confirmed",
          providerId,
          providerStatus: configuredStatus,
          ...(expected.parentId ? { parentProviderId: expected.parentId } : {}),
        };
      } catch {
        return {
          state: "unknown",
          safeError: "Meta lookup failed; retain the unresolved operation.",
        };
      }
    },
  };
}

function resolvePathAndBody(
  step: ProviderDispatchStep,
  remoteIds: ReadonlyMap<string, string>,
): { method: "POST"; path: string; body: Record<string, string> } {
  return {
    method: step.method,
    path: step.path,
    body: Object.fromEntries(
      Object.entries(step.body).map(([key, value]) => [
        key,
        encodeBodyValue(value, remoteIds),
      ]),
    ),
  };
}

function encodeBodyValue(
  value: ProviderBodyValue,
  remoteIds: ReadonlyMap<string, string>,
): string {
  if (typeof value === "string") return value;
  if (value.kind === "reference") {
    const resolved = remoteIds.get(value.providerKey);
    if (!resolved) throw new Error("Missing confirmed parent provider object");
    return resolved;
  }
  const jsonValue = structuredClone(value.value);
  for (const reference of value.references ?? []) {
    const resolved = remoteIds.get(reference.providerKey);
    if (!resolved)
      throw new Error("Missing confirmed creative provider object");
    setJsonPath(jsonValue, reference.path, resolved);
  }
  return JSON.stringify(jsonValue);
}

function setJsonPath(target: unknown, path: string[], value: string): void {
  if (!path.length || !isRecord(target))
    throw new Error("Invalid structured provider reference");
  let current = target;
  for (const key of path.slice(0, -1)) {
    const child = current[key];
    if (!isRecord(child))
      throw new Error("Invalid structured provider reference path");
    current = child;
  }
  current[path[path.length - 1]!] = value;
}

function mergeTargetingPlacements(
  targeting: Record<string, unknown>,
  placements: Record<string, unknown>,
): Record<string, unknown> {
  const output = { ...targeting };
  for (const key of [
    "publisher_platforms",
    "facebook_positions",
    "instagram_positions",
    "messenger_positions",
    "audience_network_positions",
  ]) {
    const value = placements[key];
    if (value !== undefined) output[key] = value;
  }
  return output;
}

function validateMetaTargetingAndPlacements(
  targeting: Record<string, unknown>,
  placements: Record<string, unknown>,
  prefix: string,
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const allowedTargeting = new Set([
    "geo_locations",
    "age_min",
    "age_max",
    "genders",
  ]);
  for (const key of Object.keys(targeting))
    if (!allowedTargeting.has(key))
      issues.push(
        issue(
          prefix + ".targeting." + key,
          "unsupported_targeting",
          "This targeting field is not supported by the verified Meta launch matrix.",
        ),
      );
  const geo = targeting.geo_locations;
  if (!isRecord(geo))
    issues.push(
      issue(
        prefix + ".targeting.geo_locations",
        "targeting_required",
        "Choose supported country targeting.",
      ),
    );
  else {
    const countries = geo.countries;
    if (Object.keys(geo).some((key) => key !== "countries"))
      issues.push(
        issue(
          prefix + ".targeting.geo_locations",
          "unsupported_geo_targeting",
          "Only explicit country targeting is supported in this Meta launch matrix.",
        ),
      );
    if (
      !Array.isArray(countries) ||
      countries.length < 1 ||
      countries.length > 50 ||
      countries.some(
        (value) => typeof value !== "string" || !/^[A-Z]{2}$/.test(value),
      )
    )
      issues.push(
        issue(
          prefix + ".targeting.geo_locations.countries",
          "invalid_countries",
          "Choose between 1 and 50 valid ISO country codes.",
        ),
      );
  }
  if (
    targeting.age_min !== undefined &&
    (!Number.isInteger(targeting.age_min) ||
      Number(targeting.age_min) < 18 ||
      Number(targeting.age_min) > 65)
  )
    issues.push(
      issue(
        prefix + ".targeting.age_min",
        "invalid_age",
        "Minimum age must be between 18 and 65.",
      ),
    );
  if (
    targeting.age_max !== undefined &&
    (!Number.isInteger(targeting.age_max) ||
      Number(targeting.age_max) < 18 ||
      Number(targeting.age_max) > 65)
  )
    issues.push(
      issue(
        prefix + ".targeting.age_max",
        "invalid_age",
        "Maximum age must be between 18 and 65.",
      ),
    );
  if (
    targeting.age_min !== undefined &&
    targeting.age_max !== undefined &&
    Number(targeting.age_min) > Number(targeting.age_max)
  )
    issues.push(
      issue(
        prefix + ".targeting.age_max",
        "age_range_invalid",
        "Maximum age must be at least minimum age.",
      ),
    );
  const genders = targeting.genders;
  if (
    genders !== undefined &&
    (!Array.isArray(genders) ||
      genders.length < 1 ||
      genders.length > 2 ||
      genders.some((value) => value !== 1 && value !== 2))
  )
    issues.push(
      issue(
        prefix + ".targeting.genders",
        "invalid_gender_targeting",
        "Gender targeting supports only provider values 1 or 2.",
      ),
    );

  const placementValues: Record<string, Set<string>> = {
    facebook_positions: new Set([
      "feed",
      "right_hand_column",
      "instant_article",
      "marketplace",
      "video_feeds",
      "story",
      "search",
      "reels",
    ]),
    instagram_positions: new Set([
      "stream",
      "story",
      "explore",
      "explore_home",
      "reels",
      "profile_feed",
      "ig_search",
    ]),
    messenger_positions: new Set([
      "messenger_home",
      "story",
      "sponsored_messages",
    ]),
    audience_network_positions: new Set(["classic", "rewarded_video"]),
  };
  const allowedPlacementKeys = new Set([
    "publisher_platforms",
    ...Object.keys(placementValues),
  ]);
  for (const key of Object.keys(placements))
    if (!allowedPlacementKeys.has(key))
      issues.push(
        issue(
          prefix + ".placements." + key,
          "unsupported_placement",
          "This placement field is not supported by the verified Meta launch matrix.",
        ),
      );
  const platforms = placements.publisher_platforms;
  const platformSet = new Set([
    "facebook",
    "instagram",
    "messenger",
    "audience_network",
  ]);
  if (
    !Array.isArray(platforms) ||
    platforms.length < 1 ||
    platforms.length > 4 ||
    platforms.some(
      (value) => typeof value !== "string" || !platformSet.has(value),
    ) ||
    new Set(platforms).size !== platforms.length
  )
    issues.push(
      issue(
        prefix + ".placements.publisher_platforms",
        "placements_required",
        "Select supported unique publisher platforms.",
      ),
    );
  else {
    for (const [key, allowedValues] of Object.entries(placementValues)) {
      const values = placements[key];
      const platform = key.replace("_positions", "");
      if (values !== undefined && !platforms.includes(platform))
        issues.push(
          issue(
            prefix + ".placements." + key,
            "placement_platform_mismatch",
            "Placement positions must match a selected publisher platform.",
          ),
        );
      if (
        values !== undefined &&
        (!Array.isArray(values) ||
          values.length < 1 ||
          values.some(
            (value) => typeof value !== "string" || !allowedValues.has(value),
          ) ||
          new Set(values).size !== values.length)
      )
        issues.push(
          issue(
            prefix + ".placements." + key,
            "invalid_placement_position",
            "A selected placement position is unsupported or duplicated.",
          ),
        );
    }
    for (const platform of platforms) {
      if (
        platform !== "facebook" &&
        placements[platform + "_positions"] === undefined
      )
        issues.push(
          issue(
            prefix + ".placements." + platform + "_positions",
            "placement_positions_required",
            "Choose at least one placement position for each selected platform.",
          ),
        );
    }
    if (
      platforms.includes("facebook") &&
      placements.facebook_positions === undefined
    )
      issues.push(
        issue(
          prefix + ".placements.facebook_positions",
          "placement_positions_required",
          "Choose at least one Facebook placement position.",
        ),
      );
  }
  return issues;
}

function hasExplicitOffset(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  );
}

function buildableSnapshotIssues(snapshot: CampaignSnapshot): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (
    snapshot.campaign.objective !== "OUTCOME_TRAFFIC" ||
    snapshot.campaign.accountId !== snapshot.account.id ||
    !snapshot.adSets.length
  )
    issues.push(
      issue(
        "campaign",
        "unsupported",
        "Snapshot is outside the supported Meta traffic matrix.",
      ),
    );
  for (const set of snapshot.adSets) {
    if (
      !isRecord(set.targeting.geo_locations) ||
      !Array.isArray(set.placements.publisher_platforms) ||
      !set.ads.length
    )
      issues.push(
        issue(`adSets.${set.id}`, "incomplete", "Ad set is not launchable."),
      );
    for (const ad of set.ads)
      if (
        !ad.providerImageHash ||
        !ad.pageId ||
        !ad.message ||
        !ad.destinationUrl
      )
        issues.push(
          issue(`ads.${ad.id}`, "incomplete", "Ad creative is not launchable."),
        );
  }
  return issues;
}

function issue(path: string, code: string, message: string): FieldIssue {
  return { path, code, message };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function dedupeIssues(issues: FieldIssue[]): FieldIssue[] {
  return [
    ...new Map(
      issues.map((value) => [`${value.path}:${value.code}`, value]),
    ).values(),
  ];
}
async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

async function getObject<T>(
  transport: MetaHttpTransport,
  token: string,
  proofValue: string,
  apiVersion: string,
  id: string,
  fields: string,
): Promise<T | undefined> {
  const url = new URL(GRAPH_ROOT + "/" + apiVersion + "/" + id);
  url.searchParams.set("fields", fields);
  url.searchParams.set("access_token", token);
  url.searchParams.set("appsecret_proof", proofValue);
  try {
    const response = await transport(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const payload = await safeJson(response);
    return isRecord(payload) ? (payload as T) : undefined;
  } catch {
    return undefined;
  }
}

async function readCompleteList<T extends MetaId>(
  transport: MetaHttpTransport,
  token: string,
  proofValue: string,
  apiVersion: string,
  path: string,
  pageSize: number,
  maxItems: number,
): Promise<{ items: T[]; blockers: Array<{ code: string; message: string }> }> {
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  const expectedPath = "/" + apiVersion + "/" + cleanPath;
  let nextUrl = new URL(GRAPH_ROOT + expectedPath);
  nextUrl.searchParams.set(
    "fields",
    "id,account_id,campaign_id,adset_id,status,configured_status,effective_status,start_time,end_time,creative",
  );
  nextUrl.searchParams.set("limit", String(pageSize));
  const seenPages = new Set<string>();
  const seenIds = new Set<string>();
  const items: T[] = [];
  const blockers: Array<{ code: string; message: string }> = [];
  let pageCount = 0;
  while (true) {
    const paramsKey = Array.from(nextUrl.searchParams.entries())
      .filter(([key]) => key !== "access_token" && key !== "appsecret_proof")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => key + "=" + value)
      .join("&");
    const pageKey = nextUrl.pathname + "?" + paramsKey;
    if (seenPages.has(pageKey)) {
      blockers.push({
        code: "pagination_cycle",
        message:
          "Meta pagination repeated a page; hierarchy completeness is unknown.",
      });
      break;
    }
    if (pageCount >= 100) {
      blockers.push({
        code: "pagination_limit",
        message:
          "Meta hierarchy pagination exceeded the 100-page safety limit.",
      });
      break;
    }
    seenPages.add(pageKey);
    nextUrl.searchParams.set("access_token", token);
    nextUrl.searchParams.set("appsecret_proof", proofValue);
    let response: Response;
    try {
      response = await transport(nextUrl, {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      blockers.push({
        code: "pagination_unavailable",
        message: "A provider hierarchy page could not be retrieved.",
      });
      break;
    }
    if (!response.ok) {
      blockers.push({
        code: "pagination_unavailable",
        message: "A provider hierarchy page could not be verified.",
      });
      break;
    }
    const payload = await safeJson(response);
    if (!isRecord(payload) || !Array.isArray(payload.data)) {
      blockers.push({
        code: "pagination_invalid",
        message: "Meta returned an invalid hierarchy page.",
      });
      break;
    }
    pageCount += 1;
    const data = payload.data as T[];
    for (const item of data) {
      if (
        !isRecord(item) ||
        typeof item.id !== "string" ||
        !safeNumericId(item.id)
      ) {
        blockers.push({
          code: "pagination_invalid_item",
          message: "A Meta hierarchy page contained an invalid object.",
        });
        continue;
      }
      if (seenIds.has(item.id))
        blockers.push({
          code: "pagination_duplicate",
          message: "Meta pagination returned a duplicate hierarchy object.",
        });
      seenIds.add(item.id);
      items.push(item);
      if (items.length > maxItems)
        blockers.push({
          code: "hierarchy_limit",
          message: "Meta hierarchy exceeds a supported object limit.",
        });
    }
    if (!isRecord(payload.paging) || typeof payload.paging.next !== "string") {
      if (data.length >= pageSize)
        blockers.push({
          code: "pagination_truncated",
          message:
            "Meta page reached its limit without an authoritative continuation or end marker.",
        });
      break;
    }
    let next: URL;
    try {
      next = new URL(payload.paging.next);
    } catch {
      blockers.push({
        code: "pagination_invalid",
        message: "Meta returned an invalid continuation URL.",
      });
      break;
    }
    if (next.origin !== GRAPH_ROOT || next.pathname !== expectedPath) {
      blockers.push({
        code: "pagination_untrusted",
        message: "Meta continuation escaped the pinned provider endpoint.",
      });
      break;
    }
    if (pageCount >= 100) {
      blockers.push({
        code: "pagination_limit",
        message:
          "Meta hierarchy pagination exceeded the 100-page safety limit.",
      });
      break;
    }
    next.searchParams.delete("access_token");
    next.searchParams.delete("appsecret_proof");
    nextUrl = next;
  }
  return { items, blockers };
}

function configuredStatus(item: MetaId): string | null {
  if (typeof item.configured_status === "string") return item.configured_status;
  return typeof item.status === "string" ? item.status : null;
}
function normalizeAccountId(value: unknown): string | null {
  return typeof value === "string" ? value.replace(/^act_/, "") : null;
}
function safeNumericId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,64}$/.test(value);
}
function safeAccountPath(value: string): boolean {
  return /^(?:act_)?[0-9]{1,64}$/.test(value);
}
function sameIds(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
function sameInstant(actual: string | undefined, expected: string): boolean {
  if (!actual || !hasProviderOffset(actual) || !hasExplicitOffset(expected))
    return false;
  return (
    Number.isFinite(Date.parse(actual)) &&
    Number.isFinite(Date.parse(expected)) &&
    Date.parse(actual) === Date.parse(expected)
  );
}
function hasProviderOffset(value: string): boolean {
  return /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + stableJson(object[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

function safeGraphError(payload: unknown): string {
  if (!isRecord(payload) || !isRecord(payload.error))
    return "Meta returned an unclassified response.";
  const error = payload.error as { code?: unknown; error_subcode?: unknown };
  return `Meta request failed (code ${String(error.code ?? "unknown")}${error.error_subcode ? `/${String(error.error_subcode)}` : ""}).`;
}
function isDefinitiveNoEffect(status: number, payload: unknown): boolean {
  if (status < 400 || status >= 500) return false;
  if (!isRecord(payload) || !isRecord(payload.error)) return false;
  const error = payload.error as { code?: unknown; is_transient?: unknown };
  return typeof error.code === "number" && error.is_transient !== true;
}
