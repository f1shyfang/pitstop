import { createHash } from "node:crypto";

/** Stable policy identity. A policy change that affects access requires a new version. */
export const PILOT_POLICY_VERSION = "mvp-free-pilot-v1" as const;

export const PILOT_METERS = [
  "creative.static",
  "creative.video",
  "intelligence.research",
  "intelligence.competitors",
  "planning.relay",
  "storage.bytes",
  "publishing.connections",
  "publishing.posts",
  "planning.campaigns",
  "advertising.campaigns",
] as const;

export type PilotMeter = (typeof PILOT_METERS)[number];
export type PilotProducer =
  | "creative"
  | "intelligence"
  | "planning"
  | "publishing"
  | "advertising";

export const PILOT_POLICY = deepFreeze({
  version: PILOT_POLICY_VERSION,
  enrollmentSlotsPerVerifiedActor: 2,
  meters: {
    "creative.static": { limit: "50", kind: "lifetime" },
    "creative.video": { limit: "10", kind: "lifetime" },
    "intelligence.research": { limit: "20", kind: "lifetime" },
    "intelligence.competitors": { limit: "10", kind: "capacity" },
    "planning.relay": { limit: "100", kind: "lifetime" },
    "storage.bytes": { limit: "1073741824", kind: "capacity" },
    "publishing.connections": { limit: "5", kind: "capacity" },
    "publishing.posts": { limit: "50", kind: "lifetime" },
    "planning.campaigns": { limit: "10", kind: "capacity" },
    "advertising.campaigns": { limit: "10", kind: "capacity" },
  },
  producerMeters: {
    creative: ["creative.static", "creative.video", "storage.bytes"],
    intelligence: ["intelligence.research", "intelligence.competitors"],
    planning: ["planning.relay", "planning.campaigns"],
    publishing: ["publishing.connections", "publishing.posts"],
    advertising: ["advertising.campaigns"],
  },
  ownerCapacityMeters: [
    "planning.campaigns",
    "advertising.campaigns",
    "intelligence.competitors",
  ],
  relay: {
    maxInputTokens: 8192,
    maxOutputTokens: 2048,
    requestsPerOperation: 1,
  },
  research: {
    maxResponseBytes: 2097152,
    maxAggregateResponseBytes: 20971520,
    competitorAds: {
      maxCompetitors: 10,
      distinctCurrentWorkspaceIdsOnly: true,
      requestsPerCompetitor: 1,
      pagesPerCompetitor: 1,
      maxAdsPerCompetitor: 100,
      maxTotalObservations: 1000,
    },
    sourceSearch: {
      provider: "Tavily",
      maxQueryCharacters: 500,
      requests: 1,
      maxResults: 10,
      paging: false,
      crawling: false,
    },
    analysis: {
      maxEvidenceIds: 10,
      evidenceScope: "current_workspace",
      maxInputTokens: 8192,
      completions: 1,
      maxOutputTokens: 2048,
      maxInsights: 10,
      rejectExtraFields: true,
    },
    maxChildSubmissions: { competitorAds: 10, otherOperation: 1 },
    uncertainSubmission: "lookup_or_idempotent_reconcile_no_blind_retry",
  },
  creative: { outputsPerOperation: 1 },
  provisioning: {
    supplierPurchase: {
      state: "deferred",
      reason: "supplier_purchasing_deferred",
    },
    existingAccountSetupMeter: "publishing.connections",
  },
} as const);

export type PilotPolicy = typeof PILOT_POLICY;
export type PilotMeterKind = PilotPolicy["meters"][PilotMeter]["kind"];
export const PILOT_OWNER_CAPACITY_METERS = PILOT_POLICY.ownerCapacityMeters;
export type PilotOwnerCapacityMeter =
  (typeof PILOT_OWNER_CAPACITY_METERS)[number];

/** Closed mapping: no caller-provided meter can widen a producer's authority. */
export const PILOT_PRODUCER_METERS: Readonly<
  Record<PilotProducer, readonly PilotMeter[]>
> = PILOT_POLICY.producerMeters;

const POLICY_CANONICAL = canonicalJson(PILOT_POLICY);
export const PILOT_POLICY_HASH = createHash("sha256")
  .update(POLICY_CANONICAL, "utf8")
  .digest("hex");

export function isPilotMeter(value: unknown): value is PilotMeter {
  return (
    typeof value === "string" &&
    (PILOT_METERS as readonly string[]).includes(value)
  );
}

export function isPilotProducer(value: unknown): value is PilotProducer {
  return (
    typeof value === "string" && Object.hasOwn(PILOT_PRODUCER_METERS, value)
  );
}

export function producerOwnsPilotMeter(
  producer: unknown,
  meter: unknown,
): boolean {
  return (
    isPilotProducer(producer) &&
    isPilotMeter(meter) &&
    PILOT_PRODUCER_METERS[producer].includes(meter)
  );
}

/** Serialize policy data with sorted object keys so the hash is reproducible. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value))
      throw new TypeError("Policy numbers must be safe integers");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new TypeError("Policy contains an unsupported value");
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
