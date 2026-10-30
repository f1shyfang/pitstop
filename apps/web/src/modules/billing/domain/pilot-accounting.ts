import {
  isPilotProducer,
  PILOT_POLICY,
  PILOT_PRODUCER_METERS,
  type PilotMeter,
  type PilotMeterKind,
} from "./pilot-policy";

export const MAX_PILOT_UNITS = BigInt("9000000000000000");
export const MAX_CANONICAL_INTENT_BYTES = 32_768;
const MAX_INTENT_DEPTH = 32;
const MAX_INTENT_NODES = 4096;

/**
 * Parses the only wire representation accepted for quota units. This rejects exponent,
 * sign, whitespace, leading zero, fractional, unsafe, negative and oversized values.
 */
export function parsePilotUnits(
  value: unknown,
  options: { allowZero?: boolean; maximum?: bigint } = {},
): bigint {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_PILOT_UNITS.toString(10).length ||
    !/^(0|[1-9][0-9]*)$/.test(value)
  )
    throw new PilotAccountingError("invalid_units");
  const parsed = BigInt(value);
  const minimum = options.allowZero ? BigInt("0") : BigInt("1");
  const maximum = options.maximum ?? MAX_PILOT_UNITS;
  if (parsed < minimum || parsed > maximum)
    throw new PilotAccountingError("units_out_of_range");
  return parsed;
}

export function formatPilotUnits(value: bigint): string {
  if (value < BigInt("0") || value > MAX_PILOT_UNITS)
    throw new PilotAccountingError("units_out_of_range");
  return value.toString(10);
}

/** Pure admission arithmetic; persisted implementations must also lock/reload grant and usage. */
export function admitPilotHold(
  limit: unknown,
  used: unknown,
  held: unknown,
  requested: unknown,
): Readonly<{ held: string; remaining: string }> {
  const cap = parsePilotUnits(limit, { allowZero: true });
  const committed = parsePilotUnits(used, { allowZero: true });
  const reserved = parsePilotUnits(held, { allowZero: true });
  const amount = parsePilotUnits(requested);
  const total = committed + reserved + amount;
  if (total > cap) throw new PilotAccountingError("admission_denied");
  return {
    held: (reserved + amount).toString(10),
    remaining: (cap - total).toString(10),
  };
}

/** Apply verifier-produced cumulative deltas to a locked usage snapshot with checked bounds. */
export function applyPilotUsageDelta(
  usage: Readonly<{ limit: unknown; used: unknown; held: unknown }>,
  delta: Readonly<{ committed: unknown; heldChange: unknown }>,
): Readonly<{ used: string; held: string }> {
  const limit = parsePilotUnits(usage.limit, { allowZero: true });
  const used = parsePilotUnits(usage.used, { allowZero: true });
  const held = parsePilotUnits(usage.held, { allowZero: true });
  const committed = parsePilotUnits(delta.committed, { allowZero: true });
  if (
    typeof delta.heldChange !== "string" ||
    !/^(0|-?[1-9][0-9]*)$/.test(delta.heldChange) ||
    delta.heldChange.length > MAX_PILOT_UNITS.toString(10).length + 1
  )
    throw new PilotAccountingError("invalid_delta");
  const nextUsed = used + committed;
  const nextHeld = held + BigInt(delta.heldChange);
  if (
    nextUsed < BigInt("0") ||
    nextHeld < BigInt("0") ||
    nextUsed > MAX_PILOT_UNITS ||
    nextHeld > MAX_PILOT_UNITS ||
    nextUsed + nextHeld > limit
  )
    throw new PilotAccountingError("usage_delta_out_of_range");
  return { used: nextUsed.toString(10), held: nextHeld.toString(10) };
}

/** Verify the closed meter, producer mapping, and exact positive reservation family. */
export function validatePilotReservationLines(
  producerMeters: readonly PilotMeter[],
  lines: readonly unknown[],
): ReadonlyArray<{ meter: PilotMeter; units: string }> {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 3)
    throw new PilotAccountingError("invalid_lines");
  const owned = new Set(producerMeters);
  const seen = new Set<string>();
  return lines.map((line) => {
    if (!line || typeof line !== "object" || !isExactLineShape(line))
      throw new PilotAccountingError("invalid_lines");
    if (typeof line.meter !== "string" || !owned.has(line.meter as PilotMeter))
      throw new PilotAccountingError("foreign_or_unknown_meter");
    if (seen.has(line.meter)) throw new PilotAccountingError("duplicate_meter");
    seen.add(line.meter);
    const units = parsePilotUnits(line.units);
    const meter = line.meter as PilotMeter;
    const cap = BigInt(PILOT_POLICY.meters[meter].limit);
    if (units > cap)
      throw new PilotAccountingError("request_exceeds_meter_limit");
    return { meter, units: units.toString(10) };
  });
}

/** Resolve producer authority from the fixed registry before validating untrusted payloads. */
export function validatePilotProducerReservationLines(
  producer: unknown,
  lines: unknown,
): ReadonlyArray<{ meter: PilotMeter; units: string }> {
  if (!isPilotProducer(producer))
    throw new PilotAccountingError("unknown_producer");
  return validatePilotReservationLines(
    PILOT_PRODUCER_METERS[producer],
    Array.isArray(lines) ? lines : [],
  );
}

function isExactLineShape(
  value: object,
): value is { meter: unknown; units: unknown } {
  const keys = Object.keys(value);
  return keys.length === 2 && keys.includes("meter") && keys.includes("units");
}

/**
 * Validate strict canonical JSON for a producer intent. The accepted text is UTF-8 bounded,
 * has no duplicate object keys, no fractional/unsafe numbers, no extra whitespace, and uses
 * lexically sorted object keys. Producers must canonicalize before persisting or hashing it.
 */
export function validateCanonicalPilotIntent(text: unknown): string {
  if (
    typeof text !== "string" ||
    new TextEncoder().encode(text).byteLength > MAX_CANONICAL_INTENT_BYTES
  )
    throw new PilotAccountingError("invalid_intent_size");
  const parser = new StrictIntentParser(text);
  const value = parser.parse();
  const canonical = serializeCanonical(value);
  if (canonical !== text) throw new PilotAccountingError("noncanonical_intent");
  return canonical;
}

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

class StrictIntentParser {
  private cursor = 0;
  private nodes = 0;

  constructor(private readonly input: string) {}

  parse(): JsonValue {
    this.skipWhitespace();
    const value = this.value(0);
    this.skipWhitespace();
    if (this.cursor !== this.input.length)
      throw new PilotAccountingError("invalid_intent_json");
    return value;
  }

  private value(depth: number): JsonValue {
    this.skipWhitespace();
    if (depth > MAX_INTENT_DEPTH || ++this.nodes > MAX_INTENT_NODES)
      throw new PilotAccountingError("intent_too_complex");
    const char = this.input[this.cursor];
    if (char === '"') return this.string();
    if (char === "{") return this.object(depth);
    if (char === "[") return this.array(depth);
    if (char === "t" && this.take("true")) return true;
    if (char === "f" && this.take("false")) return false;
    if (char === "n" && this.take("null")) return null;
    return this.number();
  }

  private object(depth: number): { [key: string]: JsonValue } {
    this.cursor++;
    const result = Object.create(null) as { [key: string]: JsonValue };
    const keys = new Set<string>();
    if (this.input[this.cursor] === "}") {
      this.cursor++;
      return result;
    }
    while (true) {
      this.skipWhitespace();
      if (this.input[this.cursor] !== '"')
        throw new PilotAccountingError("invalid_intent_json");
      const key = this.string();
      if (keys.has(key)) throw new PilotAccountingError("duplicate_intent_key");
      keys.add(key);
      this.skipWhitespace();
      if (this.input[this.cursor++] !== ":")
        throw new PilotAccountingError("invalid_intent_json");
      result[key] = this.value(depth + 1);
      this.skipWhitespace();
      const separator = this.input[this.cursor++];
      if (separator === "}") return result;
      if (separator !== ",")
        throw new PilotAccountingError("invalid_intent_json");
    }
  }

  private array(depth: number): JsonValue[] {
    this.cursor++;
    const result: JsonValue[] = [];
    if (this.input[this.cursor] === "]") {
      this.cursor++;
      return result;
    }
    while (true) {
      result.push(this.value(depth + 1));
      this.skipWhitespace();
      const separator = this.input[this.cursor++];
      if (separator === "]") return result;
      if (separator !== ",")
        throw new PilotAccountingError("invalid_intent_json");
    }
  }

  private string(): string {
    const start = this.cursor++;
    while (this.cursor < this.input.length) {
      const char = this.input[this.cursor++];
      if (char === '"') {
        try {
          return JSON.parse(this.input.slice(start, this.cursor)) as string;
        } catch {
          throw new PilotAccountingError("invalid_intent_json");
        }
      }
      if (char === "\\") {
        if (this.cursor >= this.input.length)
          throw new PilotAccountingError("invalid_intent_json");
        this.cursor++;
      } else if (char.charCodeAt(0) < 0x20) {
        throw new PilotAccountingError("invalid_intent_json");
      }
    }
    throw new PilotAccountingError("invalid_intent_json");
  }

  private number(): number {
    const rest = this.input.slice(this.cursor);
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
      rest,
    );
    if (!match) throw new PilotAccountingError("invalid_intent_json");
    const parsed = Number(match[0]);
    if (!Number.isSafeInteger(parsed))
      throw new PilotAccountingError("unsafe_intent_number");
    this.cursor += match[0].length;
    return parsed;
  }

  private take(text: string): boolean {
    if (this.input.slice(this.cursor, this.cursor + text.length) !== text)
      return false;
    this.cursor += text.length;
    return true;
  }

  private skipWhitespace(): void {
    while (
      this.input[this.cursor] === " " ||
      this.input[this.cursor] === "\n" ||
      this.input[this.cursor] === "\r" ||
      this.input[this.cursor] === "\t"
    )
      this.cursor++;
  }
}

function serializeCanonical(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value))
    return `[${value.map(serializeCanonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${serializeCanonical(value[key])}`).join(",")}}`;
}

export type PilotSettlementLine = Readonly<{
  meter: PilotMeter;
  originallyHeld: string;
  approvedGrowth: string;
  committed: string;
  released: string;
  stillHeld: string;
  resourceId: string | null;
  evidenceId: string;
}>;

export type PilotSettlementRevision = Readonly<{
  /** Authoritative producer monotonic fence/version; revision strings are never ordered. */
  producerVersion: number;
  evidenceRevision: string;
  resultHash: string;
  line: PilotSettlementLine;
}>;

export type PilotSettlementApplyResult =
  | Readonly<{ kind: "replay"; revision: PilotSettlementRevision }>
  | Readonly<{
      kind: "advanced";
      revision: PilotSettlementRevision;
      delta: Readonly<{
        committed: string;
        released: string;
        held: string;
        growth: string;
      }>;
    }>;

/**
 * Pure arithmetic for a verifier's already-authoritative cumulative result. This is not an
 * authorization or persistence boundary: callers must lock and reload the real grant, quota,
 * producer evidence and prior revision inside the caller-owned AppTx before applying it.
 * A positive growth delta additionally requires a current active grant and a separately
 * admitted positive-capacity allocation, even though this function validates its arithmetic.
 */
export function applyPilotSettlementRevision(
  previous: PilotSettlementRevision | null,
  next: PilotSettlementRevision,
  meterKind: PilotMeterKind,
): PilotSettlementApplyResult {
  validateRevision(next);
  if (PILOT_POLICY.meters[next.line.meter].kind !== meterKind)
    throw new PilotAccountingError("meter_kind_mismatch");
  if (previous) {
    validateRevision(previous);
    if (previous.line.meter !== next.line.meter)
      throw new PilotAccountingError("meter_changed");
    if (next.producerVersion === previous.producerVersion) {
      if (
        next.evidenceRevision === previous.evidenceRevision &&
        next.resultHash === previous.resultHash &&
        sameSettlementLine(next.line, previous.line)
      )
        return { kind: "replay", revision: previous };
      throw new PilotAccountingError("conflicting_revision");
    }
    if (next.producerVersion < previous.producerVersion)
      throw new PilotAccountingError("stale_revision");
    if (isSettled(previous.line))
      throw new PilotAccountingError("terminal_line_cannot_reopen");
    assertMonotonic(previous.line, next.line);
  }
  const before = previous?.line;
  return {
    kind: "advanced",
    revision: next,
    delta: {
      committed: deltaOf(before?.committed, next.line.committed),
      released: deltaOf(before?.released, next.line.released),
      // A null prior revision means the persisted reservation's original hold is already in
      // global usage. Do not count it as a new hold when applying the first measured result.
      held: signedDelta(
        before?.stillHeld ?? next.line.originallyHeld,
        next.line.stillHeld,
      ),
      growth: deltaOf(before?.approvedGrowth, next.line.approvedGrowth),
    },
  };
}

export type PilotSettlementUsageApplyResult =
  | Readonly<{
      kind: "replay";
      revision: PilotSettlementRevision;
      usage: Readonly<{ used: string; held: string }>;
    }>
  | Readonly<{
      kind: "advanced";
      revision: PilotSettlementRevision;
      delta: Extract<PilotSettlementApplyResult, { kind: "advanced" }>["delta"];
      usage: Readonly<{ used: string; held: string }>;
    }>;

/** Compose a cumulative result with its checked shared-meter delta. */
export function applyPilotSettlementToUsage(
  previous: PilotSettlementRevision | null,
  next: PilotSettlementRevision,
  usage: Readonly<{ limit: unknown; used: unknown; held: unknown }>,
  meterKind: PilotMeterKind,
): PilotSettlementUsageApplyResult {
  const applied = applyPilotSettlementRevision(previous, next, meterKind);
  if (applied.kind === "replay") {
    return {
      kind: "replay",
      revision: applied.revision,
      usage: applyPilotUsageDelta(usage, {
        committed: "0",
        heldChange: "0",
      }),
    };
  }
  return {
    ...applied,
    usage: applyPilotUsageDelta(usage, {
      committed: applied.delta.committed,
      heldChange: applied.delta.held,
    }),
  };
}

function validateRevision(revision: PilotSettlementRevision): void {
  if (
    !revision ||
    typeof revision !== "object" ||
    !hasExactKeys(revision, [
      "producerVersion",
      "evidenceRevision",
      "resultHash",
      "line",
    ]) ||
    !Number.isSafeInteger(revision.producerVersion) ||
    revision.producerVersion < 1 ||
    typeof revision.evidenceRevision !== "string" ||
    !revision.evidenceRevision ||
    revision.evidenceRevision.length > 256 ||
    typeof revision.resultHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(revision.resultHash)
  )
    throw new PilotAccountingError("invalid_revision");
  validateSettlementLine(revision.line);
}

function validateSettlementLine(line: PilotSettlementLine): void {
  if (
    !line ||
    typeof line !== "object" ||
    !hasExactKeys(line, [
      "meter",
      "originallyHeld",
      "approvedGrowth",
      "committed",
      "released",
      "stillHeld",
      "resourceId",
      "evidenceId",
    ]) ||
    !isPilotMeter(line.meter)
  )
    throw new PilotAccountingError("invalid_settlement_line");
  if (
    line.resourceId !== null &&
    (typeof line.resourceId !== "string" ||
      line.resourceId.length < 1 ||
      line.resourceId.length > 256)
  )
    throw new PilotAccountingError("invalid_settlement_line");
  for (const quantity of [
    line.originallyHeld,
    line.approvedGrowth,
    line.committed,
    line.released,
    line.stillHeld,
  ])
    parsePilotUnits(quantity, { allowZero: true });
  if (line.originallyHeld === "0")
    throw new PilotAccountingError("invalid_settlement_line");
  if (
    line.approvedGrowth !== "0" &&
    PILOT_POLICY.meters[line.meter].kind !== "capacity"
  )
    throw new PilotAccountingError("lifetime_growth_forbidden");
  if (
    typeof line.evidenceId !== "string" ||
    !line.evidenceId ||
    line.evidenceId.length > 256
  )
    throw new PilotAccountingError("invalid_settlement_line");
  const original = BigInt(line.originallyHeld);
  const growth = BigInt(line.approvedGrowth);
  const committed = BigInt(line.committed);
  const released = BigInt(line.released);
  const held = BigInt(line.stillHeld);
  const meterLimit = BigInt(PILOT_POLICY.meters[line.meter].limit);
  if (
    original + growth > meterLimit ||
    committed + released + held !== original + growth
  )
    throw new PilotAccountingError("conservation_violation");
}

function sameSettlementLine(
  left: PilotSettlementLine,
  right: PilotSettlementLine,
): boolean {
  return (
    left.meter === right.meter &&
    left.originallyHeld === right.originallyHeld &&
    left.approvedGrowth === right.approvedGrowth &&
    left.committed === right.committed &&
    left.released === right.released &&
    left.stillHeld === right.stillHeld &&
    left.resourceId === right.resourceId &&
    left.evidenceId === right.evidenceId
  );
}

function assertMonotonic(
  previous: PilotSettlementLine,
  next: PilotSettlementLine,
): void {
  if (previous.originallyHeld !== next.originallyHeld)
    throw new PilotAccountingError("original_hold_changed");
  if (
    BigInt(next.approvedGrowth) < BigInt(previous.approvedGrowth) ||
    BigInt(next.committed) < BigInt(previous.committed) ||
    BigInt(next.released) < BigInt(previous.released)
  )
    throw new PilotAccountingError("terminal_quantity_regressed");
  if (
    previous.released !== "0" &&
    BigInt(next.released) < BigInt(previous.released)
  )
    throw new PilotAccountingError("released_hold_resurrected");
}

function isSettled(line: PilotSettlementLine): boolean {
  return line.stillHeld === "0";
}

function deltaOf(previous: string | undefined, next: string): string {
  const delta = BigInt(next) - BigInt(previous ?? "0");
  if (delta < BigInt("0")) throw new PilotAccountingError("negative_delta");
  return delta.toString(10);
}

function signedDelta(previous: string | undefined, next: string): string {
  return (BigInt(next) - BigInt(previous ?? "0")).toString(10);
}

/** Capacity usage can be released only through a separate verified resource lifecycle. */
export function releasePilotCapacityUsage(
  meter: unknown,
  used: unknown,
  release: unknown,
): string {
  if (!isPilotMeter(meter)) throw new PilotAccountingError("unknown_meter");
  if (PILOT_POLICY.meters[meter].kind !== "capacity")
    throw new PilotAccountingError("lifetime_usage_is_immutable");
  const current = parsePilotUnits(used, { allowZero: true });
  const amount = parsePilotUnits(release);
  if (amount > current) throw new PilotAccountingError("capacity_underflow");
  return (current - amount).toString(10);
}

/** Reduce per-line results to a family state without dropping unresolved holds. */
export function derivePilotReservationState(
  lines: readonly PilotSettlementLine[],
): "held" | "partial" | "captured" | "released" {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 3)
    throw new PilotAccountingError("invalid_lines");
  const meters = new Set<PilotMeter>();
  let hasHeld = false;
  let hasProgress = false;
  let hasCommitted = false;
  for (const line of lines) {
    validateSettlementLine(line);
    if (meters.has(line.meter))
      throw new PilotAccountingError("duplicate_meter");
    meters.add(line.meter);
    if (line.stillHeld !== "0") hasHeld = true;
    if (
      line.approvedGrowth !== "0" ||
      line.committed !== "0" ||
      line.released !== "0"
    )
      hasProgress = true;
    if (line.committed !== "0") hasCommitted = true;
  }
  if (hasHeld) return hasProgress ? "partial" : "held";
  return hasCommitted ? "captured" : "released";
}

export type PilotResearchChild = Readonly<{
  childId: string;
  state: "unknown" | "usable" | "empty" | "failed" | "not_submitted";
}>;

export type PilotResearchAggregate = Readonly<{
  state: "held" | "captured" | "released";
  captured: "0" | "1";
  released: "0" | "1";
  unknownChildren: number;
  usableChildren: number;
  final: boolean;
}>;

/** One research unit remains wholly held until every planned provider child is terminal. */
export function aggregatePilotResearchChildren(
  operation:
    | "competitor_ads"
    | "customer_sources"
    | "trend_sources"
    | "customer_analysis"
    | "trends",
  children: readonly PilotResearchChild[],
): PilotResearchAggregate {
  if (
    ![
      "competitor_ads",
      "customer_sources",
      "trend_sources",
      "customer_analysis",
      "trends",
    ].includes(operation)
  )
    throw new PilotAccountingError("unknown_research_operation");
  const maximum =
    operation === "competitor_ads"
      ? PILOT_POLICY.research.maxChildSubmissions.competitorAds
      : PILOT_POLICY.research.maxChildSubmissions.otherOperation;
  if (
    !Array.isArray(children) ||
    children.length < 1 ||
    children.length > maximum
  )
    throw new PilotAccountingError("invalid_research_children");
  const ids = new Set<string>();
  let unknownChildren = 0;
  let usableChildren = 0;
  for (const child of children) {
    if (
      !child ||
      typeof child !== "object" ||
      !hasExactKeys(child, ["childId", "state"]) ||
      typeof child.childId !== "string" ||
      child.childId.length < 1 ||
      child.childId.length > 256 ||
      !["unknown", "usable", "empty", "failed", "not_submitted"].includes(
        child.state,
      )
    )
      throw new PilotAccountingError("invalid_research_child");
    if (ids.has(child.childId))
      throw new PilotAccountingError("duplicate_research_child");
    ids.add(child.childId);
    if (child.state === "unknown") unknownChildren++;
    if (child.state === "usable") usableChildren++;
  }
  if (unknownChildren > 0)
    return {
      state: "held",
      captured: "0",
      released: "0",
      unknownChildren,
      usableChildren,
      final: false,
    };
  if (usableChildren > 0)
    return {
      state: "captured",
      captured: "1",
      released: "0",
      unknownChildren: 0,
      usableChildren,
      final: true,
    };
  return {
    state: "released",
    captured: "0",
    released: "1",
    unknownChildren: 0,
    usableChildren: 0,
    final: true,
  };
}

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    expected.every((key) => keys.includes(key))
  );
}

function isPilotMeter(value: unknown): value is PilotMeter {
  return typeof value === "string" && Object.hasOwn(PILOT_POLICY.meters, value);
}

export class PilotAccountingError extends Error {
  constructor(readonly code: string) {
    super(`Pilot accounting rejected: ${code}`);
    this.name = "PilotAccountingError";
  }
}
