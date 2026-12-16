import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { IntelligenceError } from "../domain/errors";
import { validatedSourceQuery } from "./source-query";

export const RESEARCH_PROTOCOL = "pilot_research_v1" as const;
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const keyId = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u);
const ordinal = z.number().int().min(0).max(9);
// PostgreSQL UUID text is lowercase; commitments must survive persistence.
const canonicalUuid = z.uuid().transform((value) => value.toLowerCase());
const competitorIdsSchema = z
  .array(canonicalUuid)
  .min(1)
  .max(10)
  .refine((ids) => new Set(ids).size === ids.length)
  .transform((ids) => ids.sort());
const sourceChild = z.strictObject({
  ordinal,
  provider: z.literal("tavily"),
  adapterProtocol: z.literal("tavily-source/v1"),
  targetKind: z.literal("source"),
  queryDigest: digest,
  digestKeyId: keyId,
  requestDigest: digest,
});
const competitorChild = z.strictObject({
  ordinal,
  provider: z.literal("meta_ad_library"),
  adapterProtocol: z.literal("meta-ad-library/v1"),
  targetKind: z.literal("competitor"),
  competitorId: canonicalUuid,
  targetVersion: z.number().int().positive().max(2_147_483_647),
  digestKeyId: keyId,
  requestDigest: digest,
});
const childSchema = z.discriminatedUnion("targetKind", [
  sourceChild,
  competitorChild,
]);
const typeSchema = z.enum([
  "customer_sources",
  "trend_sources",
  "competitor_ads",
]);
export type PilotResearchType = z.infer<typeof typeSchema>;
export type PilotResearchChild = Readonly<z.infer<typeof childSchema>>;
export type ResearchDigestKey = Readonly<{ id: string; secret: string }>;

function invalid(): never {
  throw new IntelligenceError("validation", "invalid_research_plan");
}

/** Content-free storage plan with exact, distinct persisted target identities. */
export function researchPlan(type: PilotResearchType, input: unknown) {
  const parsed = z.array(childSchema).min(1).max(10).safeParse(input);
  if (!typeSchema.safeParse(type).success || !parsed.success) invalid();
  const children = parsed.data.sort((a, b) => a.ordinal - b.ordinal);
  if (
    children.some((child, index) => child.ordinal !== index) ||
    new Set(children.map((child) => child.requestDigest)).size !==
      children.length ||
    (type === "competitor_ads" &&
      new Set(
        children.map((child) =>
          child.targetKind === "competitor" ? child.competitorId : null,
        ),
      ).size !== children.length) ||
    children.some(
      (child) =>
        child.targetKind !==
        (type === "competitor_ads" ? "competitor" : "source"),
    ) ||
    (type !== "competitor_ads" && children.length !== 1)
  )
    invalid();
  const frozen = Object.freeze(children.map((child) => Object.freeze(child)));
  return Object.freeze({
    children: frozen,
    plannedCount: frozen.length,
    planHash: createHash("sha256")
      .update(canonicalJson({ protocol: RESEARCH_PROTOCOL, type, children }))
      .digest("hex"),
  });
}

function keyedDigest(key: ResearchDigestKey, domain: string, value: unknown) {
  if (!keyId.safeParse(key.id).success || !key.secret)
    throw new IntelligenceError(
      "unavailable",
      "research_digest_key_unavailable",
    );
  return createHmac("sha256", key.secret)
    .update(canonicalJson({ protocol: RESEARCH_PROTOCOL, domain, value }))
    .digest("hex");
}

/** Scope deliberately excludes operation/config/generation/version changes. */
export function sourceResearchDigests(
  type: "customer_sources" | "trend_sources",
  query: string,
  key: ResearchDigestKey,
) {
  if (type !== "customer_sources" && type !== "trend_sources") invalid();
  const validated = validatedSourceQuery(query);
  return Object.freeze({
    keyId: key.id,
    semanticScopeHash: keyedDigest(key, "semantic-scope", {
      type,
      query: validated.normalize("NFKC"),
    }),
    queryDigest: keyedDigest(key, "source-query", validated),
    requestDigest: keyedDigest(key, "provider-request", {
      provider: "tavily",
      adapterProtocol: "tavily-source/v1",
      query: validated,
      maxResults: 10,
      depth: "basic",
      includeAnswer: false,
      includeRawContent: false,
    }),
  });
}

const intentSchema = z.strictObject({
  jobId: canonicalUuid,
  type: typeSchema,
  configRevision: digest,
  generation: z.number().int().positive().max(2_147_483_647),
});

/** Never accepts plaintext inputs or a caller-supplied plan hash/count. */
export function researchReservationIntent(input: unknown, children: unknown) {
  const parsed = intentSchema.safeParse(input);
  if (!parsed.success) invalid();
  const plan = researchPlan(parsed.data.type, children);
  return canonicalJson({
    protocol: RESEARCH_PROTOCOL,
    ...parsed.data,
    provider:
      parsed.data.type === "competitor_ads" ? "meta_ad_library" : "tavily",
    plannedCount: plan.plannedCount,
    planHash: plan.planHash,
  });
}

// Older clients did not transmit versions. When a review is supplied it
// covers precisely the selected targets and is part of replay identity.
export const reviewedCompetitorVersions = z.record(
  z.uuid().refine((id) => id === id.toLowerCase()),
  z.number().int().positive().max(2_147_483_647),
);
export const competitorCommandSchema = z
  .strictObject({
    type: z.literal("competitor_ads"),
    competitorIds: competitorIdsSchema,
    expectedVersions: reviewedCompetitorVersions.optional(),
  })
  .refine(
    ({ competitorIds, expectedVersions }) =>
      !expectedVersions ||
      (Object.keys(expectedVersions).length === competitorIds.length &&
        competitorIds.every((id) => Object.hasOwn(expectedVersions, id))),
  );

const commandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("customer_sources"), query: z.string() }),
  z.strictObject({ type: z.literal("trend_sources"), query: z.string() }),
  competitorCommandSchema,
]);

/** Permanent request identity is distinct from command and provider-request identity. */
export function researchRequestDigests(
  clientKey: string,
  command: unknown,
  key: ResearchDigestKey,
) {
  if (
    typeof clientKey !== "string" ||
    !/^[\x21-\x7e]{16,128}$/u.test(clientKey)
  )
    invalid();
  const parsed = commandSchema.safeParse(command);
  if (!parsed.success) invalid();
  const value =
    parsed.data.type === "competitor_ads"
      ? parsed.data
      : {
          type: parsed.data.type,
          query: validatedSourceQuery(parsed.data.query),
        };
  return Object.freeze({
    keyId: key.id,
    requestKeyDigest: keyedDigest(key, "request-key", clientKey),
    commandDigest: keyedDigest(key, "command", value),
  });
}

const competitorRequestSchema = z.strictObject({
  competitorId: canonicalUuid,
  targetVersion: z.number().int().positive().max(2_147_483_647),
  metaPageId: z.string().regex(/^\d{1,32}$/u),
  apiVersion: z.string().regex(/^v\d+\.\d+$/u),
  // Preserve actual wire ordering/case; do not silently normalize the request.
  countries: z.array(z.string().min(1).max(64)).min(1).max(256),
});

/** Set scope excludes mutable target/provider inputs and preserves singleton identity. */
export function competitorResearchScope(
  competitorIds: unknown,
  key: ResearchDigestKey,
) {
  const parsed = competitorIdsSchema.safeParse(competitorIds);
  if (!parsed.success) invalid();
  const ids = Object.freeze(parsed.data);
  return Object.freeze({
    keyId: key.id,
    competitorIds: ids,
    semanticScopeHash: keyedDigest(key, "semantic-scope", {
      type: "competitor_ads",
      competitorIds: ids,
    }),
  });
}

/** Exact snapshots from one provider configuration become a deterministic plan. */
export function competitorResearchPlan(input: unknown, key: ResearchDigestKey) {
  const parsed = z
    .array(competitorRequestSchema)
    .min(1)
    .max(10)
    .safeParse(input);
  if (!parsed.success) invalid();
  const scope = competitorResearchScope(
    parsed.data.map((target) => target.competitorId),
    key,
  );
  const first = parsed.data[0];
  if (!first) invalid();
  const countries = JSON.stringify(first.countries);
  if (
    parsed.data.some(
      (target) =>
        target.apiVersion !== first.apiVersion ||
        JSON.stringify(target.countries) !== countries,
    )
  )
    invalid();
  const targets = parsed.data.sort((a, b) =>
    a.competitorId < b.competitorId
      ? -1
      : a.competitorId > b.competitorId
        ? 1
        : 0,
  );
  const plan = researchPlan(
    "competitor_ads",
    targets.map((target, ordinal) => ({
      ordinal,
      provider: "meta_ad_library",
      adapterProtocol: "meta-ad-library/v1",
      targetKind: "competitor",
      competitorId: target.competitorId,
      targetVersion: target.targetVersion,
      digestKeyId: key.id,
      requestDigest: competitorResearchDigests(target, key).requestDigest,
    })),
  );
  const children = Object.freeze(
    plan.children.map((child) => {
      if (child.targetKind !== "competitor") invalid();
      return child;
    }),
  );
  return Object.freeze({ ...scope, ...plan, children });
}

/** One admitted Meta target/page; only the provider commitment includes mutable inputs. */
export function competitorResearchDigests(
  input: unknown,
  key: ResearchDigestKey,
) {
  const parsed = competitorRequestSchema.safeParse(input);
  if (!parsed.success) invalid();
  const value = parsed.data;
  return Object.freeze({
    keyId: key.id,
    semanticScopeHash: competitorResearchScope([value.competitorId], key)
      .semanticScopeHash,
    requestDigest: keyedDigest(key, "provider-request", {
      provider: "meta_ad_library",
      adapterProtocol: "meta-ad-library/v1",
      competitorId: value.competitorId,
      targetVersion: value.targetVersion,
      method: "GET",
      apiVersion: value.apiVersion,
      metaPageId: value.metaPageId,
      countries: value.countries,
      fields: [
        "id",
        "ad_snapshot_url",
        "ad_creative_bodies",
        "ad_delivery_start_time",
      ],
      limit: 100,
    }),
  });
}
