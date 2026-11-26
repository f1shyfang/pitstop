import { z } from "zod";
import { sha256, stableJson } from "./operations";

const id = z.uuid().transform((value) => value.toLowerCase());
const revision = z.number().int().positive().max(8_999_999_999_999_999);
// Preserve the existing campaign HTTP precision/offset grammar. The resolver
// already constructs JS Dates, so no new microsecond acceptance is introduced.
const instant = z
  .string()
  .trim()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u,
  )
  .refine(
    (value) => Number.isFinite(Date.parse(value)),
    "Use an ISO timestamp with an explicit offset.",
  )
  .transform((value) => new Date(value).toISOString());
export const advertisingCapacityRequestKey = z
  .string()
  .regex(/^[!-~]{16,128}$/u);

/** This is server-resolved draft material, not an HTTP entitlement assertion.
 * The actual repository must resolve account currency/exponent/timezone using
 * its existing validation before preparation, then SQL compares the result to
 * the exact actual new campaign. No provider permission/funding is claimed. */
export const advertisingCampaignCapacityMaterial = z
  .strictObject({
    accountId: id.nullable(),
    planningReference: id.nullable(),
    planningVersion: z.string().min(1).max(128).nullable(),
    name: z.string().trim().min(1).max(120),
    objective: z.string().max(80).nullable(),
    budgetMode: z.enum(["daily", "lifetime"]).nullable(),
    amountMinor: z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/u)
      .nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    startsAt: instant.nullable(),
    endsAt: instant.nullable(),
    displayTimezone: z.string().max(128).nullable(),
  })
  .superRefine((value, context) => {
    if ((value.planningReference === null) !== (value.planningVersion === null))
      context.addIssue({
        code: "custom",
        message: "Planning identity and version must be bound together.",
      });
    if (
      (value.budgetMode === null) !== (value.amountMinor === null) ||
      (value.budgetMode === null) !== (value.currency === null)
    )
      context.addIssue({
        code: "custom",
        message: "A resolved budget must have mode, minor units and currency.",
      });
  });

const create = z.strictObject({
  operation: z.literal("advertising.campaign.create"),
  material: advertisingCampaignCapacityMaterial,
});
const archive = z.strictObject({
  operation: z.literal("advertising.campaign.archive"),
  campaignId: id,
  expectedRevision: revision,
  expectedIntentGeneration: revision,
});
export const advertisingCapacityIntent = z.discriminatedUnion("operation", [
  create,
  archive,
]);
export type AdvertisingCampaignCapacityMaterial = z.infer<
  typeof advertisingCampaignCapacityMaterial
>;
export type AdvertisingCapacityIntent = z.infer<
  typeof advertisingCapacityIntent
>;

/** Own all parsed primitives before any await. Same-key replay must compare
 * these retained bytes, never mutable caller objects or current dependencies.
 * A canonical digest is identity only; it never authorizes a slot/effect. */
export function ownAdvertisingCapacityIntent(
  input: unknown,
  originalRequestDigest: string,
) {
  const requestDigest = z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .parse(originalRequestDigest);
  const parsed = advertisingCapacityIntent.parse(input);
  const intent = Object.freeze(
    parsed.operation === "advertising.campaign.create"
      ? { ...parsed, material: Object.freeze({ ...parsed.material }) }
      : { ...parsed },
  );
  const canonical = stableJson({
    protocol: "advertising-pilot-owner-v1",
    requestDigest,
    ...intent,
  });
  return Object.freeze({
    intent,
    requestDigest,
    canonical,
    digest: sha256(canonical),
  });
}

/** Raw normalized user identity is retained separately from current resolved
 * account/currency material. Compare this digest on replay before dependencies. */
export const advertisingCapacityUserCommand = z.discriminatedUnion(
  "operation",
  [
    z.strictObject({
      operation: z.literal("advertising.campaign.create"),
      input: z.strictObject({
        name: z.string().trim().min(1).max(120),
        objective: z.string().trim().max(80).nullable().default(null),
        accountId: id.nullable().default(null),
        budgetMode: z.enum(["daily", "lifetime"]).nullable().default(null),
        amount: z
          .string()
          .regex(/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/u)
          .nullable()
          .default(null),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/u)
          .nullable()
          .default(null),
        startsAt: instant.nullable().default(null),
        endsAt: instant.nullable().default(null),
        timezone: z.string().trim().max(128).nullable().default(null),
      }),
    }),
    archive,
  ],
);
export function ownAdvertisingCapacityCommand(input: unknown) {
  const parsed = advertisingCapacityUserCommand.parse(input);
  const command = Object.freeze(
    parsed.operation === "advertising.campaign.create"
      ? { ...parsed, input: Object.freeze({ ...parsed.input }) }
      : { ...parsed },
  );
  const canonical = stableJson({
    protocol: "advertising-owner-command-v1",
    ...command,
  });
  return Object.freeze({ command, canonical, digest: sha256(canonical) });
}
