import { z } from "zod";

export const CHILD_CREATE_PROTOCOL = "advertising.child-create.v1" as const;
export const childCreateRequestKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{16,128}$/);
export type ChildCreateOperation = "adset.create" | "ad.create";
const instant = z
  .string()
  .trim()
  .nullable()
  .optional()
  .refine(
    (value) =>
      value === undefined ||
      value === null ||
      (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      ) &&
        Number.isFinite(Date.parse(value))),
    "Use an ISO timestamp with Z or an explicit UTC offset.",
  );
export const childCreateAdSetInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    targeting: z.record(z.string(), z.unknown()).optional(),
    placements: z.record(z.string(), z.unknown()).optional(),
    startsAt: instant,
    endsAt: instant,
  })
  .strict();
export const childCreateAdInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    creativeReference: z.string().uuid().nullable().optional(),
    creativeVersion: z.string().max(128).nullable().optional(),
    pageId: z.string().max(128).nullable().optional(),
    message: z.string().max(10_000).nullable().optional(),
    destinationUrl: z.string().url().max(2048).nullable().optional(),
  })
  .strict();
export const childCreateAdSetBodySchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    adSet: childCreateAdSetInputSchema,
  })
  .strict();
export const childCreateAdBodySchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    ad: childCreateAdInputSchema,
  })
  .strict();
export type ChildCreateBody =
  | z.infer<typeof childCreateAdSetBodySchema>
  | z.infer<typeof childCreateAdBodySchema>;
export const childCreateReceiptSchema = z
  .object({
    protocol: z.literal(CHILD_CREATE_PROTOCOL),
    operation: z.enum(["adset.create", "ad.create"]),
    requestKey: childCreateRequestKeySchema,
    commandHash: z.string().regex(/^[0-9a-f]{64}$/),
    childId: z.uuid(),
    campaignId: z.uuid(),
    adSetId: z.uuid(),
    campaignRevisionAfterCreate: z
      .number()
      .int()
      .positive()
      .max(9000000000000000),
  })
  .strict();
export type ChildCreateReceipt = z.infer<typeof childCreateReceiptSchema>;
export function validateChildCreateRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 8999999999999999)
    throw Error("Invalid keyed creation revision.");
}
/** Canonical parsed JSON only. No defaults, date conversion, Unicode or array reordering. */
export function stableChildCreateJson(value: unknown): string {
  const active = new Set<object>();
  function encode(item: unknown): string {
    if (item === null) return "null";
    if (typeof item === "string" || typeof item === "boolean")
      return JSON.stringify(item);
    if (typeof item === "number" && Number.isFinite(item))
      return JSON.stringify(item);
    if (typeof item !== "object" || active.has(item))
      throw Error("Unsupported creation JSON value.");
    if (
      !Array.isArray(item) &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      throw Error("Unsupported creation JSON object.");
    active.add(item);
    const result = Array.isArray(item)
      ? `[${item.map((value) => encode(value)).join(",")}]`
      : `{${Object.keys(item)
          .sort()
          .map(
            (key) =>
              `${JSON.stringify(key)}:${encode((item as Record<string, unknown>)[key])}`,
          )
          .join(",")}}`;
    active.delete(item);
    return result;
  }
  return encode(value);
}
export function childCreateCommandText(input: {
  operation: ChildCreateOperation;
  workspaceId: string;
  actorId: string;
  campaignId: string;
  adSetId: string | null;
  body: ChildCreateBody;
}): string {
  validateChildCreateRevision(input.body.expectedRevision);
  return stableChildCreateJson({
    protocol: CHILD_CREATE_PROTOCOL,
    operation: input.operation,
    workspaceId: input.workspaceId.toLowerCase(),
    actorId: input.actorId.toLowerCase(),
    campaignId: input.campaignId.toLowerCase(),
    adSetId: input.adSetId?.toLowerCase() ?? null,
    body: input.body,
  });
}
