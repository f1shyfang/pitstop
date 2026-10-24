import { createHmac } from "node:crypto";
import type { CampaignSnapshot, FieldIssue } from "../domain/advertising";
import {
  validateDestinationUrl,
  validateSchedule,
} from "../domain/advertising";
import type {
  AdvertisingProvider,
  ProviderAvailability,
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
  effective_status?: string;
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
    step: Pick<ProviderDispatchStep, "method" | "path" | "body">,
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
        if (!isRecord(set.targeting) || !isRecord(set.targeting.geo_locations))
          issues.push(
            issue(
              `adSets.${set.id}.targeting`,
              "targeting_required",
              "Meta traffic ads require validated geographic targeting.",
            ),
          );
        if (
          !isRecord(set.placements) ||
          !Array.isArray(set.placements.publisher_platforms) ||
          set.placements.publisher_platforms.length < 1
        )
          issues.push(
            issue(
              `adSets.${set.id}.placements`,
              "placements_required",
              "Select verified publisher placements.",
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
        if (
          set.startsAt &&
          campaign.startsAt &&
          Date.parse(set.startsAt) < Date.parse(campaign.startsAt)
        )
          issues.push(
            issue(
              `adSets.${set.id}.startsAt`,
              "outside_campaign_schedule",
              "Ad set starts before the campaign.",
            ),
          );
        if (
          set.endsAt &&
          campaign.endsAt &&
          Date.parse(set.endsAt) > Date.parse(campaign.endsAt)
        )
          issues.push(
            issue(
              `adSets.${set.id}.endsAt`,
              "outside_campaign_schedule",
              "Ad set ends after the campaign.",
            ),
          );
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
            campaign_id: `{{${campaign.id}}}`,
            optimization_goal: accountLimits.trafficOptimizationGoal ?? "",
            billing_event: accountLimits.trafficBillingEvent ?? "",
            targeting: JSON.stringify(
              mergeTargetingPlacements(set.targeting, set.placements),
            ),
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
              object_story_spec: JSON.stringify({
                page_id: ad.pageId,
                link_data: {
                  image_hash: ad.providerImageHash,
                  message: ad.message,
                  link: ad.destinationUrl,
                },
              }),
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
              adset_id: `{{${set.id}}}`,
              creative: JSON.stringify({
                creative_id: `{{${creativeLocalId}}}`,
              }),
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
        if (typeof result.id !== "string" || result.id.length > 255)
          return {
            state: "unknown",
            safeError: "Meta response did not include a verifiable object ID.",
          };
        return {
          state: "confirmed",
          providerId: result.id,
          providerStatus: "PAUSED",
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
      kind: ProviderDispatchStep["kind"],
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
          "id,status,effective_status,account_id,campaign_id,adset_id",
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
        if (result.id !== providerId || typeof result.status !== "string")
          return {
            state: "unknown",
            safeError: "Meta lookup did not establish the object's status.",
          };
        return {
          state: "confirmed",
          providerId,
          providerStatus: result.status,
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
): Pick<ProviderDispatchStep, "method" | "path" | "body"> {
  return {
    method: step.method,
    path: step.path,
    body: Object.fromEntries(
      Object.entries(step.body).map(([key, value]) => [
        key,
        value.replace(/\{\{([^}]+)\}\}/g, (_, ref: string) => {
          const resolved = remoteIds.get(ref);
          if (!resolved)
            throw new Error("Missing confirmed parent provider object");
          return resolved;
        }),
      ]),
    ),
  };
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
