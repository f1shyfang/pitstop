import "server-only";
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { conflict, IdentityError } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import { identityOperations } from "@/modules/identity/infrastructure/schema";
import {
  assertPilotEnrollmentLock,
  type PilotEnrollmentLock,
} from "../application/pilot-enrollment-lock";
import type {
  PilotCapacityMeter,
  PilotDecision,
  PilotGrantState,
  PilotOpeningCollector,
  PilotOpeningCollectorRegistry,
  PilotOpeningCursor,
  PilotOpeningCursorState,
  PilotOpeningEntry,
  PilotOpeningMeterResult,
  PilotOpeningReason,
  PilotOpeningScanPermit,
  PilotOwnerCapacityRegistry,
  PilotProducerEvidenceCommand,
  PilotProducerEvidenceRegistry,
  PilotReadSummary,
  PilotReservationCommand,
  PilotReservationReceipt,
  PilotSettlementReceipt,
  PilotVerifiedSettlementLine,
  PilotWorkspaceGrantSource,
} from "../application/pilot-ports";
import {
  admitPilotHold,
  applyPilotSettlementToUsage,
  derivePilotReservationState,
  PilotAccountingError,
  type PilotSettlementRevision,
  type PilotSettlementUsageApplyResult,
  parsePilotUnits,
  validateCanonicalPilotIntent,
  validatePilotProducerReservationLines,
} from "../domain/pilot-accounting";
import {
  canonicalJson,
  isPilotProducer,
  PILOT_METERS,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
  type PilotMeter,
  type PilotProducer,
} from "../domain/pilot-policy";
import {
  billingPilotActorSlots,
  billingPilotAllocationGenerations,
  billingPilotGrants,
  billingPilotOpeningEntries,
  billingPilotOpeningHeaders,
  billingPilotOpeningMeterSnapshots,
  billingPilotPolicies,
  billingPilotReservationLines,
  billingPilotReservations,
  billingPilotResourceAllocations,
  billingPilotSettlementEvidence,
  billingPilotUsage,
} from "./pilot-schema";

registerAuditActions("billing", {
  "pilot.granted": {
    targetType: "pilot_grant",
    metadata: {
      source: {
        kind: "enum",
        values: ["workspace_create", "owner_enrollment"],
      },
    },
  },
  "pilot.reservation_held": {
    targetType: "pilot_reservation",
    metadata: {
      producer: {
        kind: "enum",
        values: [
          "creative",
          "intelligence",
          "planning",
          "publishing",
          "advertising",
        ],
      },
      lines: { kind: "integer", min: 1, max: 3 },
    },
  },
  "pilot.settled": {
    targetType: "pilot_reservation",
    metadata: {
      producer: {
        kind: "enum",
        values: [
          "creative",
          "intelligence",
          "planning",
          "publishing",
          "advertising",
        ],
      },
      lines: { kind: "integer", min: 1, max: 3 },
    },
  },
  "pilot.opening_recorded": {
    targetType: "pilot_grant",
    metadata: {
      sequence: { kind: "integer", min: 1, max: Number.MAX_SAFE_INTEGER },
      opening_id: { kind: "uuid" },
    },
  },
  "pilot.request_blocked": {
    targetType: "pilot_request",
    metadata: {
      reason: {
        kind: "enum",
        values: ["scrubbed", "reconciliation_required"],
      },
    },
  },
  "pilot.request_scrubbed": {
    targetType: "pilot_request",
    metadata: {
      reason: {
        kind: "enum",
        values: ["domain_receipt_scrubbed"],
      },
    },
  },
});

const provisioning = Object.freeze({
  supplierPurchase: Object.freeze({
    state: "deferred",
    reason: "supplier_purchasing_deferred",
  }),
  existingAccountSetupMeter: "publishing.connections",
}) as const;

export class PilotPersistenceError extends Error {
  constructor(
    readonly code:
      | "PILOT_UNCONFIGURED"
      | "PILOT_POLICY_MISMATCH"
      | "PILOT_VERIFIER_UNBOUND"
      | "PILOT_BASELINE_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "PilotPersistenceError";
  }
}

export class PilotOpeningScanError extends Error {
  constructor(readonly reason: PilotOpeningReason) {
    super(`Pilot opening inventory unavailable: ${reason}`);
    this.name = "PilotOpeningScanError";
  }
}

type OpeningPermitBinding = {
  tx: AppTx;
  secret: string;
  active: boolean;
  permit: PilotOpeningScanPermit;
};
const openingPermitBindings = new WeakMap<object, OpeningPermitBinding>();
const collectorForMeter: Readonly<Record<PilotCapacityMeter, string>> = {
  "intelligence.competitors": "intelligence.competitors.v1",
  "planning.campaigns": "planning.campaigns.v1",
  "advertising.campaigns": "advertising.campaigns.v1",
  "publishing.connections": "publishing.connections.v1",
  "storage.bytes": "creative.storage.v1",
};
const collectorStages: Readonly<Record<string, readonly string[]>> = {
  "intelligence.competitors.v1": ["intelligence_competitor"],
  "planning.campaigns.v1": ["planning_campaign"],
  "advertising.campaigns.v1": ["advertising_campaign"],
  "publishing.connections.v1": ["publishing_account", "publishing_oauth_flow"],
  "creative.storage.v1": [
    "creative_media",
    "creative_media_effect",
    "creative_job",
  ],
};

/** Require this exact live permit, transaction, collector, meter and raw-source pin. */
export function assertPilotOpeningScanPermit(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  expected: Readonly<{
    collectorId: PilotOpeningScanPermit["collectorId"];
    meter: PilotCapacityMeter;
    collectorSourceHash: string;
  }>,
): void {
  const binding =
    permit && typeof permit === "object"
      ? openingPermitBindings.get(permit)
      : undefined;
  if (
    !binding?.active ||
    binding.tx !== tx ||
    binding.permit !== permit ||
    permit.protocol !== "mvp-opening-v1" ||
    permit.collectorId !== expected.collectorId ||
    permit.meter !== expected.meter ||
    permit.collectorSourceHash !== expected.collectorSourceHash ||
    !isSha256(permit.collectorSourceHash)
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening scan permit is not bound to this transaction and collector.",
    );
}

/** Decode only a cursor sealed for this exact active transaction-bound scan. */
export function readPilotOpeningCursor(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  cursor: PilotOpeningCursor | null,
): PilotOpeningCursorState | null {
  const binding =
    permit && typeof permit === "object"
      ? openingPermitBindings.get(permit)
      : undefined;
  if (!binding?.active || binding.tx !== tx || binding.permit !== permit)
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening scan permit is not active in this transaction.",
    );
  if (cursor === null) return null;
  if (typeof cursor !== "string" || cursor.length > 4096)
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening cursor is invalid.",
    );
  const [payload, signature, extra] = cursor.split(".");
  if (
    !payload ||
    !signature ||
    extra !== undefined ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening cursor is malformed.",
    );
  const expected = createHmac("sha256", binding.secret)
    .update(payload, "utf8")
    .digest("hex");
  if (
    !timingSafeEqual(
      Buffer.from(signature, "hex"),
      Buffer.from(expected, "hex"),
    )
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening cursor seal is invalid.",
    );
  try {
    const json = Buffer.from(payload, "base64url").toString("utf8");
    if (Buffer.from(json, "utf8").toString("base64url") !== payload)
      throw new Error("noncanonical cursor encoding");
    const state = JSON.parse(json) as unknown;
    validateOpeningCursorState(state, permit);
    return state;
  } catch {
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening cursor state is invalid.",
    );
  }
}

/** Create a cursor that cannot escape or be reused outside its permit and AppTx. */
export function createPilotOpeningCursor(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  state: PilotOpeningCursorState,
): PilotOpeningCursor {
  const binding =
    permit && typeof permit === "object"
      ? openingPermitBindings.get(permit)
      : undefined;
  if (!binding?.active || binding.tx !== tx || binding.permit !== permit)
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Pilot opening scan permit is not active in this transaction.",
    );
  validateOpeningCursorState(state, permit);
  const payload = Buffer.from(canonicalJson(state), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", binding.secret)
    .update(payload, "utf8")
    .digest("hex");
  return `${payload}.${signature}` as PilotOpeningCursor;
}

function validateOpeningCursorState(
  value: unknown,
  permit: PilotOpeningScanPermit,
): asserts value is PilotOpeningCursorState {
  const keys = [
    "protocol",
    "scanRunId",
    "workspaceId",
    "grantId",
    "headerId",
    "meter",
    "collectorId",
    "collectorSourceHash",
    "sourceStage",
    "lastSourceId",
    "emitted",
  ];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !sameStringSet(Object.keys(value), keys)
  )
    throw new TypeError("invalid cursor shape");
  const state = value as PilotOpeningCursorState;
  const stages = collectorStages[permit.collectorId] ?? [];
  if (
    state.protocol !== "mvp-opening-cursor-v1" ||
    state.scanRunId !== permit.scanRunId ||
    state.workspaceId !== permit.workspaceId ||
    state.grantId !== permit.grantId ||
    state.headerId !== permit.headerId ||
    state.meter !== permit.meter ||
    state.collectorId !== permit.collectorId ||
    state.collectorSourceHash !== permit.collectorSourceHash ||
    !stages.includes(state.sourceStage) ||
    !isUuid(state.lastSourceId) ||
    !Number.isSafeInteger(state.emitted) ||
    state.emitted < 1 ||
    state.emitted > permit.maximumEntries
  )
    throw new TypeError("cursor escaped its permit scope");
}

function sameStringSet(actual: string[], expected: string[]): boolean {
  return (
    actual.length === expected.length &&
    expected.every((key) => actual.includes(key))
  );
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function issueOpeningScanPermit(input: {
  tx: AppTx;
  workspaceId: string;
  grantId: string;
  headerId: string;
  cutoverAt: Date;
  collector: PilotOpeningCollector;
}): PilotOpeningScanPermit {
  if (!isSha256(input.collector.sourceHash))
    throw new PilotOpeningScanError("missing_source_binding");
  const permit = Object.freeze({
    protocol: "mvp-opening-v1" as const,
    scanRunId: randomUUID(),
    workspaceId: input.workspaceId,
    grantId: input.grantId,
    headerId: input.headerId,
    headerSequence: "1",
    cutoverAt: input.cutoverAt.toISOString(),
    policyHash: PILOT_POLICY_HASH,
    collectorId: input.collector.id,
    collectorSourceHash: input.collector.sourceHash,
    meter: input.collector.meter,
    pageSize: 200 as const,
    maximumEntries: 10_000 as const,
  }) as PilotOpeningScanPermit;
  openingPermitBindings.set(permit, {
    tx: input.tx,
    secret: randomBytes(32).toString("hex"),
    active: true,
    permit,
  });
  return permit;
}

async function collectOpeningMeter(
  tx: AppTx,
  input: {
    workspaceId: string;
    grantId: string;
    headerId: string;
    cutoverAt: Date;
    meter: PilotCapacityMeter;
    collector: PilotOpeningCollector;
  },
): Promise<PilotOpeningMeterResult> {
  const expectedId = collectorForMeter[input.meter];
  if (
    input.collector.id !== expectedId ||
    input.collector.meter !== input.meter ||
    !isSha256(input.collector.sourceHash)
  )
    throw new PilotOpeningScanError("missing_source_binding");
  const permit = issueOpeningScanPermit({ tx, ...input });
  const binding = openingPermitBindings.get(permit);
  try {
    assertPilotOpeningScanPermit(tx, permit, {
      collectorId: expectedId as PilotOpeningScanPermit["collectorId"],
      meter: input.meter,
      collectorSourceHash: input.collector.sourceHash,
    });
    const result = await input.collector.collectInTransaction(tx, permit);
    validateOpeningMeterResult(result, permit);
    return freezeDeep(structuredClone(result));
  } finally {
    if (binding) binding.active = false;
    openingPermitBindings.delete(permit);
  }
}

function validateOpeningMeterResult(
  value: PilotOpeningMeterResult,
  permit: PilotOpeningScanPermit,
): void {
  if (
    value?.protocol !== "mvp-opening-v1" ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !sameStringSet(Object.keys(value), [
      "protocol",
      "inventoryOnly",
      "scanRunId",
      "headerId",
      "workspaceId",
      "grantId",
      "meter",
      "collectorId",
      "collectorSourceHash",
      "cutoverAt",
      "totals",
      "entries",
      "entryCount",
      "entryHash",
      "sourceSummaryHash",
    ]) ||
    value.inventoryOnly !== true ||
    value.scanRunId !== permit.scanRunId ||
    value.headerId !== permit.headerId ||
    value.workspaceId !== permit.workspaceId ||
    value.grantId !== permit.grantId ||
    value.meter !== permit.meter ||
    value.collectorId !== permit.collectorId ||
    value.collectorSourceHash !== permit.collectorSourceHash ||
    value.cutoverAt !== permit.cutoverAt ||
    !value.totals ||
    typeof value.totals !== "object" ||
    Array.isArray(value.totals) ||
    Object.getPrototypeOf(value.totals) !== Object.prototype ||
    !Array.isArray(value.entries) ||
    value.entryCount !== value.entries.length ||
    value.entryCount > permit.maximumEntries ||
    !isSha256(value.entryHash) ||
    !isSha256(value.sourceSummaryHash)
  )
    throw new PilotOpeningScanError("missing_measurement");

  let used = 0n;
  let held = 0n;
  let known = 0n;
  const sources = new Set<string>();
  const allowedStages = collectorStages[permit.collectorId] ?? [];
  let previousSource: { stage: number; id: string } | null = null;
  for (const [index, entry] of value.entries.entries()) {
    const entryKeys = [
      "ordinal",
      "sourceKind",
      "sourceId",
      "sourceFingerprint",
      "sourceVersion",
      "backingHash",
      "classification",
      "resource",
      "quantity",
      "knownLowerBound",
    ];
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.getPrototypeOf(entry) !== Object.prototype ||
      !sameStringSet(Object.keys(entry), entryKeys) ||
      entry.ordinal !== index ||
      !allowedStages.includes(entry.sourceKind) ||
      !isUuid(entry.sourceId) ||
      !isSha256(entry.sourceFingerprint) ||
      !isSha256(entry.backingHash) ||
      typeof entry.sourceVersion !== "string" ||
      Buffer.byteLength(entry.sourceVersion, "utf8") < 1 ||
      Buffer.byteLength(entry.sourceVersion, "utf8") > 128
    )
      throw new PilotOpeningScanError("missing_measurement");
    const sourceKey = `${entry.sourceKind}:${entry.sourceId}`;
    const source = {
      stage: allowedStages.indexOf(entry.sourceKind),
      id: entry.sourceId,
    };
    if (
      previousSource &&
      (source.stage < previousSource.stage ||
        (source.stage === previousSource.stage &&
          source.id <= previousSource.id))
    )
      throw new PilotOpeningScanError("ambiguous_backing");
    previousSource = source;
    if (sources.has(sourceKey))
      throw new PilotOpeningScanError("ambiguous_backing");
    sources.add(sourceKey);
    const lowerBound = parsePilotUnits(entry.knownLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    });
    if (entry.classification === "used" || entry.classification === "held") {
      const quantity = parsePilotUnits(entry.quantity, {
        maximum: BigInt("9000000000000000"),
      });
      if (
        !isOpeningResource(entry.resource, permit.meter) ||
        quantity !== lowerBound
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      if (entry.classification === "used") used += quantity;
      else held += quantity;
      known += lowerBound;
    } else if (entry.classification === "released") {
      if (
        !isOpeningResource(entry.resource, permit.meter) ||
        parsePilotUnits(entry.quantity, {
          maximum: BigInt("9000000000000000"),
        }) === 0n ||
        lowerBound !== 0n
      )
        throw new PilotOpeningScanError("ambiguous_backing");
    } else {
      if (
        entry.quantity !== null ||
        (entry.resource !== null &&
          !isOpeningResource(entry.resource, permit.meter))
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      known += lowerBound;
    }
  }
  if (
    openingEntryHash(value.entries) !== value.entryHash ||
    openingSourceSummaryHash(value.entries) !== value.sourceSummaryHash
  )
    throw new PilotOpeningScanError("missing_measurement");

  const totalUnits = used + held;
  if (
    totalUnits > BigInt("9000000000000000") ||
    known > BigInt("9000000000000000")
  )
    throw new PilotOpeningScanError("inventory_limit_exceeded");

  if (value.totals.state === "verified") {
    if (
      Object.getPrototypeOf(value.totals) !== Object.prototype ||
      !sameStringSet(Object.keys(value.totals), [
        "state",
        "used",
        "held",
        "knownUsedLowerBound",
        "knownHeldLowerBound",
      ]) ||
      value.entries.some((entry) => entry.classification === "unresolved") ||
      parsePilotUnits(value.totals.used, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !== used ||
      parsePilotUnits(value.totals.held, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !== held ||
      parsePilotUnits(value.totals.knownUsedLowerBound, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !== used ||
      parsePilotUnits(value.totals.knownHeldLowerBound, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !== held
    )
      throw new PilotOpeningScanError("ambiguous_backing");
  } else if (
    Object.getPrototypeOf(value.totals) !== Object.prototype ||
    !sameStringSet(Object.keys(value.totals), [
      "state",
      "used",
      "held",
      "knownUsedLowerBound",
      "knownHeldLowerBound",
      "reason",
    ]) ||
    value.totals.state !== "unavailable" ||
    value.totals.used !== null ||
    value.totals.held !== null ||
    value.totals.knownUsedLowerBound === undefined ||
    value.totals.knownHeldLowerBound === undefined ||
    !openingReasons.has(value.totals.reason) ||
    parsePilotUnits(value.totals.knownUsedLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    }) +
      parsePilotUnits(value.totals.knownHeldLowerBound, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) >
      known
  )
    throw new PilotOpeningScanError("missing_measurement");
}

function openingEntryHash(entries: readonly PilotOpeningEntry[]): string {
  return createHash("sha256")
    .update(
      entries
        .map((entry) => `${entry.ordinal}:${entry.backingHash}`)
        .join("\n"),
      "utf8",
    )
    .digest("hex");
}

function openingSourceSummaryHash(
  entries: readonly PilotOpeningEntry[],
): string {
  const rows = entries.map((entry) =>
    [
      entry.sourceKind,
      entry.sourceId,
      entry.sourceFingerprint,
      entry.sourceVersion,
    ]
      .map((value) => `${Buffer.byteLength(value, "utf8")}:${value}`)
      .join(""),
  );
  return createHash("sha256").update(rows.join("\n"), "utf8").digest("hex");
}

function isOpeningResource(
  value: unknown,
  meter: PilotCapacityMeter,
): value is NonNullable<PilotOpeningEntry["resource"]> {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype &&
      sameStringSet(Object.keys(value), ["kind", "id"]) &&
      (value as { kind?: unknown }).kind === resourceKindForMeter[meter] &&
      isUuid((value as { id?: string }).id ?? ""),
  );
}

const resourceKindForMeter: Readonly<Record<PilotCapacityMeter, string>> = {
  "intelligence.competitors": "competitor",
  "planning.campaigns": "planning_campaign",
  "advertising.campaigns": "advertising_campaign",
  "publishing.connections": "publishing_connection",
  "storage.bytes": "creative_media",
};
const producerForResourceKind: Readonly<Record<string, PilotProducer>> = {
  competitor: "intelligence",
  planning_campaign: "planning",
  advertising_campaign: "advertising",
  publishing_connection: "publishing",
  creative_media: "creative",
};
const producerForOwnerMeter: Readonly<Partial<Record<PilotMeter, string>>> = {
  "intelligence.competitors": "intelligence",
  "planning.campaigns": "planning",
  "advertising.campaigns": "advertising",
};
const openingReasons = new Set<PilotOpeningReason>([
  "missing_source_binding",
  "ambiguous_backing",
  "missing_measurement",
  "unconfirmed_deletion",
  "legacy_quota_mismatch",
  "inventory_limit_exceeded",
  "reconciliation_required",
  "missing_baseline",
]);

/** Explicit, caller-owned installation. No read or grant path creates the policy row. */
export async function installPilotPolicyInTransaction(
  tx: AppTx,
): Promise<void> {
  await tx
    .insert(billingPilotPolicies)
    .values({
      policyVersion: PILOT_POLICY_VERSION,
      policyHash: PILOT_POLICY_HASH,
      policyDocument: PILOT_POLICY,
    })
    .onConflictDoNothing({ target: billingPilotPolicies.policyVersion });
  await assertInstalledPolicy(tx, true);
}

export async function readPilotDecisionInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotDecision> {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  if (current.role !== context.role)
    throw conflict("Workspace membership changed.");
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, current.workspaceId);
  if (!grant)
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "Pilot access is not configured for this workspace.",
    );
  return readDecisionForGrant(tx, grant, ownerCapacity);
}

export async function readPilotSummaryInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotReadSummary> {
  return readPilotDecisionInTransaction(tx, context, ownerCapacity);
}

export async function findPilotSummaryGrantInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotDecision | null> {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  if (current.role !== context.role)
    throw conflict("Workspace membership changed.");
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, current.workspaceId);
  return grant ? readDecisionForGrant(tx, grant, ownerCapacity) : null;
}

export async function grantPilotWorkspaceInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  source: PilotWorkspaceGrantSource,
  enrollmentLock: PilotEnrollmentLock,
  collectors: Partial<PilotOpeningCollectorRegistry> = {},
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotDecision> {
  assertPilotEnrollmentLock(enrollmentLock, tx, owner.actor);
  if (owner.role !== "owner")
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  const current = await requireWorkspaceInTransaction(
    tx,
    owner.actor,
    owner.workspaceId,
    "owner",
  );
  if (current.actor.userId !== owner.actor.userId || current.role !== "owner")
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  await tx.execute(sql`
    SELECT id FROM identity_workspaces
    WHERE id = ${current.workspaceId}
    FOR UPDATE
  `);
  if (!isUuid(source.operationId))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Pilot grant operation id is invalid.",
    );
  const [sourceOperation] = await tx
    .select({ resultWorkspaceId: identityOperations.resultWorkspaceId })
    .from(identityOperations)
    .where(
      and(
        eq(identityOperations.actorUserId, owner.actor.userId),
        eq(identityOperations.operationId, source.operationId),
      ),
    )
    .limit(1);
  if (sourceOperation?.resultWorkspaceId !== current.workspaceId)
    throw conflict(
      "Pilot grant source operation does not identify this workspace.",
    );
  await assertInstalledPolicy(tx, false);

  const existing = await findGrant(tx, current.workspaceId, true);
  if (existing) {
    if (
      existing.source_operation_id === source.operationId &&
      existing.source === source.source &&
      existing.issued_by === owner.actor.userId &&
      existing.policy_hash === PILOT_POLICY_HASH
    )
      return readDecisionForGrant(tx, existing, ownerCapacity);
    throw conflict("A pilot grant already exists for this workspace.");
  }

  const slots = await tx
    .select({ ordinal: billingPilotActorSlots.slotOrdinal })
    .from(billingPilotActorSlots)
    .where(
      and(
        eq(billingPilotActorSlots.actorId, owner.actor.userId),
        eq(billingPilotActorSlots.policyVersion, PILOT_POLICY_VERSION),
      ),
    )
    .orderBy(billingPilotActorSlots.slotOrdinal)
    .for("update");
  const occupied = new Set(slots.map((row) => Number(row.ordinal)));
  const ordinal = ([1, 2] as const).find((slot) => !occupied.has(slot));
  if (!ordinal)
    throw conflict("This actor has used both free pilot workspace slots.");

  const cutoverAt = new Date();
  const [created] = await tx
    .insert(billingPilotGrants)
    .values({
      workspaceId: current.workspaceId,
      policyVersion: PILOT_POLICY_VERSION,
      policyHash: PILOT_POLICY_HASH,
      source: source.source,
      sourceOperationId: source.operationId,
      issuedBy: owner.actor.userId,
      state: "active",
      createdAt: cutoverAt,
    })
    .returning({
      id: billingPilotGrants.id,
      workspaceId: billingPilotGrants.workspaceId,
    });
  if (!created) throw new Error("Pilot grant insert returned no row");
  await findGrant(tx, current.workspaceId, true);

  await tx.insert(billingPilotActorSlots).values({
    actorId: owner.actor.userId,
    policyVersion: PILOT_POLICY_VERSION,
    slotOrdinal: ordinal,
    workspaceId: current.workspaceId,
    grantId: created.id,
    sourceOperationId: source.operationId,
  });
  const openingHeaderId = randomUUID();
  const openingSequence = BigInt(1);
  const openingMeters = [...PILOT_CAPACITY_METERS].sort();
  const emptyHash = createHash("sha256").update("", "utf8").digest("hex");
  await tx.insert(billingPilotUsage).values(
    PILOT_METERS.map((meter) => {
      const isCapacity = PILOT_POLICY.meters[meter].kind === "capacity";
      return {
        grantId: created.id,
        workspaceId: current.workspaceId,
        meter,
        meterKind: PILOT_POLICY.meters[meter].kind,
        meterLimit: BigInt(PILOT_POLICY.meters[meter].limit),
        used: isCapacity ? null : BigInt(0),
        held: isCapacity ? null : BigInt(0),
        totalsState: isCapacity ? "unavailable" : "verified",
        knownUsedLowerBound: BigInt(0),
        knownHeldLowerBound: BigInt(0),
        unavailableReason: isCapacity ? "missing_source_binding" : null,
        openingHeaderId: isCapacity ? openingHeaderId : null,
        openingMeterSequence: isCapacity ? openingSequence : null,
      };
    }),
  );
  const lockedCapacityRows = await tx
    .select({ meter: billingPilotUsage.meter })
    .from(billingPilotUsage)
    .where(eq(billingPilotUsage.grantId, created.id))
    .orderBy(billingPilotUsage.meter)
    .for("update");
  if (lockedCapacityRows.length !== PILOT_METERS.length)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot usage rows could not be locked for opening inventory.",
    );

  const openingResults = new Map<PilotCapacityMeter, PilotOpeningMeterResult>();
  const unboundCollectors = [] as Array<{
    meter: PilotCapacityMeter;
    id: string;
    sourceHash: string | null;
    state: "bound" | "unbound";
  }>;
  for (const meter of openingMeters) {
    const collector = collectors[meter];
    if (!collector) {
      unboundCollectors.push({
        meter,
        id: collectorForMeter[meter],
        sourceHash: null,
        state: "unbound",
      });
      continue;
    }
    const validBinding =
      collector.id === collectorForMeter[meter] &&
      collector.meter === meter &&
      isSha256(collector.sourceHash);
    const sourceHash = validBinding ? collector.sourceHash : null;
    unboundCollectors.push({
      meter,
      id: collectorForMeter[meter],
      sourceHash,
      state: validBinding ? "bound" : "unbound",
    });
    try {
      openingResults.set(
        meter,
        await collectOpeningMeter(tx, {
          workspaceId: current.workspaceId,
          grantId: created.id,
          headerId: openingHeaderId,
          cutoverAt,
          meter,
          collector,
        }),
      );
    } catch (error) {
      if (!(error instanceof PilotOpeningScanError)) throw error;
    }
  }
  const collectorSourceHash = createHash("sha256")
    .update(
      canonicalJson({
        protocol: "mvp-opening-v1",
        writer: "unbound-opening-v1",
        collectors: unboundCollectors,
      }),
      "utf8",
    )
    .digest("hex");
  const snapshotRows = openingMeters.map((meter) => {
    const result = openingResults.get(meter);
    const collectorDescriptor = unboundCollectors.find(
      (item) => item.meter === meter,
    );
    const absentReason =
      collectorDescriptor?.state === "bound"
        ? "missing_measurement"
        : "missing_source_binding";
    return {
      headerId: openingHeaderId,
      workspaceId: current.workspaceId,
      grantId: created.id,
      headerSequence: openingSequence,
      meter,
      totalsState: result?.totals.state ?? "unavailable",
      used:
        result?.totals.state === "verified" ? BigInt(result.totals.used) : null,
      held:
        result?.totals.state === "verified" ? BigInt(result.totals.held) : null,
      knownUsedLowerBound:
        result?.totals.state === "verified"
          ? BigInt(result.totals.knownUsedLowerBound)
          : BigInt(result?.totals.knownUsedLowerBound ?? "0"),
      knownHeldLowerBound:
        result?.totals.state === "verified"
          ? BigInt(result.totals.knownHeldLowerBound)
          : BigInt(result?.totals.knownHeldLowerBound ?? "0"),
      reason:
        result?.totals.state === "unavailable"
          ? result.totals.reason
          : result
            ? null
            : absentReason,
      entryCount: result?.entryCount ?? 0,
      entryHash: result?.entryHash ?? emptyHash,
      collectorVersion:
        result?.collectorId ??
        (collectorDescriptor?.state === "bound"
          ? collectorDescriptor.id
          : "unbound"),
      sourceSummaryHash: result?.sourceSummaryHash ?? emptyHash,
    };
  });
  const inventoryHash = createHash("sha256")
    .update(
      snapshotRows
        .map((row) =>
          [
            row.meter,
            row.totalsState,
            row.used?.toString() ?? "~",
            row.held?.toString() ?? "~",
            row.knownUsedLowerBound.toString(),
            row.knownHeldLowerBound.toString(),
            row.reason ?? "~",
            row.entryCount.toString(),
            row.entryHash,
            row.sourceSummaryHash,
          ].join(":"),
        )
        .join("\n"),
      "utf8",
    )
    .digest("hex");
  const openingAuditId = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: owner.actor.userId,
    actorKind: "user",
    action: "billing.pilot.opening_recorded",
    targetType: "pilot_grant",
    targetId: created.id,
    metadata: { sequence: 1, opening_id: openingHeaderId },
  });
  await tx.insert(billingPilotOpeningHeaders).values({
    id: openingHeaderId,
    grantId: created.id,
    workspaceId: current.workspaceId,
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: PILOT_POLICY_HASH,
    sequence: openingSequence,
    predecessorId: null,
    cutoverAt,
    capturedAt: cutoverAt,
    issuerActorId: owner.actor.userId,
    sourceKind: "initial_enrollment",
    collectorVersion: "mvp-opening-v1",
    collectorSourceHash,
    inventoryHash,
    provenance: {
      protocol: "mvp-opening-v1",
      collectors: unboundCollectors,
    },
    auditId: openingAuditId,
  });
  await tx.insert(billingPilotOpeningMeterSnapshots).values(snapshotRows);
  for (const meter of openingMeters) {
    const result = openingResults.get(meter);
    if (result?.entries.length)
      await tx.insert(billingPilotOpeningEntries).values(
        result.entries.map((entry) => ({
          headerId: openingHeaderId,
          workspaceId: current.workspaceId,
          grantId: created.id,
          meter,
          entryOrdinal: entry.ordinal,
          sourceKind: entry.sourceKind,
          sourceId: entry.sourceId,
          sourceFingerprint: entry.sourceFingerprint,
          resourceKind: entry.resource?.kind ?? null,
          resourceId: entry.resource?.id ?? null,
          classification: entry.classification,
          quantity: entry.quantity === null ? null : BigInt(entry.quantity),
          knownLowerBound: BigInt(entry.knownLowerBound),
          sourceVersion: entry.sourceVersion,
          backingHash: entry.backingHash,
        })),
      );
    for (const entry of result?.entries ?? []) {
      if (!entry.resource || entry.classification === "unresolved") continue;
      const producer = producerForResourceKind[entry.resource.kind];
      const allocationId = randomUUID();
      await tx.insert(billingPilotResourceAllocations).values({
        id: allocationId,
        workspaceId: current.workspaceId,
        grantId: created.id,
        meter,
        producer,
        resourceKind: entry.resource.kind,
        resourceId: entry.resource.id,
        currentGeneration: BigInt(1),
        rowVersion: BigInt(1),
      });
      await tx.insert(billingPilotAllocationGenerations).values({
        allocationId,
        generation: BigInt(1),
        workspaceId: current.workspaceId,
        grantId: created.id,
        meter,
        backing: "opening_capacity",
        openingHeaderId,
        openingEntryOrdinal: entry.ordinal,
        reservationId: null,
        birthOperationId: openingHeaderId,
        state: entry.classification,
        quantity: BigInt(entry.quantity as string),
        currentEffectId: null,
        rowVersion: BigInt(1),
      });
    }
  }
  for (const snapshot of snapshotRows) {
    await tx
      .update(billingPilotUsage)
      .set({
        totalsState: snapshot.totalsState,
        used: snapshot.used,
        held: snapshot.held,
        knownUsedLowerBound: snapshot.knownUsedLowerBound,
        knownHeldLowerBound: snapshot.knownHeldLowerBound,
        unavailableReason: snapshot.reason,
        version: sql`${billingPilotUsage.version} + 1`,
        updatedAt: cutoverAt,
      })
      .where(
        and(
          eq(billingPilotUsage.grantId, created.id),
          eq(billingPilotUsage.meter, snapshot.meter),
        ),
      );
  }
  await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: owner.actor.userId,
    actorKind: "user",
    action: "billing.pilot.granted",
    targetType: "pilot_grant",
    targetId: created.id,
    metadata: { source: source.source },
  });
  const grant = await findGrant(tx, current.workspaceId);
  if (!grant) throw new Error("Created pilot grant could not be reloaded");
  return readDecisionForGrant(tx, grant, ownerCapacity);
}

export async function reservePilotActionInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  command: PilotReservationCommand,
): Promise<PilotReservationReceipt> {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, current.workspaceId, true);
  if (grant?.state !== "active")
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "Active pilot access is required.",
    );
  if (
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot policy does not match this server.",
    );

  const lines = validatePilotProducerReservationLines(
    command.producer,
    command.lines,
  );
  const intent = validateCanonicalPilotIntent(command.canonicalIntent);
  if (
    !isUuid(command.operationId) ||
    !command.jobOrResourceId ||
    command.jobOrResourceId.length > 200 ||
    !/^[a-zA-Z0-9:_-]{16,128}$/.test(command.idempotencyKey)
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Pilot reservation identifiers are invalid.",
    );
  const intentHash = createHash("sha256").update(intent, "utf8").digest("hex");
  const [replay] = await tx
    .select()
    .from(billingPilotReservations)
    .where(
      and(
        eq(billingPilotReservations.grantId, grant.id),
        eq(billingPilotReservations.producer, command.producer),
        eq(billingPilotReservations.idempotencyKey, command.idempotencyKey),
      ),
    )
    .limit(1);
  if (replay) {
    const savedLines = await tx
      .select({
        meter: billingPilotReservationLines.meter,
        requested: billingPilotReservationLines.requested,
      })
      .from(billingPilotReservationLines)
      .where(eq(billingPilotReservationLines.reservationId, replay.id))
      .orderBy(billingPilotReservationLines.meter);
    const sameLines =
      canonicalJson(
        savedLines.map((line) => ({
          meter: line.meter,
          units: line.requested.toString(),
        })),
      ) ===
      canonicalJson([...lines].sort((a, b) => a.meter.localeCompare(b.meter)));
    if (
      replay.operationId !== command.operationId ||
      replay.jobOrResourceId !== command.jobOrResourceId ||
      replay.intentHash !== intentHash ||
      replay.policyHash !== grant.policy_hash ||
      !sameLines
    )
      throw conflict(
        "Pilot reservation idempotency key was reused with different input.",
      );
    return {
      reservationId: replay.id,
      state: replay.state as PilotReservationReceipt["state"],
      policyHash: replay.policyHash,
      intentHash: replay.intentHash,
    };
  }

  const [operationReplay] = await tx
    .select({ id: billingPilotReservations.id })
    .from(billingPilotReservations)
    .where(
      and(
        eq(billingPilotReservations.grantId, grant.id),
        eq(billingPilotReservations.operationId, command.operationId),
      ),
    )
    .limit(1);
  if (operationReplay)
    throw conflict(
      "Pilot operation was already reserved with another idempotency key.",
    );

  const usage = new Map<
    PilotMeter,
    { limit: bigint; used: bigint; held: bigint }
  >();
  for (const line of [...lines].sort((a, b) =>
    a.meter.localeCompare(b.meter),
  )) {
    const [meter] = await tx
      .select({
        kind: billingPilotUsage.meterKind,
        limit: billingPilotUsage.meterLimit,
        used: billingPilotUsage.used,
        held: billingPilotUsage.held,
      })
      .from(billingPilotUsage)
      .where(
        and(
          eq(billingPilotUsage.grantId, grant.id),
          eq(billingPilotUsage.meter, line.meter),
        ),
      )
      .for("update");
    if (!meter)
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Pilot meter ${line.meter} is missing.`,
      );
    const canonicalMeter = PILOT_POLICY.meters[line.meter];
    if (
      meter.kind !== canonicalMeter.kind ||
      meter.limit !== BigInt(canonicalMeter.limit)
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Pilot meter ${line.meter} does not match the installed policy.`,
      );
    if (meter.kind === "capacity")
      throw new PilotPersistenceError(
        "PILOT_BASELINE_UNAVAILABLE",
        `Capacity meter ${line.meter} requires a verified allocation binding.`,
      );
    if (meter.used === null || meter.held === null)
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Lifetime meter ${line.meter} has unavailable totals.`,
      );
    usage.set(line.meter, {
      limit: meter.limit,
      used: meter.used,
      held: meter.held,
    });
  }
  for (const line of lines) {
    const currentUsage = usage.get(line.meter);
    if (!currentUsage)
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Pilot usage state is incomplete.",
      );
    admitPilotHold(
      currentUsage.limit.toString(),
      currentUsage.used.toString(),
      currentUsage.held.toString(),
      line.units,
    );
  }

  const [reservation] = await tx
    .insert(billingPilotReservations)
    .values({
      grantId: grant.id,
      workspaceId: current.workspaceId,
      producer: command.producer,
      operationId: command.operationId,
      jobOrResourceId: command.jobOrResourceId,
      idempotencyKey: command.idempotencyKey,
      intentJson: JSON.parse(intent) as unknown,
      intentHash,
      policyHash: grant.policy_hash,
    })
    .returning({ id: billingPilotReservations.id });
  if (!reservation) throw new Error("Pilot reservation insert returned no row");
  await tx.insert(billingPilotReservationLines).values(
    lines.map((line) => ({
      reservationId: reservation.id,
      workspaceId: current.workspaceId,
      meter: line.meter,
      requested: BigInt(line.units),
      held: BigInt(line.units),
    })),
  );
  for (const line of lines) {
    await tx
      .update(billingPilotUsage)
      .set({
        held: sql`${billingPilotUsage.held} + ${BigInt(line.units)}`,
        version: sql`${billingPilotUsage.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(billingPilotUsage.grantId, grant.id),
          eq(billingPilotUsage.meter, line.meter),
        ),
      );
  }
  await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: context.actor.userId,
    actorKind: "user",
    action: "billing.pilot.reservation_held",
    targetType: "pilot_reservation",
    targetId: reservation.id,
    metadata: { producer: command.producer, lines: lines.length },
  });
  return {
    reservationId: reservation.id,
    state: "held",
    policyHash: grant.policy_hash,
    intentHash,
  };
}

/** Convert the verifier's flat port result into the exact revision shape used by Package A. */
export function applyVerifiedPilotSettlementLine(
  previous: PilotSettlementRevision | null,
  proof: PilotVerifiedSettlementLine,
  usage: Readonly<{ limit: unknown; used: unknown; held: unknown }>,
  meterKind: (typeof PILOT_POLICY.meters)[PilotMeter]["kind"],
  grantState: PilotGrantState,
): PilotSettlementUsageApplyResult {
  const next: PilotSettlementRevision = {
    producerVersion: proof.producerVersion,
    evidenceRevision: proof.evidenceRevision,
    resultHash: proof.resultHash,
    line: {
      meter: proof.meter,
      originallyHeld: proof.originallyHeld,
      approvedGrowth: proof.approvedGrowth,
      committed: proof.committed,
      released: proof.released,
      stillHeld: proof.stillHeld,
      resourceId: proof.resourceId,
      evidenceId: proof.evidenceId,
    },
  };
  const result = applyPilotSettlementToUsage(previous, next, usage, meterKind);
  if (
    grantState === "revoked" &&
    result.kind === "advanced" &&
    result.delta.growth !== "0"
  )
    throw new PilotAccountingError("revoked_growth_forbidden");
  return result;
}

/** Apply a cumulative producer result only after its registered verifier reloads facts in tx. */
export async function settlePilotActionInTransaction(
  tx: AppTx,
  capability: import("@/lib/jobs/service").ServiceCapability,
  command: PilotProducerEvidenceCommand,
  verifiers: Partial<PilotProducerEvidenceRegistry>,
): Promise<PilotSettlementReceipt> {
  if (
    !isUuid(command.reservationId) ||
    !isUuid(command.producerOperationId) ||
    typeof command.evidenceRevision !== "string" ||
    command.evidenceRevision.length < 1 ||
    command.evidenceRevision.length > 256
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Pilot settlement identifiers are invalid.",
    );
  await assertInstalledPolicy(tx, false);
  const [candidate] = await tx
    .select({
      id: billingPilotReservations.id,
      workspaceId: billingPilotReservations.workspaceId,
      grantId: billingPilotReservations.grantId,
      producer: billingPilotReservations.producer,
      policyHash: billingPilotReservations.policyHash,
    })
    .from(billingPilotReservations)
    .where(eq(billingPilotReservations.id, command.reservationId))
    .limit(1);
  if (!candidate || !isPilotProducer(candidate.producer))
    throw conflict("Pilot reservation was not found.");
  if (candidate.policyHash !== PILOT_POLICY_HASH)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot reservation policy differs from this server.",
    );
  await lockPilotSettlementWorkspaceInTransaction(
    tx,
    capability,
    candidate.producer,
    candidate.workspaceId,
  );

  const [grant] = await tx
    .select({
      policyVersion: billingPilotGrants.policyVersion,
      policyHash: billingPilotGrants.policyHash,
      state: billingPilotGrants.state,
    })
    .from(billingPilotGrants)
    .where(
      and(
        eq(billingPilotGrants.id, candidate.grantId),
        eq(billingPilotGrants.workspaceId, candidate.workspaceId),
      ),
    )
    .for("update");
  if (
    !grant ||
    grant.policyVersion !== PILOT_POLICY_VERSION ||
    grant.policyHash !== PILOT_POLICY_HASH
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot grant policy differs from this server.",
    );

  const savedLines = await tx
    .select({ meter: billingPilotReservationLines.meter })
    .from(billingPilotReservationLines)
    .where(eq(billingPilotReservationLines.reservationId, candidate.id))
    .orderBy(billingPilotReservationLines.meter);
  if (savedLines.length === 0 || savedLines.length > 3)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot reservation line family is invalid.",
    );

  const usageByMeter = new Map<
    PilotMeter,
    { limit: bigint; used: bigint; held: bigint }
  >();
  for (const line of savedLines) {
    if (!PILOT_METERS.includes(line.meter as PilotMeter))
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Pilot reservation meter is unknown.",
      );
    const meter = line.meter as PilotMeter;
    const [usage] = await tx
      .select({
        kind: billingPilotUsage.meterKind,
        limit: billingPilotUsage.meterLimit,
        used: billingPilotUsage.used,
        held: billingPilotUsage.held,
      })
      .from(billingPilotUsage)
      .where(
        and(
          eq(billingPilotUsage.grantId, candidate.grantId),
          eq(billingPilotUsage.meter, meter),
        ),
      )
      .for("update");
    const policy = PILOT_POLICY.meters[meter];
    if (
      !usage ||
      usage.kind !== policy.kind ||
      usage.limit !== BigInt(policy.limit)
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Pilot meter ${meter} does not match the installed policy.`,
      );
    if (usage.kind === "capacity" || usage.used === null || usage.held === null)
      throw new PilotPersistenceError(
        "PILOT_BASELINE_UNAVAILABLE",
        `Meter ${meter} requires its registered capacity lifecycle verifier.`,
      );
    usageByMeter.set(meter, usage);
  }

  const verifier = verifiers[candidate.producer];
  if (!verifier || verifier.producer !== candidate.producer)
    return unboundVerifier(`${candidate.producer} settlement`);
  const verified = await verifier.verifyPersistedEvidenceInTransaction(
    tx,
    capability,
    command,
  );
  if (
    verified.producer !== candidate.producer ||
    verified.producerOperationId !== command.producerOperationId ||
    !Array.isArray(verified.lines) ||
    verified.lines.length !== savedLines.length ||
    new Set(verified.lines.map((line) => line.producerVersion)).size !== 1
  )
    throw conflict("Producer proof does not match this pilot reservation.");

  const [lockedReservation] = await tx
    .select({ producer: billingPilotReservations.producer })
    .from(billingPilotReservations)
    .where(eq(billingPilotReservations.id, candidate.id))
    .for("update");
  if (lockedReservation?.producer !== candidate.producer)
    throw conflict("Pilot reservation producer changed.");
  const currentLines = await tx
    .select()
    .from(billingPilotReservationLines)
    .where(eq(billingPilotReservationLines.reservationId, candidate.id))
    .orderBy(billingPilotReservationLines.meter)
    .for("update");
  const savedByMeter = new Map(currentLines.map((line) => [line.meter, line]));
  const proofByMeter = new Map(
    verified.lines.map((line) => [line.meter, line]),
  );
  if (
    proofByMeter.size !== verified.lines.length ||
    proofByMeter.size !== currentLines.length ||
    currentLines.some((line) => !proofByMeter.has(line.meter as PilotMeter))
  )
    throw conflict("Producer proof line family changed.");

  let replayCount = 0;
  const applied: Array<{
    proof: (typeof verified.lines)[number];
    usage: { used: string; held: string };
  }> = [];
  for (const proof of [...verified.lines].sort((a, b) =>
    a.meter.localeCompare(b.meter),
  )) {
    const saved = savedByMeter.get(proof.meter);
    const usage = usageByMeter.get(proof.meter);
    if (
      !saved ||
      !usage ||
      proof.originallyHeld !== saved.requested.toString() ||
      proof.evidenceRevision !== command.evidenceRevision ||
      !Number.isSafeInteger(proof.producerVersion) ||
      proof.producerVersion < 1
    )
      throw conflict("Producer proof does not match its held reservation.");
    const previous =
      saved.producerVersion === BigInt(0) ? null : lineRevision(saved);
    const result = applyVerifiedPilotSettlementLine(
      previous,
      proof,
      usage,
      PILOT_POLICY.meters[proof.meter].kind,
      grant.state as PilotGrantState,
    );
    if (result.kind === "replay") replayCount++;
    else applied.push({ proof, usage: result.usage });
  }
  if (replayCount === verified.lines.length) {
    const [reservation] = await tx
      .select({ state: billingPilotReservations.state })
      .from(billingPilotReservations)
      .where(eq(billingPilotReservations.id, candidate.id));
    return { state: reservation?.state as PilotSettlementReceipt["state"] };
  }
  if (replayCount !== 0)
    throw conflict("Producer proof contains mixed replay and new revisions.");
  const familyState = derivePilotReservationState(
    verified.lines.map((line) => ({
      meter: line.meter,
      originallyHeld: line.originallyHeld,
      approvedGrowth: line.approvedGrowth,
      committed: line.committed,
      released: line.released,
      stillHeld: line.stillHeld,
      resourceId: line.resourceId,
      evidenceId: line.evidenceId,
    })),
  );
  for (const { proof, usage } of applied) {
    await tx
      .update(billingPilotUsage)
      .set({
        used: BigInt(usage.used),
        held: BigInt(usage.held),
        version: sql`${billingPilotUsage.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(billingPilotUsage.grantId, candidate.grantId),
          eq(billingPilotUsage.meter, proof.meter),
        ),
      );
    await tx
      .update(billingPilotReservationLines)
      .set({
        committed: BigInt(proof.committed),
        held: BigInt(proof.stillHeld),
        released: BigInt(proof.released),
        approvedGrowth: BigInt(proof.approvedGrowth),
        producerVersion: BigInt(proof.producerVersion),
        evidenceRevision: proof.evidenceRevision,
        resultHash: proof.resultHash,
        resourceId: proof.resourceId,
        evidenceId: proof.evidenceId,
        version: sql`${billingPilotReservationLines.version} + 1`,
      })
      .where(
        and(
          eq(billingPilotReservationLines.reservationId, candidate.id),
          eq(billingPilotReservationLines.meter, proof.meter),
        ),
      );
  }
  const resultHash = createHash("sha256")
    .update(
      canonicalJson(
        [...verified.lines]
          .sort((a, b) => a.meter.localeCompare(b.meter))
          .map((line) => ({
            meter: line.meter,
            producerVersion: line.producerVersion,
            evidenceRevision: line.evidenceRevision,
            resultHash: line.resultHash,
          })),
      ),
      "utf8",
    )
    .digest("hex");
  const [latestEvidence] = await tx
    .select({ version: billingPilotSettlementEvidence.evidenceVersion })
    .from(billingPilotSettlementEvidence)
    .where(eq(billingPilotSettlementEvidence.reservationId, candidate.id))
    .orderBy(sql`${billingPilotSettlementEvidence.evidenceVersion} DESC`)
    .limit(1);
  await tx.insert(billingPilotSettlementEvidence).values({
    reservationId: candidate.id,
    workspaceId: candidate.workspaceId,
    evidenceVersion: (latestEvidence?.version ?? BigInt(0)) + BigInt(1),
    producer: candidate.producer,
    producerOperationId: command.producerOperationId,
    evidenceRevision: command.evidenceRevision,
    resultHash,
    outcome: familyState === "released" ? "release" : "capture",
  });
  await tx
    .update(billingPilotReservations)
    .set({
      state: familyState,
      version: sql`${billingPilotReservations.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(billingPilotReservations.id, candidate.id));
  await appendAuditReturningId(tx, {
    workspaceId: candidate.workspaceId,
    actorUserId: null,
    actorKind: "system",
    action: "billing.pilot.settled",
    targetType: "pilot_reservation",
    targetId: candidate.id,
    metadata: { producer: candidate.producer, lines: verified.lines.length },
  });
  return { state: familyState };
}

function lineRevision(
  line: typeof billingPilotReservationLines.$inferSelect,
): PilotSettlementRevision {
  if (
    line.producerVersion < BigInt(1) ||
    !line.evidenceRevision ||
    !line.resultHash ||
    !line.evidenceId
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Persisted producer revision is incomplete.",
    );
  return {
    producerVersion: Number(line.producerVersion),
    evidenceRevision: line.evidenceRevision,
    resultHash: line.resultHash,
    line: {
      meter: line.meter as PilotMeter,
      originallyHeld: line.requested.toString(),
      approvedGrowth: line.approvedGrowth.toString(),
      committed: line.committed.toString(),
      released: line.released.toString(),
      stillHeld: line.held.toString(),
      resourceId: line.resourceId,
      evidenceId: line.evidenceId,
    },
  };
}

/** Service authorization and the tenant lock precede grant, meter, producer, and pilot locks. */
export async function lockPilotSettlementWorkspaceInTransaction(
  tx: AppTx,
  capability: import("@/lib/jobs/service").ServiceCapability,
  producer: PilotProducer,
  workspaceId: string,
): Promise<void> {
  assertServiceCapability(capability, `${producer}.jobs.run`);
  const locked = rows<{ id: string }>(
    await tx.execute(sql`
      SELECT id FROM identity_workspaces
      WHERE id = ${workspaceId}
      FOR UPDATE
    `),
  );
  if (locked.length !== 1)
    throw conflict("Pilot settlement workspace was not found.");
}

export function unboundVerifier(operation: string): never {
  throw new PilotPersistenceError(
    "PILOT_VERIFIER_UNBOUND",
    `No persisted ${operation} verifier is registered.`,
  );
}

export async function readPilotUsageInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotReadSummary> {
  const decision = await readPilotDecisionInTransaction(
    tx,
    context,
    ownerCapacity,
  );
  return {
    policyVersion: decision.policyVersion,
    policyHash: decision.policyHash,
    state: decision.state,
    meters: decision.meters,
    provisioning: decision.provisioning,
  };
}

async function readDecisionForGrant(
  tx: AppTx,
  grant: GrantRow,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
): Promise<PilotDecision> {
  if (
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot grant policy differs from this server.",
    );
  const rows = await tx
    .select({
      meter: billingPilotUsage.meter,
      kind: billingPilotUsage.meterKind,
      limit: billingPilotUsage.meterLimit,
      used: billingPilotUsage.used,
      held: billingPilotUsage.held,
      totalsState: billingPilotUsage.totalsState,
      knownUsedLowerBound: billingPilotUsage.knownUsedLowerBound,
      knownHeldLowerBound: billingPilotUsage.knownHeldLowerBound,
      unavailableReason: billingPilotUsage.unavailableReason,
      openingHeaderId: billingPilotUsage.openingHeaderId,
      openingMeterSequence: billingPilotUsage.openingMeterSequence,
    })
    .from(billingPilotUsage)
    .where(eq(billingPilotUsage.grantId, grant.id))
    .orderBy(billingPilotUsage.meter);
  if (rows.length !== PILOT_METERS.length)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot meter state is incomplete.",
    );
  const meters = {} as Record<PilotMeter, PilotDecision["meters"][PilotMeter]>;
  for (const row of rows) {
    const meter = row.meter as PilotMeter;
    if (
      !PILOT_METERS.includes(meter) ||
      row.kind !== PILOT_POLICY.meters[meter].kind ||
      row.limit !== BigInt(PILOT_POLICY.meters[meter].limit)
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Pilot meter state does not match the installed policy.",
      );
    const kind = PILOT_POLICY.meters[meter].kind;
    const isCapacity = kind === "capacity";
    if (
      isCapacity &&
      (!row.openingHeaderId || row.openingMeterSequence === null)
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Capacity meter ${meter} has no opening inventory pointer.`,
      );
    if (!isCapacity && (row.used === null || row.held === null))
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Lifetime meter ${meter} has unavailable totals.`,
      );
    if (
      row.totalsState === "verified" &&
      (row.used === null ||
        row.held === null ||
        row.used < 0n ||
        row.held < 0n ||
        row.used + row.held > BigInt("9000000000000000") ||
        (!isCapacity && row.used + row.held > row.limit))
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Verified pilot totals for ${meter} are invalid.`,
      );
    if (row.totalsState !== "verified" && row.totalsState !== "unavailable")
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        `Pilot totals state for ${meter} is invalid.`,
      );
    const ownerVerifier =
      isCapacity && meter in ownerCapacity
        ? ownerCapacity[meter as keyof PilotOwnerCapacityRegistry]
        : undefined;
    const mutationBindingReady = isCapacity
      ? ownerVerifier?.meter === meter &&
        ownerVerifier.producer === producerForOwnerMeter[meter] &&
        typeof ownerVerifier.verifyCurrentResourceInTransaction === "function"
      : true;
    const total =
      row.used === null || row.held === null ? null : row.used + row.held;
    const available = total === null ? null : row.limit - total;
    meters[meter] = {
      limit: row.limit.toString(),
      kind,
      totals:
        row.totalsState === "verified" && row.used !== null && row.held !== null
          ? {
              state: "verified",
              used: row.used.toString(),
              held: row.held.toString(),
              knownUsedLowerBound: row.knownUsedLowerBound.toString(),
              knownHeldLowerBound: row.knownHeldLowerBound.toString(),
            }
          : {
              state: "unavailable",
              used: null,
              held: null,
              knownUsedLowerBound: row.knownUsedLowerBound.toString(),
              knownHeldLowerBound: row.knownHeldLowerBound.toString(),
              reason: row.unavailableReason as PilotOpeningReason,
            },
      openingHeaderId: row.openingHeaderId,
      openingSequence: row.openingMeterSequence?.toString() ?? null,
      mutationBindingReady,
      overLimit: isCapacity && total !== null ? total > row.limit : null,
      remaining:
        available === null
          ? null
          : (available > 0n ? available : 0n).toString(),
    };
  }
  return {
    grantId: grant.id,
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: grant.policy_hash,
    state: grant.state as PilotGrantState,
    meters,
    provisioning,
  };
}

type GrantRow = {
  id: string;
  workspace_id: string;
  policy_version: string;
  policy_hash: string;
  state: string;
  source_operation_id: string;
  issued_by: string;
};
async function findGrant(
  tx: AppTx,
  workspace: string,
  lock = false,
): Promise<GrantRow | null> {
  const query = sql`
    SELECT id, workspace_id, policy_version, policy_hash, state, source_operation_id, issued_by
    FROM billing_pilot_grants WHERE workspace_id = ${workspace}
    ${lock ? sql`FOR UPDATE` : sql``}
  `;
  const result = await tx.execute(query);
  return rows<GrantRow>(result)[0] ?? null;
}

async function assertInstalledPolicy(tx: AppTx, lock: boolean): Promise<void> {
  const query = sql`
    SELECT policy_hash, policy_document FROM billing_pilot_policies
    WHERE policy_version = ${PILOT_POLICY_VERSION}
    ${lock ? sql`FOR SHARE` : sql``}
  `;
  const row = rows<{ policy_hash: string; policy_document: unknown }>(
    await tx.execute(query),
  )[0];
  if (!row)
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "The free pilot policy has not been explicitly installed.",
    );
  if (
    row.policy_hash !== PILOT_POLICY_HASH ||
    canonicalJson(row.policy_document) !== canonicalJson(PILOT_POLICY)
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Installed pilot policy differs from this server.",
    );
}

function rows<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  return (value as { rows?: T[] } | null)?.rows ?? [];
}
function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isSha256(value: string): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
