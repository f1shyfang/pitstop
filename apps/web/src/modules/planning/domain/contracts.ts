export type PlanningCapability =
  | "planning.read"
  | "planning.edit"
  | "planning.chat"
  | "planning.approve";

export type PlanningScope = {
  actorId: string;
  workspaceId: string;
  role: "owner" | "member";
  timezone: string;
  capabilities: ReadonlySet<PlanningCapability>;
};

/** Supplied by Identity after authenticating the current request. Never construct from browser identity. */
export interface PlanningIdentityPort {
  resolve(
    request: Request,
    required: PlanningCapability,
  ): Promise<PlanningScope>;
}

export type PlanningErrorCode =
  | "FOUNDATION_UNAVAILABLE"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "INVALID_INPUT"
  | "VERSION_CONFLICT"
  | "INVALID_TRANSITION"
  | "IDEMPOTENCY_CONFLICT"
  | "ANGLE_NAME_CONFLICT"
  | "ATTEMPT_LIMIT"
  | "DEPENDENCY_UNAVAILABLE"
  | "OUTCOME_UNKNOWN";

export class PlanningError extends Error {
  constructor(
    readonly code: PlanningErrorCode,
    message: string,
    readonly status: number,
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "PlanningError";
  }
}

export function requireCapability(
  scope: PlanningScope,
  capability: PlanningCapability,
): void {
  if (!scope.capabilities.has(capability)) {
    throw new PlanningError(
      "FORBIDDEN",
      "You cannot do that in this workspace.",
      403,
    );
  }
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function requireUuid(value: unknown, field: string): string {
  if (!isUuid(value)) {
    throw new PlanningError("INVALID_INPUT", `${field} must be a UUID.`, 422, {
      [field]: ["Enter a valid identifier."],
    });
  }
  return value;
}

export function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PlanningError("INVALID_INPUT", "A JSON object is required.", 400);
  }
  return value as Record<string, unknown>;
}

export function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new PlanningError(
      "INVALID_INPUT",
      `Unknown field: ${unknown[0]}.`,
      422,
      {
        [unknown[0]!]: ["This field is not accepted."],
      },
    );
  }
}

export function normalizedText(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("und");
}

export function canonicalJsonBytes(value: unknown): number {
  return new TextEncoder().encode(canonicalJson(value)).byteLength;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

export function validateObjective(value: unknown): string {
  if (typeof value !== "string") {
    throw new PlanningError("INVALID_INPUT", "Goal must be text.", 422, {
      text: ["Enter a goal."],
    });
  }
  const text = value.trim();
  if (!text || [...text].length > 2000) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Goal must be 1–2000 characters.",
      422,
      {
        text: ["Enter between 1 and 2000 characters."],
      },
    );
  }
  return text;
}

export function validateAngleName(value: unknown): {
  name: string;
  normalizedName: string;
} {
  if (typeof value !== "string") {
    throw new PlanningError("INVALID_INPUT", "Angle name is required.", 422, {
      name: ["Enter an angle name."],
    });
  }
  const name = value.trim();
  const normalizedName = normalizedText(name);
  if (!name || [...name].length > 120) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Angle name must be 1–120 characters.",
      422,
      {
        name: ["Enter between 1 and 120 characters."],
      },
    );
  }
  if (!normalizedName || [...normalizedName].length > 120) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Normalized angle name is too long.",
      422,
      {
        name: ["Normalization makes this name longer than 120 characters."],
      },
    );
  }
  return { name, normalizedName };
}

export function validateAngleDescription(
  value: unknown,
  allowEmpty = true,
): string {
  if (
    typeof value !== "string" ||
    [...value].length > 2000 ||
    (!allowEmpty && !value.trim())
  ) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Angle description must be at most 2000 characters.",
      422,
      {
        description: [
          allowEmpty
            ? "Use at most 2000 characters."
            : "Add a description of 1–2000 characters.",
        ],
      },
    );
  }
  return value.trim();
}

export function assertBriefSnapshotSize(snapshot: unknown): string {
  const json = canonicalJson(snapshot);
  if (canonicalJsonBytes(snapshot) > 32_768) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Brief content exceeds 32 KiB.",
      422,
    );
  }
  return json;
}
