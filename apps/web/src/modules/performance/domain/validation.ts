import { z } from "zod";
import { PerformanceError } from "./contracts";

const uuid = z.string().uuid();
export const utcTimestamp = z
  .string()
  .datetime({ offset: false })
  .transform((value) => new Date(value));
export const idempotencyKey = z.string().trim().min(8).max(200);
function millis(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}
const decimal = z
  .string()
  .regex(/^(0|[1-9][0-9]*|-[1-9][0-9]*)$/)
  .max(20);

export function parseBigintString(
  value: string,
  options: { nonNegative?: boolean } = {},
): string {
  if (!decimal.safeParse(value).success)
    throw new PerformanceError(
      "VALIDATION",
      "Expected a bounded decimal integer string",
      400,
    );
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    throw new PerformanceError("VALIDATION", "Invalid integer", 400);
  }
  if (
    parsed < BigInt("-9223372036854775808") ||
    parsed > BigInt("9223372036854775807") ||
    (options.nonNegative && parsed < BigInt("0"))
  ) {
    throw new PerformanceError(
      "VALIDATION",
      "Integer is outside the supported range",
      400,
    );
  }
  return parsed.toString();
}

export const analyticsQuerySchema = z
  .object({
    from: utcTimestamp,
    to: utcTimestamp,
    platform: z
      .enum(["tiktok", "instagram", "youtube", "linkedin", "meta"])
      .optional(),
    accountId: uuid.optional(),
    formatId: uuid.optional(),
    avatarId: uuid.optional(),
    campaignId: uuid.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const span =
      millis(value.to as unknown as string | Date) -
      millis(value.from as unknown as string | Date);
    if (span <= 0 || span > 366 * 24 * 60 * 60 * 1000)
      context.addIssue({
        code: "custom",
        message: "Range must be positive and at most 366 days",
      });
  });

export const conversionItemSchema = z
  .object({
    sourceEventId: z.string().min(1).max(200),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    type: z.enum(["signup", "purchase"]),
    occurredAt: utcTimestamp,
    token: z.string().min(1).max(256).nullable().optional(),
    amountMinor: decimal.nullable().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const amount = value.amountMinor;
    if (amount !== undefined && amount !== null) {
      try {
        parseBigintString(amount);
      } catch {
        context.addIssue({
          code: "custom",
          path: ["amountMinor"],
          message: "Invalid amount",
        });
      }
      if (!value.currency)
        context.addIssue({
          code: "custom",
          path: ["currency"],
          message: "Currency is required with amount",
        });
    }
    if (
      (value.amountMinor === undefined || value.amountMinor === null) &&
      value.currency != null
    )
      context.addIssue({
        code: "custom",
        path: ["currency"],
        message: "Currency cannot be supplied without an amount",
      });
  });

export const conversionsImportSchema = z
  .object({
    sourceId: uuid,
    items: z.array(conversionItemSchema).min(1).max(100),
  })
  .strict();
export const adjustmentItemSchema = z
  .object({
    /** Immutable provider refund/correction event identity. */
    sourceEventId: z.string().min(1).max(200),
    /** Existing conversion event whose revenue is adjusted. */
    conversionSourceEventId: z.string().min(1).max(200),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    amountMinor: decimal,
    currency: z.string().regex(/^[A-Z]{3}$/),
    reason: z.enum(["refund", "correction", "chargeback"]),
  })
  .strict()
  .superRefine((value, context) => {
    try {
      parseBigintString(value.amountMinor);
    } catch {
      context.addIssue({
        code: "custom",
        path: ["amountMinor"],
        message: "Invalid adjustment amount",
      });
    }
  });
export const adjustmentsImportSchema = z
  .object({
    sourceId: uuid,
    items: z.array(adjustmentItemSchema).min(1).max(100),
  })
  .strict();
export const touchpointItemSchema = z
  .object({
    sourceEventId: z.string().min(1).max(200),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    token: z.string().min(1).max(256),
    placementId: z.string().uuid(),
    clickedAt: utcTimestamp,
  })
  .strict();
export const touchpointCoverageSchema = z
  .object({
    token: z.string().min(1).max(256),
    start: utcTimestamp,
    end: utcTimestamp,
    closedThrough: utcTimestamp,
    complete: z.boolean(),
  })
  .strict();
export const touchpointsImportSchema = z
  .object({
    sourceId: uuid,
    items: z.array(touchpointItemSchema).max(100),
    coverage: z.array(touchpointCoverageSchema).max(100),
  })
  .strict()
  .refine((value) => value.items.length + value.coverage.length > 0);
export const conversionsQuerySchema = z
  .object({ from: utcTimestamp, to: utcTimestamp })
  .strict()
  .superRefine((value, context) => {
    const span =
      millis(value.to as unknown as string | Date) -
      millis(value.from as unknown as string | Date);
    if (span <= 0 || span > 366 * 24 * 60 * 60 * 1000)
      context.addIssue({
        code: "custom",
        message: "Range must be positive and at most 366 days",
      });
  });
export const syncRequestSchema = z
  .object({
    sourceId: uuid,
    from: utcTimestamp,
    to: utcTimestamp,
  })
  .strict()
  .superRefine((value, context) => {
    const span =
      millis(value.to as unknown as string | Date) -
      millis(value.from as unknown as string | Date);
    if (span <= 0 || span > 366 * 24 * 60 * 60 * 1000)
      context.addIssue({
        code: "custom",
        message: "Range must be positive and at most 366 days",
      });
  });
export const learningRequestSchema = z
  .object({
    from: utcTimestamp,
    to: utcTimestamp,
    platform: z.enum(["tiktok", "instagram", "youtube", "linkedin", "meta"]),
    dimension: z.enum(["campaignId", "formatId", "avatarId"]),
  })
  .strict()
  .superRefine((value, context) => {
    const span =
      millis(value.to as unknown as string | Date) -
      millis(value.from as unknown as string | Date);
    if (span <= 0 || span > 366 * 24 * 60 * 60 * 1000)
      context.addIssue({
        code: "custom",
        message: "Range must be positive and at most 366 days",
      });
  });
export const decisionSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();

export function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new PerformanceError("VALIDATION", "Request validation failed", 400);
  return result.data;
}

export function assertImportTime(value: Date, now = new Date()): void {
  if (
    value.getTime() < now.getTime() - 366 * 86400000 ||
    value.getTime() > now.getTime() + 5 * 60000
  ) {
    throw new PerformanceError(
      "VALIDATION",
      "Timestamp is outside the accepted import window",
      400,
    );
  }
}

export function isUuid(value: string): boolean {
  return uuid.safeParse(value).success;
}
