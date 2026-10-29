export type BudgetMode = "daily" | "lifetime";
export type CampaignLifecycle =
  | "draft"
  | "submitting"
  | "reconciliation_required"
  | "accepted"
  | "rejected"
  | "archived";
export type OperationState =
  | "queued"
  | "running"
  | "reconciliation_required"
  | "accepted"
  | "rejected"
  | "manual_resolution_required";

export type AdvertisingAccount = {
  id: string;
  workspaceId: string;
  provider: "meta";
  externalAccountId: string;
  name: string;
  currency: string;
  minorUnitExponent: number;
  timezone: string;
  state: "connected" | "expired" | "error" | "disconnected";
  revision: number;
  verifiedAt: Date;
};

export type CampaignDraft = {
  id: string;
  workspaceId: string;
  accountId: string | null;
  name: string;
  objective: string | null;
  lifecycle: CampaignLifecycle;
  revision: number;
  budgetMode: BudgetMode | null;
  amountMinor: string | null;
  currency: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
};

export type CampaignSnapshot = {
  schemaVersion: 1;
  campaign: CampaignDraft;
  account: Pick<
    AdvertisingAccount,
    | "id"
    | "provider"
    | "externalAccountId"
    | "name"
    | "currency"
    | "timezone"
    | "revision"
  > & {
    /** Verified account-level provider budget limits, preserved as exact minor-unit strings. */
    minimumDailyMinor?: string;
    minimumLifetimeMinor?: string;
    maximumBudgetMinor?: string;
    /** Provider-confirmed delivery settings; absent values block launch. */
    trafficOptimizationGoal?: string;
    trafficBillingEvent?: string;
    trafficPromotedObject?: Record<string, unknown> | null;
  };
  adSets: Array<{
    id: string;
    name: string;
    targeting: Record<string, unknown>;
    placements: Record<string, unknown>;
    startsAt: string | null;
    endsAt: string | null;
    ads: Array<{
      id: string;
      name: string;
      creativeReference: string | null;
      creativeVersion: string | null;
      providerImageHash: string | null;
      pageId: string | null;
      message: string | null;
      destinationUrl: string | null;
      /** Immutable ready-media manifest captured and hashed at review time. */
      creativeAsset?: {
        checksumSha256: string;
        mimeType: "image/jpeg" | "image/png" | "image/webp";
        measuredBytes: number;
        width: number;
        height: number;
      } | null;
    }>;
  }>;
};

export type FieldIssue = { path: string; code: string; message: string };

export type CampaignBudgetLimits = Pick<
  NonNullable<CampaignSnapshot["account"]>,
  "minimumDailyMinor" | "minimumLifetimeMinor" | "maximumBudgetMinor"
>;

/** Project only positive decimal-string facts from server-owned account capabilities. */
export function projectCampaignBudgetLimits(
  capabilities: unknown,
): CampaignBudgetLimits {
  const record = isRecord(capabilities) ? capabilities : {};
  const positiveDecimal = (value: unknown): string | undefined => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
    try {
      return BigInt(value) > BigInt(0) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const minimumDailyMinor = positiveDecimal(record.minimumDailyMinor);
  const minimumLifetimeMinor = positiveDecimal(record.minimumLifetimeMinor);
  const maximumBudgetMinor = positiveDecimal(record.maximumBudgetMinor);
  return {
    ...(minimumDailyMinor ? { minimumDailyMinor } : {}),
    ...(minimumLifetimeMinor ? { minimumLifetimeMinor } : {}),
    ...(maximumBudgetMinor ? { maximumBudgetMinor } : {}),
  };
}

/** Validate selected-mode account limits and amount without coercion or unsafe BigInt calls. */
export function validateCampaignBudget(input: {
  budgetMode: unknown;
  amountMinor: unknown;
  limits: unknown;
}): FieldIssue[] {
  const limits = projectCampaignBudgetLimits(input.limits);
  const issues: FieldIssue[] = [];
  const validAmount =
    typeof input.amountMinor === "string" &&
    /^\d+$/.test(input.amountMinor) &&
    input.amountMinor.length <= 12;
  let amount: bigint | null = null;
  if (!validAmount) {
    issues.push({
      path: "amountMinor",
      code: "invalid_money",
      message: "Enter a verified positive campaign budget.",
    });
  } else {
    amount = BigInt(input.amountMinor as string);
    if (amount <= BigInt(0) || amount > BigInt("999999999999")) {
      issues.push({
        path: "amountMinor",
        code: "amount_out_of_range",
        message: "Enter an amount within the supported range.",
      });
      amount = null;
    }
  }
  if (input.budgetMode !== "daily" && input.budgetMode !== "lifetime")
    return issues;
  const minimum =
    input.budgetMode === "daily"
      ? limits.minimumDailyMinor
      : limits.minimumLifetimeMinor;
  const maximum = limits.maximumBudgetMinor;
  if (!minimum || !maximum) {
    issues.push({
      path: "budget",
      code: "limits_unverified",
      message:
        "Meta budget limits have not been verified for this account; launch is blocked.",
    });
    return issues;
  }
  const minimumValue = BigInt(minimum);
  const maximumValue = BigInt(maximum);
  if (minimumValue > maximumValue) {
    issues.push({
      path: "budget",
      code: "limits_unverified",
      message:
        "Meta budget limits are inconsistent for this account; launch is blocked.",
    });
    return issues;
  }
  if (amount !== null && (amount < minimumValue || amount > maximumValue)) {
    issues.push({
      path: "amountMinor",
      code: "provider_budget_limit",
      message: "Budget is outside the verified provider limits.",
    });
  }
  return issues;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export class AdvertisingValidationError extends Error {
  constructor(readonly issues: FieldIssue[]) {
    super("Advertising input is invalid");
    this.name = "AdvertisingValidationError";
  }
}

export class AdvertisingDependencyUnavailableError extends Error {
  constructor(readonly dependency: string) {
    super(`${dependency} is not configured`);
    this.name = "AdvertisingDependencyUnavailableError";
  }
}

export function parseMoneyToMinorUnits(
  value: string,
  exponent: number,
): string {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) {
    throw new AdvertisingValidationError([
      {
        path: "amount",
        code: "currency_unverified",
        message: "The account currency is not verified.",
      },
    ]);
  }
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (!match) {
    throw new AdvertisingValidationError([
      {
        path: "amount",
        code: "invalid_money",
        message: "Enter a positive amount using decimal notation.",
      },
    ]);
  }
  const fraction = match[2] ?? "";
  if (fraction.length > exponent) {
    throw new AdvertisingValidationError([
      {
        path: "amount",
        code: "excess_precision",
        message: `This currency allows at most ${exponent} decimal places.`,
      },
    ]);
  }
  const units = BigInt(match[1]);
  const scale = BigInt(10) ** BigInt(exponent);
  const minor = units * scale + BigInt(fraction.padEnd(exponent, "0") || "0");
  if (minor <= BigInt(0) || minor > BigInt("999999999999")) {
    throw new AdvertisingValidationError([
      {
        path: "amount",
        code: "amount_out_of_range",
        message: "Enter an amount within the supported range.",
      },
    ]);
  }
  return minor.toString();
}

/** Uses ISO 4217 metadata for offline draft precision before an account exists. */
export function currencyMinorUnitExponent(currency: string): number {
  const code = currency.toUpperCase();
  if (
    !/^[A-Z]{3}$/.test(code) ||
    !Intl.supportedValuesOf("currency").includes(code) ||
    ["XXX", "XTS", "ZZZ"].includes(code)
  )
    throw new AdvertisingValidationError([
      {
        path: "currency",
        code: "unknown_currency",
        message: "Use a recognized ISO 4217 currency code.",
      },
    ]);
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency: code,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

export function formatMinorUnits(
  amountMinor: string,
  exponent: number,
): string {
  if (
    !/^\d+$/.test(amountMinor) ||
    !Number.isInteger(exponent) ||
    exponent < 0 ||
    exponent > 4
  ) {
    throw new AdvertisingValidationError([
      {
        path: "amount",
        code: "invalid_money",
        message: "Stored amount or currency precision is invalid.",
      },
    ]);
  }
  const value = BigInt(amountMinor);
  const scale = BigInt(10) ** BigInt(exponent);
  const whole = value / scale;
  if (exponent === 0) return whole.toString();
  return `${whole}.${(value % scale).toString().padStart(exponent, "0")}`;
}

export function validateSchedule(
  input: {
    startsAt: string | null;
    endsAt: string | null;
    timezone: string | null;
  },
  now = new Date(),
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (!input.startsAt)
    issues.push({
      path: "startsAt",
      code: "required",
      message: "Choose a start date and time.",
    });
  if (!input.endsAt)
    issues.push({
      path: "endsAt",
      code: "required",
      message: "Choose an end date and time.",
    });
  if (!input.timezone)
    issues.push({
      path: "timezone",
      code: "required",
      message: "Choose the account timezone.",
    });
  let zoneValid = false;
  if (input.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: input.timezone });
      zoneValid = true;
    } catch {
      issues.push({
        path: "timezone",
        code: "invalid_timezone",
        message: "Choose a valid IANA timezone.",
      });
    }
  }
  if (input.startsAt && input.endsAt) {
    const explicitOffset = (value: string) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      );
    const start = Date.parse(input.startsAt);
    const end = Date.parse(input.endsAt);
    if (!Number.isFinite(start))
      issues.push({
        path: "startsAt",
        code: "invalid_date",
        message: "Enter a valid start date.",
      });
    if (!Number.isFinite(end))
      issues.push({
        path: "endsAt",
        code: "invalid_date",
        message: "Enter a valid end date.",
      });
    if (!explicitOffset(input.startsAt))
      issues.push({
        path: "startsAt",
        code: "timezone_offset_required",
        message: "Enter an ISO timestamp with Z or an explicit UTC offset.",
      });
    if (!explicitOffset(input.endsAt))
      issues.push({
        path: "endsAt",
        code: "timezone_offset_required",
        message: "Enter an ISO timestamp with Z or an explicit UTC offset.",
      });
    if (Number.isFinite(start) && start <= now.getTime())
      issues.push({
        path: "startsAt",
        code: "start_not_future",
        message: "The start must be in the future.",
      });
    if (Number.isFinite(start) && Number.isFinite(end) && end <= start)
      issues.push({
        path: "endsAt",
        code: "end_before_start",
        message: "The end must be after the start.",
      });
    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      end > start &&
      end - start > 366 * 24 * 60 * 60 * 1000
    )
      issues.push({
        path: "endsAt",
        code: "schedule_too_long",
        message: "The schedule cannot exceed 366 days.",
      });
    if (
      zoneValid &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      explicitOffset(input.startsAt) &&
      explicitOffset(input.endsAt)
    ) {
      const startDate = new Date(start);
      const endDate = new Date(end);
      if (
        Number.isNaN(startDate.getTime()) ||
        Number.isNaN(endDate.getTime())
      ) {
        issues.push({
          path: "timezone",
          code: "invalid_instant",
          message: "Dates must be explicit ISO timestamps.",
        });
      }
    }
  }
  return issues;
}

export function validateDestinationUrl(value: string): FieldIssue[] {
  if (value.length > 2048)
    return [
      {
        path: "destinationUrl",
        code: "too_long",
        message: "Destination URL must be 2048 characters or fewer.",
      },
    ];
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("invalid");
    return [];
  } catch {
    return [
      {
        path: "destinationUrl",
        code: "invalid_url",
        message: "Enter an HTTPS URL without embedded credentials.",
      },
    ];
  }
}

export function canonicalSnapshot(snapshot: CampaignSnapshot): string {
  const ordered = {
    schemaVersion: snapshot.schemaVersion,
    campaign: snapshot.campaign,
    account: snapshot.account,
    adSets: [...snapshot.adSets]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((set) => ({
        ...set,
        ads: [...set.ads].sort((a, b) => a.id.localeCompare(b.id)),
      })),
  };
  return stableJson(ordered);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
