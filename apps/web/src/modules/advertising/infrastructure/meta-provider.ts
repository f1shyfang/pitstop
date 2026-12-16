import { createHash, createHmac } from "node:crypto";
import {
  type CampaignSnapshot,
  type FieldIssue,
  validateCampaignBudget,
  validateDestinationUrl,
  validateSchedule,
} from "../domain/advertising";
import type {
  AdvertisingProvider,
  ExpectedHierarchyStatuses,
  ExpectedRemoteHierarchy,
  ProviderAvailability,
  ProviderBodyValue,
  ProviderDispatchContext,
  ProviderDispatchStep,
  ProviderStepResult,
  RemoteHierarchyInspection,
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

export type MetaReadyImageReader = {
  readReadyImage(input: {
    context: ProviderDispatchContext;
    assetId: string;
    assetVersion: string;
    assetChecksum: string;
    contentType: "image/jpeg" | "image/png" | "image/webp";
    byteSize: number;
    signal?: AbortSignal;
  }): Promise<Uint8Array>;
};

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
  name?: string;
  success?: boolean;
  status?: string;
  configured_status?: string;
  effective_status?: string;
  account_id?: string;
  campaign_id?: string;
  adset_id?: string;
  object_story_spec?: Record<string, unknown>;
};
type MetaRemoteObject = MetaId & {
  name?: string;
  objective?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  start_time?: string;
  end_time?: string;
  targeting?: Record<string, unknown>;
  optimization_goal?: string;
  billing_event?: string;
  promoted_object?: Record<string, unknown>;
  creative?: {
    id?: string;
    name?: string;
    object_story_spec?: Record<string, unknown>;
  };
};
type MetaReadBudget = {
  requests: number;
  deadline: number;
  signal?: AbortSignal;
};
type MetaListKind = "ad_set" | "ad";
const MAX_HIERARCHY_READ_REQUESTS = 150;
const MAX_HIERARCHY_READ_MS = 90_000;

export function createMetaProvider(
  config: MetaProviderConfig,
  transport: MetaHttpTransport = fetch,
  media?: MetaReadyImageReader,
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
    signal?: AbortSignal,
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
    signal?.throwIfAborted();
    return transport(url, {
      method: step.method,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      cache: "no-store",
      signal: combineSignal(signal, REQUEST_TIMEOUT_MS),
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
      issues.push(
        ...validateCampaignBudget({
          budgetMode: campaign.budgetMode,
          amountMinor: campaign.amountMinor,
          limits: snapshot.account,
        }),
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
      const accountLimits = snapshot.account;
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
      if (
        accountLimits.trafficPromotedObject &&
        Object.keys(accountLimits.trafficPromotedObject).length > 0
      )
        issues.push(
          issue(
            "accountCapabilities.trafficPromotedObject",
            "unsupported_promoted_object",
            "This launch flow does not support a provider promoted object; use a verified campaign configuration that does not require one.",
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
            (!ad.providerImageHash && !ad.creativeAsset) ||
            !ad.pageId ||
            !ad.message ||
            !ad.destinationUrl
          )
            issues.push(
              issue(
                `ads.${ad.id}`,
                "creative_not_ready",
                "Creative needs a ready image asset or provider hash, Page, copy and destination URL.",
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
            objective: campaign.objective ?? "",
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
          const imageKey = `image:${ad.id}`;
          if (ad.creativeAsset) {
            const { checksumSha256, mimeType, measuredBytes } =
              ad.creativeAsset;
            steps.push({
              ordinal: ordinal++,
              kind: "image_upload",
              method: "POST",
              path: `act_${account}/adimages`,
              body: {
                workspaceId: campaign.workspaceId,
                assetId: ad.creativeReference ?? "",
                assetVersion: ad.creativeVersion ?? "",
                assetChecksum: checksumSha256,
                contentType: mimeType,
                byteSize: String(measuredBytes),
              },
              providerKey: imageKey,
              localId: ad.id,
            });
          }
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
                    image_hash: ad.creativeAsset ? "" : ad.providerImageHash,
                    message: ad.message,
                    link: ad.destinationUrl,
                  },
                },
                ...(ad.creativeAsset
                  ? {
                      references: [
                        {
                          path: ["link_data", "image_hash"],
                          providerKey: imageKey,
                        },
                      ],
                    }
                  : {}),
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

    async inspectHierarchy(
      token,
      expected,
      statuses = pausedHierarchyStatuses(expected),
      signal,
    ) {
      const observedAt = new Date().toISOString();
      const blockers: Array<{ code: string; message: string }> = [];
      const budget: MetaReadBudget = {
        requests: 0,
        deadline: Date.now() + MAX_HIERARCHY_READ_MS,
        signal,
      };
      if (signal?.aborted)
        return failedInspection(observedAt, null, [
          {
            code: "deadline_exceeded",
            message: "The bounded verification window expired.",
          },
        ]);
      if (!validHierarchyStatuses(expected, statuses))
        return failedInspection(observedAt, null, [
          {
            code: "invalid_expected_statuses",
            message:
              "Expected provider status bindings do not match the reviewed hierarchy.",
          },
        ]);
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
      const expectedAdCount = expected.adSets.reduce(
        (total, set) => total + set.ads.length,
        0,
      );
      if (
        expected.adSets.length > 100 ||
        expectedAdCount > 500 ||
        new Set(expected.adSets.map((set) => set.id)).size !==
          expected.adSets.length ||
        new Set(expected.adSets.flatMap((set) => set.ads.map((ad) => ad.id)))
          .size !== expectedAdCount
      )
        return failedInspection(observedAt, null, [
          {
            code: "hierarchy_limit",
            message:
              "Expected hierarchy exceeds the supported object or uniqueness limits.",
          },
        ]);
      try {
        const campaign = await getObject<MetaRemoteObject>(
          transport,
          token,
          proof(token),
          apiVersion,
          expected.campaignId,
          "id,account_id,objective,status,configured_status,effective_status,daily_budget,lifetime_budget",
          budget,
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
        if (campaignStatus !== statuses.campaign)
          blockers.push({
            code: "campaign_status_mismatch",
            message:
              "The campaign status differs from the expected operation phase.",
          });
        if (campaign.objective !== expected.campaignObjective)
          blockers.push({
            code: "objective_drift",
            message:
              "The provider campaign objective differs from the reviewed objective.",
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
          "ad_set",
          budget,
        );
        blockers.push(...setList.blockers);
        if (setList.blockers.length)
          return failedInspection(observedAt, campaignStatus, blockers);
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
          if (configuredStatus(set) !== statuses.adSets[set.id])
            blockers.push({
              code: "ad_set_status_mismatch",
              message:
                "A provider ad set status differs from the expected operation phase.",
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
          if (
            expectedSet &&
            stableJson(set.targeting ?? {}) !==
              stableJson(expectedSet.providerTargeting)
          )
            blockers.push({
              code: "targeting_drift",
              message:
                "Provider targeting differs from the reviewed targeting and placements.",
            });
          if (
            expectedSet &&
            (set.optimization_goal !== expectedSet.optimizationGoal ||
              set.billing_event !== expectedSet.billingEvent ||
              stableJson(normalizePromotedObject(set.promoted_object)) !==
                stableJson(normalizePromotedObject(expectedSet.promotedObject)))
          )
            blockers.push({
              code: "delivery_optimization_drift",
              message:
                "Provider optimization or billing settings differ from the reviewed plan.",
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
            "ad",
            budget,
          );
          blockers.push(
            ...adList.blockers.map((blocker) => ({
              ...blocker,
              message: `Ad set ${set.id}: ${blocker.message}`,
            })),
          );
          if (adList.blockers.length) break;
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
            if (configuredStatus(ad) !== statuses.ads[ad.id])
              blockers.push({
                code: "ad_status_mismatch",
                message:
                  "A provider ad status differs from the expected operation phase.",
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
            if (
              remote?.creative?.id !== ad.creativeId ||
              remote.creative.name !== ad.creative.name ||
              stableJson(remote.creative.object_story_spec ?? {}) !==
                stableJson(expectedCreativeStory(ad.creative))
            )
              blockers.push({
                code: "creative_drift",
                message:
                  "Provider creative content differs from the reviewed creative.",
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
              objective: expected.campaignObjective,
              schedule: {
                startsAt: expected.startsAt,
                endsAt: expected.endsAt,
                timezone: expected.timezone,
              },
              dependencyVersions: expected.dependencyVersions,
              expectedHierarchy: expected,
              campaign: {
                id: campaign.id,
                status: campaignStatus,
                objective: campaign.objective,
                dailyBudget: campaign.daily_budget ?? null,
                lifetimeBudget: campaign.lifetime_budget ?? null,
              },
              adSets: sets
                .map((set) => ({
                  id: set.id,
                  status: configuredStatus(set),
                  startsAt: set.start_time,
                  endsAt: set.end_time,
                  targeting: set.targeting ?? {},
                  optimizationGoal: set.optimization_goal ?? null,
                  billingEvent: set.billing_event ?? null,
                  promotedObject: normalizePromotedObject(set.promoted_object),
                }))
                .sort((a, b) => String(a.id).localeCompare(String(b.id))),
              ads: allAds
                .map((ad) => ({
                  id: ad.id,
                  adSetId: ad.adset_id,
                  creativeId: ad.creative?.id,
                  creativeName: ad.creative?.name,
                  creativeStory: ad.creative?.object_story_spec ?? {},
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
      context?: ProviderDispatchContext,
      invocationSignal?: AbortSignal,
    ): Promise<ProviderStepResult> {
      const signal =
        context?.signal && invocationSignal
          ? AbortSignal.any([context.signal, invocationSignal])
          : (context?.signal ?? invocationSignal);
      if (signal?.aborted)
        return {
          state: "rejected",
          safeError: "The bounded worker window ended before Meta dispatch.",
        };
      if (this.availability().status !== "available")
        return {
          state: "rejected",
          safeError: "Meta provider is unavailable.",
        };
      try {
        if (step.kind === "image_upload") {
          if (!media || !context)
            return {
              state: "rejected",
              safeError: "Private Creative image upload is not configured.",
            };
          const assetId = stringBody(step.body.assetId);
          const assetVersion = stringBody(step.body.assetVersion);
          const assetChecksum = stringBody(step.body.assetChecksum);
          const contentType = stringBody(step.body.contentType);
          const byteSize = Number(stringBody(step.body.byteSize));
          if (
            !assetId ||
            !assetVersion ||
            !/^[a-f0-9]{64}$/i.test(assetChecksum) ||
            !["image/jpeg", "image/png", "image/webp"].includes(contentType) ||
            !Number.isSafeInteger(byteSize) ||
            byteSize < 1 ||
            byteSize > 10 * 1024 * 1024
          )
            return {
              state: "rejected",
              safeError: "Reviewed image manifest is invalid.",
            };
          const bytes = await media.readReadyImage({
            context,
            assetId,
            assetVersion,
            assetChecksum,
            contentType: contentType as
              | "image/jpeg"
              | "image/png"
              | "image/webp",
            byteSize,
            signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          if (signal?.aborted)
            return {
              state: "rejected",
              safeError:
                "The bounded worker window ended before Meta image upload.",
            };
          if (
            bytes.byteLength !== byteSize ||
            createHash("sha256").update(bytes).digest("hex") !==
              assetChecksum.toLowerCase()
          )
            return {
              state: "rejected",
              safeError:
                "Creative bytes no longer match the reviewed immutable image manifest.",
            };
          const ext =
            contentType === "image/jpeg"
              ? "jpg"
              : contentType === "image/png"
                ? "png"
                : "webp";
          const filename = `advertising-${assetId}.${ext}`;
          const url = new URL(
            `${GRAPH_ROOT}/${apiVersion}/${step.path.replace(/^\/+/, "")}`,
          );
          const form = new FormData();
          const imageBuffer = new ArrayBuffer(bytes.byteLength);
          new Uint8Array(imageBuffer).set(bytes);
          form.append(
            "filename",
            new Blob([imageBuffer], { type: contentType }),
            filename,
          );
          form.append("access_token", token);
          form.append("appsecret_proof", proof(token));
          const uploadSignal = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
            : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
          if (uploadSignal.aborted)
            return {
              state: "rejected",
              safeError:
                "The bounded worker window ended before Meta image transport.",
            };
          const response = await transport(url, {
            method: "POST",
            body: form,
            cache: "no-store",
            signal: uploadSignal,
          });
          const payload = await safeJson(response);
          if (!response.ok)
            return {
              state: isDefinitiveNoEffect(response.status, payload)
                ? "rejected"
                : "unknown",
              safeError: safeGraphError(payload),
            };
          const images =
            isRecord(payload) && isRecord(payload.images)
              ? payload.images
              : null;
          const uploaded =
            images && isRecord(images[filename]) ? images[filename] : null;
          const hash = uploaded?.hash;
          if (typeof hash !== "string" || !/^[a-f0-9]{16,128}$/i.test(hash))
            return {
              state: "unknown",
              safeError:
                "Meta image upload returned no authoritative image hash; reconcile before any further writes.",
            };
          return { state: "confirmed", providerId: hash };
        }
        const resolved = resolvePathAndBody(step, remoteIds);
        if (signal?.aborted)
          return {
            state: "rejected",
            safeError: "The bounded worker window ended before Meta dispatch.",
          };
        const response = await call(token, resolved, signal);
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
      expected:
        | {
            kind: "campaign" | "ad_set" | "ad";
            accountId: string;
            campaignId: string;
            parentId?: string;
            expectedStatus: "PAUSED" | "ACTIVE";
          }
        | {
            kind: "ad_creative";
            accountId: string;
            campaignId: string;
            expectedCreative: ExpectedRemoteHierarchy["adSets"][number]["ads"][number]["creative"];
          },
    ): Promise<ProviderStepResult> {
      if (!/^[0-9]+$/.test(providerId))
        return {
          state: "unknown",
          safeError: "Stored provider identifier is invalid.",
        };
      try {
        const url = new URL(`${GRAPH_ROOT}/${apiVersion}/${providerId}`);
        url.searchParams.set("fields", lookupFields(expected.kind));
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
        if (
          result.id !== providerId ||
          (expected.kind !== "ad_creative" &&
            typeof configuredStatus !== "string")
        )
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
        if (
          expected.kind !== "ad_creative" &&
          configuredStatus !== expected.expectedStatus
        )
          return {
            state: "unknown",
            safeError:
              "Meta object status differs from the expected operation phase.",
          };
        if (
          expected.kind === "ad_creative" &&
          (result.name !== expected.expectedCreative.name ||
            stableJson(result.object_story_spec ?? {}) !==
              stableJson(expectedCreativeStory(expected.expectedCreative)))
        )
          return {
            state: "unknown",
            safeError: "Meta creative content differs from the stored request.",
          };
        return {
          state: "confirmed",
          providerId,
          ...(typeof configuredStatus === "string"
            ? { providerStatus: configuredStatus }
            : {}),
          ...(expected.kind !== "ad_creative" && expected.parentId
            ? { parentProviderId: expected.parentId }
            : {}),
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

export function buildExpectedRemoteHierarchy(
  snapshot: CampaignSnapshot,
  remoteIds: ReadonlyMap<string, string>,
  dependencyVersions: Record<string, string>,
): ExpectedRemoteHierarchy {
  const campaign = snapshot.campaign;
  const account = snapshot.account as CampaignSnapshot["account"] & {
    trafficOptimizationGoal?: string;
    trafficBillingEvent?: string;
    trafficPromotedObject?: Record<string, unknown> | null;
  };
  if (
    campaign.objective !== "OUTCOME_TRAFFIC" ||
    !snapshot.account ||
    !campaign.startsAt ||
    !campaign.endsAt ||
    !campaign.timezone ||
    !campaign.budgetMode ||
    !campaign.amountMinor ||
    !campaign.currency ||
    !account.trafficOptimizationGoal ||
    !account.trafficBillingEvent ||
    (account.trafficPromotedObject &&
      Object.keys(account.trafficPromotedObject).length > 0)
  )
    throw new Error(
      "Paused creation snapshot is incomplete for activation review",
    );
  const campaignId = remoteIds.get(`campaign:${campaign.id}`);
  if (!campaignId || !safeNumericId(campaignId))
    throw new Error("Paused creation campaign mapping is unavailable");
  return {
    accountLocalId: snapshot.account.id,
    accountId: snapshot.account.externalAccountId,
    campaignId,
    campaignObjective: "OUTCOME_TRAFFIC",
    timezone: campaign.timezone,
    budgetMode: campaign.budgetMode,
    amountMinor: campaign.amountMinor,
    currency: campaign.currency,
    startsAt: campaign.startsAt,
    endsAt: campaign.endsAt,
    dependencyVersions: { ...dependencyVersions },
    adSets: snapshot.adSets.map((set) => {
      const id = remoteIds.get(`ad_set:${set.id}`);
      const startsAt = set.startsAt ?? campaign.startsAt;
      const endsAt = set.endsAt ?? campaign.endsAt;
      if (!id || !safeNumericId(id) || !startsAt || !endsAt)
        throw new Error(
          "Paused creation ad set mapping or schedule is unavailable",
        );
      return {
        id,
        startsAt,
        endsAt,
        optimizationGoal: account.trafficOptimizationGoal as string,
        billingEvent: account.trafficBillingEvent as string,
        promotedObject: null,
        providerTargeting: mergeTargetingPlacements(
          set.targeting,
          set.placements,
        ),
        ads: set.ads.map((ad) => {
          const adId = remoteIds.get(`ad:${ad.id}`);
          const creativeId = remoteIds.get(`creative:${ad.id}`);
          if (
            !adId ||
            !safeNumericId(adId) ||
            !creativeId ||
            !safeNumericId(creativeId) ||
            !ad.pageId ||
            !ad.providerImageHash ||
            !ad.message ||
            !ad.destinationUrl
          )
            throw new Error(
              "Paused creation ad or creative mapping is unavailable",
            );
          return {
            id: adId,
            creativeId,
            creative: {
              name: ad.name,
              pageId: ad.pageId,
              imageHash: ad.providerImageHash,
              message: ad.message,
              destinationUrl: ad.destinationUrl,
              creativeReference: ad.creativeReference,
              creativeVersion: ad.creativeVersion,
            },
          };
        }),
      };
    }),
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
  const capabilities = snapshot.account as CampaignSnapshot["account"] & {
    trafficOptimizationGoal?: string;
    trafficBillingEvent?: string;
    trafficPromotedObject?: Record<string, unknown> | null;
  };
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
  if (
    !capabilities.trafficOptimizationGoal ||
    !capabilities.trafficBillingEvent
  )
    issues.push(
      issue(
        "accountCapabilities",
        "provider_capability_unverified",
        "Verified traffic optimization and billing values are required.",
      ),
    );
  if (
    capabilities.trafficPromotedObject &&
    Object.keys(capabilities.trafficPromotedObject).length > 0
  )
    issues.push(
      issue(
        "accountCapabilities.trafficPromotedObject",
        "unsupported_promoted_object",
        "This launch flow cannot safely bind a promoted object.",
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
        (!ad.providerImageHash && !ad.creativeAsset) ||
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
function stringBody(value: ProviderBodyValue | undefined): string {
  return typeof value === "string" ? value : "";
}
function dedupeIssues(issues: FieldIssue[]): FieldIssue[] {
  return [
    ...new Map(
      issues.map((value) => [`${value.path}:${value.code}`, value]),
    ).values(),
  ];
}
function consumeReadBudget(budget: MetaReadBudget): AbortSignal | null {
  if (budget.signal?.aborted) return null;
  const remaining = budget.deadline - Date.now();
  if (budget.requests >= MAX_HIERARCHY_READ_REQUESTS || remaining <= 0)
    return null;
  budget.requests += 1;
  const timeout = AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining));
  return budget.signal ? AbortSignal.any([budget.signal, timeout]) : timeout;
}

function combineSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
function listFields(kind: MetaListKind): string {
  return kind === "ad_set"
    ? "id,account_id,campaign_id,status,configured_status,effective_status,start_time,end_time,targeting,optimization_goal,billing_event,promoted_object"
    : "id,account_id,campaign_id,adset_id,status,configured_status,effective_status,creative{id,name,object_story_spec}";
}
function lookupFields(kind: "campaign" | "ad_set" | "ad_creative" | "ad") {
  if (kind === "campaign")
    return "id,account_id,objective,status,configured_status,effective_status,daily_budget,lifetime_budget";
  if (kind === "ad_set")
    return "id,account_id,campaign_id,status,configured_status,effective_status,start_time,end_time,targeting,optimization_goal,billing_event,promoted_object";
  if (kind === "ad_creative") return "id,account_id,name,object_story_spec";
  return "id,account_id,campaign_id,adset_id,status,configured_status,effective_status,creative{id,name,object_story_spec}";
}
function expectedCreativeStory(
  creative: ExpectedRemoteHierarchy["adSets"][number]["ads"][number]["creative"],
) {
  return {
    page_id: creative.pageId,
    link_data: {
      image_hash: creative.imageHash,
      message: creative.message,
      link: creative.destinationUrl,
    },
  };
}
function normalizePromotedObject(
  value: Record<string, unknown> | null | undefined,
) {
  return value && Object.keys(value).length > 0 ? value : null;
}
function pausedHierarchyStatuses(
  expected: ExpectedRemoteHierarchy,
): ExpectedHierarchyStatuses {
  return {
    campaign: "PAUSED",
    adSets: Object.fromEntries(
      expected.adSets.map((set) => [set.id, "PAUSED"]),
    ),
    ads: Object.fromEntries(
      expected.adSets.flatMap((set) =>
        set.ads.map((ad) => [ad.id, "PAUSED"] as const),
      ),
    ),
  };
}
function validHierarchyStatuses(
  expected: ExpectedRemoteHierarchy,
  statuses: ExpectedHierarchyStatuses,
): boolean {
  const adSetIds = expected.adSets.map((set) => set.id).sort();
  const adIds = expected.adSets
    .flatMap((set) => set.ads.map((ad) => ad.id))
    .sort();
  const exactKeys = (record: Record<string, string>, ids: string[]) =>
    sameIds(Object.keys(record), ids) &&
    Object.values(record).every(
      (value) => value === "PAUSED" || value === "ACTIVE",
    );
  return (
    (statuses.campaign === "PAUSED" || statuses.campaign === "ACTIVE") &&
    exactKeys(statuses.adSets, adSetIds) &&
    exactKeys(statuses.ads, adIds)
  );
}
function failedInspection(
  observedAt: string,
  campaignStatus: string | null,
  blockers: Array<{ code: string; message: string }>,
): RemoteHierarchyInspection {
  return {
    complete: false,
    observedAt,
    fingerprint: null,
    campaignStatus,
    blockers,
    membership: null,
  };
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
  budget: MetaReadBudget,
): Promise<T | undefined> {
  const url = new URL(GRAPH_ROOT + "/" + apiVersion + "/" + id);
  url.searchParams.set("fields", fields);
  url.searchParams.set("access_token", token);
  url.searchParams.set("appsecret_proof", proofValue);
  const signal = consumeReadBudget(budget);
  if (!signal) return undefined;
  try {
    const response = await transport(url, {
      method: "GET",
      cache: "no-store",
      signal,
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
  kind: MetaListKind,
  budget: MetaReadBudget,
): Promise<{ items: T[]; blockers: Array<{ code: string; message: string }> }> {
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  const expectedPath = "/" + apiVersion + "/" + cleanPath;
  let nextUrl = new URL(GRAPH_ROOT + expectedPath);
  nextUrl.searchParams.set("fields", listFields(kind));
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
    const signal = consumeReadBudget(budget);
    if (!signal) {
      blockers.push({
        code: "traversal_budget_exhausted",
        message:
          "Provider hierarchy exceeded the bounded request or time budget.",
      });
      break;
    }
    let response: Response;
    try {
      response = await transport(nextUrl, {
        method: "GET",
        cache: "no-store",
        signal,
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
      if (items.length >= maxItems) {
        blockers.push({
          code: "hierarchy_limit",
          message: "Meta hierarchy exceeds a supported object limit.",
        });
        return { items, blockers };
      }
      items.push(item);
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
  const expected = [...right].sort();
  const actual = [...left].sort();
  return (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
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
