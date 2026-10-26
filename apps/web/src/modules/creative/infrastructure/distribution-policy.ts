export const APPROVED_DISTRIBUTION_POLICY_ENV =
  "CREATIVE_APPROVED_DISTRIBUTION_POLICY_JSON";

const MODES = new Set(["ai:video", "video", "slideshow"]);
const TOP_LEVEL_KEYS = ["version", "approvalReference", "revision", "rules"];
const RULE_KEYS = ["operation", "formatKey", "modeKey", "mandatoryDisclosures"];

export type ApprovedDistributionPolicyRule = Readonly<{
  operation: "video";
  formatKey: string;
  modeKey: "ai:video" | "video" | "slideshow";
  mandatoryDisclosures: readonly string[];
}>;

export type ApprovedDistributionPolicy = Readonly<{
  version: 1;
  approvalReference: string;
  revision: number;
  rules: readonly ApprovedDistributionPolicyRule[];
}>;

export class DistributionPolicyConfigurationError extends Error {
  readonly code = "DISTRIBUTION_POLICY_UNAVAILABLE";

  constructor(message = "The approved Creative distribution policy is not configured.") {
    super(message);
    this.name = "DistributionPolicyConfigurationError";
  }
}

/**
 * Parse an explicitly approved, server-owned policy document. Empty disclosure
 * lists are valid only as an explicit rule in this document; absence is never
 * interpreted as an empty list.
 */
export function parseApprovedDistributionPolicy(
  source: string | undefined,
): ApprovedDistributionPolicy {
  if (!source) throw new DistributionPolicyConfigurationError();
  if (source.length > 64 * 1024) {
    throw new DistributionPolicyConfigurationError(
      "The approved Creative distribution policy exceeds its size limit.",
    );
  }

  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new DistributionPolicyConfigurationError(
      "The approved Creative distribution policy is invalid JSON.",
    );
  }
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, TOP_LEVEL_KEYS) ||
    value.version !== 1
  ) {
    throw new DistributionPolicyConfigurationError(
      "The approved Creative distribution policy version or shape is unsupported.",
    );
  }

  const approvalReference = value.approvalReference;
  const revision = value.revision;
  const rawRules = value.rules;
  if (
    typeof approvalReference !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(approvalReference) ||
    !Number.isSafeInteger(revision) ||
    (revision as number) < 1 ||
    (revision as number) > 2_147_483_647 ||
    !Array.isArray(rawRules) ||
    rawRules.length < 1 ||
    rawRules.length > 128
  ) {
    throw new DistributionPolicyConfigurationError(
      "The approved Creative distribution policy is missing required approval or revision data.",
    );
  }

  const seen = new Set<string>();
  const rules: ApprovedDistributionPolicyRule[] = [];
  for (const rawRule of rawRules) {
    if (!isRecord(rawRule) || !hasOnlyKeys(rawRule, RULE_KEYS)) {
      throw new DistributionPolicyConfigurationError(
        "The approved Creative distribution policy contains an invalid rule.",
      );
    }
    const operation = rawRule.operation;
    const formatKey = rawRule.formatKey;
    const modeKey = rawRule.modeKey;
    const disclosures = rawRule.mandatoryDisclosures;
    if (
      operation !== "video" ||
      typeof formatKey !== "string" ||
      formatKey.length < 1 ||
      formatKey.length > 120 ||
      typeof modeKey !== "string" ||
      !MODES.has(modeKey) ||
      !Array.isArray(disclosures) ||
      disclosures.length > 64 ||
      !disclosures.every(
        (item) =>
          typeof item === "string" &&
          item.trim().length > 0 &&
          item.length <= 500,
      )
    ) {
      throw new DistributionPolicyConfigurationError(
        "The approved Creative distribution policy contains an invalid rule.",
      );
    }
    const key = [operation, formatKey, modeKey].join("\u0000");
    if (seen.has(key)) {
      throw new DistributionPolicyConfigurationError(
        "The approved Creative distribution policy has duplicate rules.",
      );
    }
    seen.add(key);
    rules.push({
      operation,
      formatKey,
      modeKey: modeKey as ApprovedDistributionPolicyRule["modeKey"],
      mandatoryDisclosures: [...disclosures] as string[],
    });
  }

  return {
    version: 1,
    approvalReference,
    revision: revision as number,
    rules,
  };
}

export function findApprovedDistributionRule(
  policy: ApprovedDistributionPolicy,
  input: { operation: unknown; formatKey: unknown; modeKey: unknown },
): ApprovedDistributionPolicyRule | null {
  if (
    input.operation !== "video" ||
    typeof input.formatKey !== "string" ||
    typeof input.modeKey !== "string"
  ) {
    return null;
  }
  return (
    policy.rules.find(
      (rule) =>
        rule.operation === input.operation &&
        rule.formatKey === input.formatKey &&
        rule.modeKey === input.modeKey,
    ) ?? null
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
