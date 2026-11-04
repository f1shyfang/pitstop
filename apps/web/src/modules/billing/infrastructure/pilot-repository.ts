import "server-only";
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";
import { and, eq, sql } from "drizzle-orm";
import { conflict, IdentityError } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  verifyPilotOwnerEnrollmentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { workspaceId } from "@/modules/identity/domain/ids";
import { identityOperations } from "@/modules/identity/infrastructure/schema";
import {
  assertPilotEnrollmentLock,
  type PilotEnrollmentLock,
} from "../application/pilot-enrollment-lock";
import type {
  PilotCapacityMeter,
  PilotDecision,
  PilotGrantState,
  PilotIntelligenceReceiptLocator,
  PilotIntelligenceReceiptReference,
  PilotOpeningCollector,
  PilotOpeningCollectorRegistry,
  PilotOpeningCursor,
  PilotOpeningCursorState,
  PilotOpeningEntry,
  PilotOpeningMeterResult,
  PilotOpeningReason,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
  PilotOpeningSourceObservation,
  PilotOpeningSourcePage,
  PilotOpeningStageManifest,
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
import { PILOT_CAPACITY_METERS } from "../application/pilot-ports";
import type { BillingPilotStorageQuota } from "../application/pilot-storage-quota";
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

const provisioning = {
  supplierPurchase: {
    state: "deferred",
    reason: "supplier_purchasing_deferred",
  },
  existingAccountSetupMeter: "publishing.connections",
} as const;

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

export function encodePilotIntelligenceReceiptReference(
  reference: PilotIntelligenceReceiptReference,
): PilotIntelligenceReceiptLocator {
  validateIntelligenceReceiptReference(reference);
  const fields = [
    reference.workspaceId,
    reference.actorId,
    reference.operation,
    reference.key,
  ];
  const encoded = `imr1;${fields.map(encodeOpeningField).join("")}`;
  if (Buffer.byteLength(encoded, "ascii") > 244)
    throw new PilotOpeningScanError("ambiguous_backing");
  return encoded as PilotIntelligenceReceiptLocator;
}

export function decodePilotIntelligenceReceiptReference(
  locator: string,
): PilotIntelligenceReceiptReference {
  if (
    typeof locator !== "string" ||
    Buffer.byteLength(locator, "utf8") > 244 ||
    [...Buffer.from(locator, "utf8")].some((byte) => byte > 0x7f) ||
    !locator.startsWith("imr1;")
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  const bytes = Buffer.from(locator, "ascii");
  let offset = 5;
  const fields: string[] = [];
  for (let index = 0; index < 4; index++) {
    if (bytes[offset] !== 0x53)
      throw new PilotOpeningScanError("ambiguous_backing");
    offset++;
    const lengthStart = offset;
    while (bytes[offset] >= 0x30 && bytes[offset] <= 0x39) offset++;
    if (bytes[offset] !== 0x3a || offset === lengthStart)
      throw new PilotOpeningScanError("ambiguous_backing");
    const lengthText = bytes.subarray(lengthStart, offset).toString("ascii");
    if (!/^(0|[1-9][0-9]*)$/.test(lengthText))
      throw new PilotOpeningScanError("ambiguous_backing");
    const length = Number(lengthText);
    offset++;
    const end = offset + length;
    if (
      !Number.isSafeInteger(length) ||
      end >= bytes.length ||
      bytes[end] !== 0x3b
    )
      throw new PilotOpeningScanError("ambiguous_backing");
    const fieldBytes = bytes.subarray(offset, end);
    if ([...fieldBytes].some((byte) => byte > 0x7f))
      throw new PilotOpeningScanError("ambiguous_backing");
    fields.push(fieldBytes.toString("ascii"));
    offset = end + 1;
  }
  if (offset !== bytes.length)
    throw new PilotOpeningScanError("ambiguous_backing");
  const reference: PilotIntelligenceReceiptReference = {
    workspaceId: fields[0],
    actorId: fields[1],
    operation: fields[2] as PilotIntelligenceReceiptReference["operation"],
    key: fields[3],
  };
  validateIntelligenceReceiptReference(reference);
  if (encodePilotIntelligenceReceiptReference(reference) !== locator)
    throw new PilotOpeningScanError("ambiguous_backing");
  return Object.freeze(reference);
}

function encodeOpeningField(value: string): string {
  const bytes = Buffer.from(value, "utf8");
  return `S${bytes.length}:${bytes.toString("utf8")};`;
}

function validateIntelligenceReceiptReference(
  reference: PilotIntelligenceReceiptReference,
): void {
  if (
    !reference ||
    typeof reference !== "object" ||
    !isCanonicalUuid(reference.workspaceId) ||
    !isCanonicalUuid(reference.actorId) ||
    (reference.operation !== "competitor.create" &&
      reference.operation !== "competitor.archive") ||
    typeof reference.key !== "string" ||
    !/^[\x21-\x7e]{16,128}$/.test(reference.key)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
}

function isCanonicalUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  );
}

type OpeningPermitBinding = {
  tx: AppTx;
  secret: string;
  active: boolean;
  deadline: number;
  permit: PilotOpeningScanPermit;
};
const openingPermitBindings = new WeakMap<object, OpeningPermitBinding>();
const openingCompletionBindings = new WeakMap<
  object,
  { tx: AppTx; permit: PilotOpeningScanPermit; resultHash: string }
>();
const openingBackingBindings = new WeakMap<
  object,
  {
    tx: AppTx;
    permit: PilotOpeningScanPermit;
    probeJson: string;
    provenanceJson: string;
    consumed: boolean;
  }
>();
const openingIssuedBackings = new WeakMap<
  object,
  Map<string, import("../application/pilot-ports").PilotOpeningBacking>
>();
const openingScanDeadlines = new WeakMap<object, number>();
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

function _readPilotOpeningCursor(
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

function _createPilotOpeningCursor(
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
    (state.lastSourceId !== null && !isUuid(state.lastSourceId)) ||
    !Number.isSafeInteger(state.emitted) ||
    state.emitted < 0 ||
    state.emitted > permit.maximumEntries
  )
    throw new TypeError("cursor escaped its permit scope");
  const stageIndex = stages.indexOf(state.sourceStage);
  if (
    (state.lastSourceId === null && state.emitted !== 0 && stageIndex === 0) ||
    (state.lastSourceId !== null && state.emitted === 0)
  )
    throw new TypeError("cursor has invalid first-page state");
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
    deadline:
      openingScanDeadlines.get(input.tx as object) ??
      performance.now() + 10_000,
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
  if (!openingScanDeadlines.has(tx as object))
    openingScanDeadlines.set(tx as object, performance.now() + 10_000);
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
    return result;
  } finally {
    if (binding) binding.active = false;
    openingIssuedBackings.delete(permit);
    openingPermitBindings.delete(permit);
  }
}

function assertPilotOpeningCompletion(
  tx: AppTx,
  result: PilotOpeningMeterResult,
): void {
  const completion = openingCompletionBindings.get(result.scanCompletion);
  if (
    !completion ||
    completion.tx !== tx ||
    completion.permit.headerId !== result.headerId ||
    completion.permit.scanRunId !== result.scanRunId ||
    completion.permit.workspaceId !== result.workspaceId ||
    completion.permit.grantId !== result.grantId ||
    completion.permit.meter !== result.meter ||
    completion.resultHash !== openingScanResultHash(result)
  )
    throw new PilotOpeningScanError("missing_measurement");
}

/** B1 owns stage progression, cursors and completion seals; collectors only read bounded source pages. */
export async function runPilotOpeningScanInTransaction(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  collector: PilotOpeningCollector,
): Promise<PilotOpeningMeterResult> {
  assertPilotOpeningScanPermit(tx, permit, {
    collectorId: collector.id,
    meter: collector.meter,
    collectorSourceHash: collector.sourceHash,
  });
  const binding = openingPermitBindings.get(permit);
  if (!binding) throw new PilotOpeningScanError("missing_source_binding");
  const stages = collectorStages[
    collector.id
  ] as readonly PilotOpeningSourceKind[];
  const manifest: Array<{
    sourceKind: PilotOpeningSourceKind;
    entryCount: number;
    firstSourceId: string | null;
    lastSourceId: string | null;
    exhausted: boolean;
  }> = stages.map((sourceKind) => ({
    sourceKind,
    entryCount: 0,
    firstSourceId: null,
    lastSourceId: null,
    exhausted: false,
  }));
  const entriesInScan: PilotOpeningMeterResult["entries"][number][] = [];
  let knownUsedTotal = BigInt(0);
  let knownHeldTotal = BigInt(0);
  const countedResources = new Set<string>();
  const [timeoutRow] = rows<{ statement_timeout: string }>(
    await tx.execute(
      sql`SELECT current_setting('statement_timeout') AS statement_timeout`,
    ),
  );
  const baseStatementTimeout = timeoutRow?.statement_timeout;
  if (typeof baseStatementTimeout !== "string")
    throw new PilotOpeningScanError("missing_measurement");
  const existingTimeoutMs = parsePostgresTimeoutMs(baseStatementTimeout);
  let reason: PilotOpeningReason | null = null;
  for (const [stageIndex, stage] of stages.entries()) {
    let afterSourceId: string | null = null;
    let priorId: string | null = null;
    while (true) {
      const remaining = binding.deadline - performance.now();
      if (remaining <= 0) {
        reason = "missing_measurement";
        break;
      }
      const sourceTimeoutMs = Math.max(
        1,
        Math.min(
          Math.floor(remaining),
          existingTimeoutMs === null
            ? Number.MAX_SAFE_INTEGER
            : existingTimeoutMs,
        ),
      );
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${`${sourceTimeoutMs}ms`}, true)`,
      );
      const rawPage = await collector.readPageInTransaction(
        tx,
        permit,
        stage,
        afterSourceId,
        200,
      );
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${baseStatementTimeout}, true)`,
      );
      if (performance.now() > binding.deadline) {
        reason = "missing_measurement";
        break;
      }
      const page = freezeDeep(structuredClone(rawPage));
      validateOpeningSourcePage(page, permit, stage, afterSourceId);
      const manifestRow = manifest[stageIndex];
      for (const observation of page.entries) {
        if (entriesInScan.length >= permit.maximumEntries) {
          reason = "inventory_limit_exceeded";
          break;
        }
        if (priorId !== null && observation.sourceId <= priorId)
          throw new PilotOpeningScanError("ambiguous_backing");
        if (manifestRow.firstSourceId === null)
          manifestRow.firstSourceId = observation.sourceId;
        manifestRow.lastSourceId = observation.sourceId;
        manifestRow.entryCount++;
        priorId = observation.sourceId;
        const probe = freezeDeep(
          structuredClone({
            sourceKind: observation.sourceKind,
            sourceId: observation.sourceId,
            resource: observation.resource,
            domainReceiptId: observation.domainReceiptId,
          }),
        );
        const observedUsed = parsePilotUnits(observation.knownUsedLowerBound, {
          allowZero: true,
          maximum: BigInt("9000000000000000"),
        });
        const observedHeld = parsePilotUnits(observation.knownHeldLowerBound, {
          allowZero: true,
          maximum: BigInt("9000000000000000"),
        });
        if (observedUsed + observedHeld > BigInt("9000000000000000"))
          throw new PilotOpeningScanError("inventory_limit_exceeded");
        const unresolvedComponentsProven =
          observation.classification === "unresolved" &&
          observation.resource !== null &&
          observedUsed + observedHeld > BigInt("0");
        const sourceUsed =
          observation.classification === "unresolved" &&
          !unresolvedComponentsProven
            ? BigInt("0")
            : observedUsed;
        const sourceHeld =
          observation.classification === "unresolved" &&
          !unresolvedComponentsProven
            ? BigInt("0")
            : observedHeld;
        const sourceQuantity =
          observation.quantity === null
            ? null
            : parsePilotUnits(observation.quantity, {
                maximum: BigInt("9000000000000000"),
              });
        const sourceTotal = sourceUsed + sourceHeld;
        if (sourceTotal > BigInt("9000000000000000"))
          throw new PilotOpeningScanError("inventory_limit_exceeded");
        if (
          (observation.classification === "used" &&
            (sourceQuantity === null ||
              sourceQuantity !== sourceUsed ||
              sourceHeld !== BigInt("0") ||
              observation.resource === null)) ||
          (observation.classification === "held" &&
            (sourceQuantity === null ||
              sourceQuantity !== sourceHeld ||
              sourceUsed !== BigInt("0") ||
              observation.resource === null)) ||
          (observation.classification === "released" &&
            (sourceQuantity === null ||
              sourceUsed !== BigInt("0") ||
              sourceHeld !== BigInt("0"))) ||
          (observation.classification === "unresolved" &&
            sourceQuantity !== null)
        )
          throw new PilotOpeningScanError("ambiguous_backing");
        const requestedProvenance =
          observation.classification === "unresolved"
            ? unavailableOpeningBacking("reconciliation_required")
            : precutoverOpeningBacking(observation);
        const backing = issuePilotOpeningBackingInTransaction(
          tx,
          permit,
          probe,
          requestedProvenance,
        );
        const backingProvenance = consumePilotOpeningBacking(
          tx,
          permit,
          backing,
          probe,
        );
        if (sourceTotal > BigInt("0")) {
          if (!observation.resource)
            throw new PilotOpeningScanError("ambiguous_backing");
          const logicalResource = `${observation.resource.kind}:${observation.resource.id}`;
          if (countedResources.has(logicalResource))
            throw new PilotOpeningScanError("ambiguous_backing");
          countedResources.add(logicalResource);
        }
        knownUsedTotal += sourceUsed;
        knownHeldTotal += sourceHeld;
        if (knownUsedTotal + knownHeldTotal > BigInt("9000000000000000"))
          throw new PilotOpeningScanError("inventory_limit_exceeded");
        const entryBase = {
          ordinal: entriesInScan.length,
          sourceKind: observation.sourceKind,
          sourceId: observation.sourceId,
          sourceFingerprint: observation.sourceFingerprint,
          sourceVersion: observation.sourceVersion,
          backingHash: "",
          knownLowerBound: sourceTotal.toString(),
          knownUsedLowerBound: sourceUsed.toString(),
          knownHeldLowerBound: sourceHeld.toString(),
          backingProvenance,
        };
        if (
          observation.classification !== "unresolved" &&
          (!observation.resource || sourceQuantity === null)
        )
          throw new PilotOpeningScanError("ambiguous_backing");
        const entry: PilotOpeningEntry =
          observation.classification === "unresolved"
            ? {
                ...entryBase,
                classification: "unresolved",
                resource: observation.resource,
                quantity: null,
              }
            : {
                ...entryBase,
                classification: observation.classification,
                resource: observation.resource!,
                quantity: sourceQuantity!.toString(),
              };
        entriesInScan.push({
          ...entry,
          backingHash: openingBackingHash(entry, permit),
        });
      }
      if (!reason && performance.now() > binding.deadline)
        reason = "missing_measurement";
      if (reason) break;
      if (page.sourceExhausted) {
        manifestRow.exhausted = true;
        break;
      }
      if (page.entries.length === 0)
        throw new PilotOpeningScanError("missing_measurement");
      afterSourceId = page.entries[page.entries.length - 1].sourceId;
    }
    if (reason) break;
  }
  const entries = entriesInScan;
  const entryHash = openingEntryHash(entries);
  const sourceSummaryHash = openingSourceSummaryHash(entries);
  const inventoryVerified =
    reason === null &&
    manifest.every((item) => item.exhausted) &&
    entries.every((entry) => entry.classification !== "unresolved");
  const completion = Object.freeze(
    {},
  ) as PilotOpeningMeterResult["scanCompletion"];
  const result: PilotOpeningMeterResult = freezeDeep({
    protocol: "mvp-opening-v1",
    inventoryOnly: true,
    scanRunId: permit.scanRunId,
    headerId: permit.headerId,
    workspaceId: permit.workspaceId,
    grantId: permit.grantId,
    meter: permit.meter,
    collectorId: collector.id,
    collectorSourceHash: collector.sourceHash,
    cutoverAt: permit.cutoverAt,
    totals: inventoryVerified
      ? {
          state: "verified",
          used: knownUsedTotal.toString(),
          held: knownHeldTotal.toString(),
          knownUsedLowerBound: knownUsedTotal.toString(),
          knownHeldLowerBound: knownHeldTotal.toString(),
        }
      : {
          state: "unavailable",
          used: null,
          held: null,
          knownUsedLowerBound: knownUsedTotal.toString(),
          knownHeldLowerBound: knownHeldTotal.toString(),
          reason: reason ?? "reconciliation_required",
        },
    entries,
    entryCount: entries.length,
    entryHash,
    sourceSummaryHash,
    stageManifest: manifest,
    scanCompletion: completion,
  });
  openingCompletionBindings.set(completion, {
    tx,
    permit,
    resultHash: openingScanResultHash(result),
  });
  return result;
}

function openingScanResultHash(result: PilotOpeningMeterResult): string {
  return createHash("sha256")
    .update(canonicalJson(result), "utf8")
    .digest("hex");
}

function parsePostgresTimeoutMs(value: string): number | null {
  const match = /^(0|[1-9][0-9]*)(ms|s|min)?$/.exec(value.trim());
  if (!match) throw new PilotOpeningScanError("missing_measurement");
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount))
    throw new PilotOpeningScanError("missing_measurement");
  if (amount === 0) return null;
  const multiplier = match[2] === "min" ? 60_000 : match[2] === "s" ? 1000 : 1;
  const milliseconds = amount * multiplier;
  if (!Number.isSafeInteger(milliseconds))
    throw new PilotOpeningScanError("missing_measurement");
  return milliseconds;
}

function issuePilotOpeningBackingInTransaction(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  probe: import("../application/pilot-ports").PilotOpeningBackingProbe,
  provenance: PilotOpeningEntry["backingProvenance"],
): import("../application/pilot-ports").PilotOpeningBacking {
  assertPilotOpeningScanPermit(tx, permit, {
    collectorId: permit.collectorId,
    meter: permit.meter,
    collectorSourceHash: permit.collectorSourceHash,
  });
  validateOpeningBackingProbe(probe, permit);
  validateOpeningBackingProvenance(provenance);
  const clonedProbe = freezeDeep(structuredClone(probe));
  let issuedBySource = openingIssuedBackings.get(permit);
  if (!issuedBySource) {
    issuedBySource = new Map();
    openingIssuedBackings.set(permit, issuedBySource);
  }
  const sourceKey = `${probe.sourceKind}:${probe.sourceId}`;
  const existing = issuedBySource.get(sourceKey);
  if (existing) {
    const existingBinding = openingBackingBindings.get(existing);
    if (
      !existingBinding ||
      existingBinding.probeJson !== canonicalJson(clonedProbe) ||
      existingBinding.provenanceJson !== canonicalJson(provenance)
    )
      throw new PilotOpeningScanError("ambiguous_backing");
    return existing;
  }
  const frozenProvenance = freezeDeep(structuredClone(provenance));
  const issued = Object.freeze({
    disposition: frozenProvenance.kind,
    provenance: frozenProvenance,
  }) as import("../application/pilot-ports").PilotOpeningBacking;
  openingBackingBindings.set(issued, {
    tx,
    permit,
    probeJson: canonicalJson(clonedProbe),
    provenanceJson: canonicalJson(frozenProvenance),
    consumed: false,
  });
  issuedBySource.set(sourceKey, issued);
  return issued;
}

function consumePilotOpeningBacking(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  backing: import("../application/pilot-ports").PilotOpeningBacking,
  probe: import("../application/pilot-ports").PilotOpeningBackingProbe,
): PilotOpeningEntry["backingProvenance"] {
  const binding =
    backing && typeof backing === "object"
      ? openingBackingBindings.get(backing)
      : undefined;
  if (
    !binding ||
    binding.tx !== tx ||
    binding.permit !== permit ||
    binding.consumed ||
    binding.probeJson !== canonicalJson(probe) ||
    binding.provenanceJson !== canonicalJson(backing.provenance) ||
    backing.disposition !== backing.provenance.kind
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  binding.consumed = true;
  return backing.provenance;
}

function validateOpeningBackingProbe(
  probe: import("../application/pilot-ports").PilotOpeningBackingProbe,
  permit: PilotOpeningScanPermit,
): void {
  if (
    !probe ||
    typeof probe !== "object" ||
    Array.isArray(probe) ||
    Object.getPrototypeOf(probe) !== Object.prototype ||
    !sameStringSet(Object.keys(probe), [
      "sourceKind",
      "sourceId",
      "resource",
      "domainReceiptId",
    ]) ||
    !(collectorStages[permit.collectorId] as readonly string[]).includes(
      probe.sourceKind,
    ) ||
    !isUuid(probe.sourceId) ||
    (probe.domainReceiptId !== null &&
      (permit.meter !== "intelligence.competitors" ||
        decodePilotIntelligenceReceiptReference(probe.domainReceiptId)
          .workspaceId !== permit.workspaceId)) ||
    (probe.resource !== null &&
      !isOpeningResource(probe.resource, permit.meter))
  )
    throw new PilotOpeningScanError("ambiguous_backing");
}

function validateOpeningSourcePage(
  page: PilotOpeningSourcePage,
  permit: PilotOpeningScanPermit,
  expectedStage: PilotOpeningSourceKind,
  afterSourceId: string | null,
): void {
  if (
    !page ||
    typeof page !== "object" ||
    Array.isArray(page) ||
    Object.getPrototypeOf(page) !== Object.prototype ||
    !sameStringSet(Object.keys(page), [
      "sourceStage",
      "sourceExhausted",
      "entries",
    ]) ||
    page.sourceStage !== expectedStage ||
    typeof page.sourceExhausted !== "boolean" ||
    !Array.isArray(page.entries) ||
    page.entries.length > 200
  )
    throw new PilotOpeningScanError("missing_measurement");
  let prior = afterSourceId;
  for (const entry of page.entries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.getPrototypeOf(entry) !== Object.prototype ||
      !sameStringSet(Object.keys(entry), [
        "sourceKind",
        "sourceId",
        "sourceFingerprint",
        "sourceVersion",
        "resource",
        "classification",
        "quantity",
        "knownUsedLowerBound",
        "knownHeldLowerBound",
        "domainReceiptId",
      ]) ||
      entry.sourceKind !== expectedStage ||
      !isUuid(entry.sourceId) ||
      (prior !== null && entry.sourceId <= prior) ||
      !isSha256(entry.sourceFingerprint) ||
      typeof entry.sourceVersion !== "string" ||
      Buffer.byteLength(entry.sourceVersion, "utf8") < 1 ||
      Buffer.byteLength(entry.sourceVersion, "utf8") > 128 ||
      (entry.classification !== "used" &&
        entry.classification !== "held" &&
        entry.classification !== "released" &&
        entry.classification !== "unresolved") ||
      (entry.quantity !== null && typeof entry.quantity !== "string") ||
      typeof entry.knownUsedLowerBound !== "string" ||
      typeof entry.knownHeldLowerBound !== "string" ||
      (entry.domainReceiptId !== null &&
        (expectedStage !== "intelligence_competitor" ||
          decodePilotIntelligenceReceiptReference(entry.domainReceiptId)
            .workspaceId !== permit.workspaceId))
    )
      throw new PilotOpeningScanError("missing_measurement");
    if (
      entry.resource !== null &&
      !isOpeningResource(entry.resource, meterForStage(expectedStage))
    )
      throw new PilotOpeningScanError("ambiguous_backing");
    parsePilotUnits(entry.knownUsedLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    });
    parsePilotUnits(entry.knownHeldLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    });
    if (entry.quantity !== null) {
      const quantity = parsePilotUnits(entry.quantity, {
        maximum: BigInt("9000000000000000"),
      });
      if (
        entry.classification === "unresolved" ||
        entry.resource === null ||
        quantity === BigInt("0")
      )
        throw new PilotOpeningScanError("ambiguous_backing");
    } else if (entry.classification !== "unresolved") {
      throw new PilotOpeningScanError("ambiguous_backing");
    }
    prior = entry.sourceId;
  }
}

function meterForStage(stage: PilotOpeningSourceKind): PilotCapacityMeter {
  const meter = PILOT_CAPACITY_METERS.find((value) =>
    (collectorStages[collectorForMeter[value]] as readonly string[]).includes(
      stage,
    ),
  );
  if (!meter) throw new PilotOpeningScanError("missing_source_binding");
  return meter;
}

function unavailableOpeningBacking(reason: PilotOpeningReason) {
  return Object.freeze({
    protocol: "mvp-opening-backing-v1" as const,
    kind: "unavailable" as const,
    reason,
    allocationId: null,
    generation: null,
    reservationId: null,
    reservationOperationId: null,
    reservationLineVersion: null,
    openingHeaderId: null,
    openingEntryOrdinal: null,
    openingAuditId: null,
    currentEffectId: null,
    effectOperationId: null,
    effectAuditId: null,
    requestBindingId: null,
    domainReceiptId: null,
    domainOperationId: null,
    domainAuditId: null,
    resourceVersion: null,
    backingState: null,
    backingQuantity: null,
  });
}

function precutoverOpeningBacking(
  observation: PilotOpeningSourceObservation,
): PilotOpeningEntry["backingProvenance"] {
  if (!observation.resource)
    throw new PilotOpeningScanError("ambiguous_backing");
  if (observation.classification === "unresolved")
    throw new PilotOpeningScanError("ambiguous_backing");
  return Object.freeze({
    protocol: "mvp-opening-backing-v1",
    kind: "precutover_inventory",
    reason: null,
    allocationId: null,
    generation: null,
    reservationId: null,
    reservationOperationId: null,
    reservationLineVersion: null,
    openingHeaderId: null,
    openingEntryOrdinal: null,
    openingAuditId: null,
    currentEffectId: null,
    effectOperationId: null,
    effectAuditId: null,
    requestBindingId: null,
    domainReceiptId: observation.domainReceiptId,
    domainOperationId: null,
    domainAuditId: null,
    resourceVersion:
      observation.domainReceiptId !== null &&
      observation.sourceKind === "intelligence_competitor"
        ? observation.sourceVersion
        : null,
    backingState: observation.classification,
    backingQuantity: observation.quantity,
  });
}

const persistedBackingKeys = [
  ["protocol", "protocol"],
  ["kind", "kind"],
  ["reason", "reason"],
  ["allocationId", "allocation_id"],
  ["generation", "generation"],
  ["reservationId", "reservation_id"],
  ["reservationOperationId", "reservation_operation_id"],
  ["reservationLineVersion", "reservation_line_version"],
  ["openingHeaderId", "opening_header_id"],
  ["openingEntryOrdinal", "opening_entry_ordinal"],
  ["openingAuditId", "opening_audit_id"],
  ["currentEffectId", "current_effect_id"],
  ["effectOperationId", "effect_operation_id"],
  ["effectAuditId", "effect_audit_id"],
  ["requestBindingId", "request_binding_id"],
  ["domainReceiptId", "domain_receipt_id"],
  ["domainOperationId", "domain_operation_id"],
  ["domainAuditId", "domain_audit_id"],
  ["resourceVersion", "resource_version"],
  ["backingState", "backing_state"],
  ["backingQuantity", "backing_quantity"],
] as const;

function serializeOpeningBacking(
  value: PilotOpeningEntry["backingProvenance"],
): Record<string, string | null> {
  return Object.fromEntries(
    persistedBackingKeys.map(([source, target]) => [target, value[source]]),
  );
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
      "stageManifest",
      "scanCompletion",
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
    !isSha256(value.sourceSummaryHash) ||
    !Array.isArray(value.stageManifest) ||
    !value.scanCompletion ||
    openingCompletionBindings.get(value.scanCompletion)?.tx !==
      openingPermitBindings.get(permit)?.tx ||
    openingCompletionBindings.get(value.scanCompletion)?.permit !== permit ||
    openingCompletionBindings.get(value.scanCompletion)?.resultHash !==
      openingScanResultHash(value)
  )
    throw new PilotOpeningScanError("missing_measurement");

  let used = BigInt("0");
  let held = BigInt("0");
  let knownUsed = BigInt("0");
  let knownHeld = BigInt("0");
  let known = BigInt("0");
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
      "knownUsedLowerBound",
      "knownHeldLowerBound",
      "backingProvenance",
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
    const knownUsedEntry = parsePilotUnits(entry.knownUsedLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    });
    const knownHeldEntry = parsePilotUnits(entry.knownHeldLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    });
    if (knownUsedEntry + knownHeldEntry !== lowerBound)
      throw new PilotOpeningScanError("ambiguous_backing");
    validateOpeningBackingProvenance(entry.backingProvenance);
    if (entry.backingProvenance.kind === "unavailable") {
      if (
        entry.backingProvenance.reason === null ||
        (lowerBound > BigInt("0") &&
          entry.backingProvenance.reason !== "reconciliation_required") ||
        entry.backingProvenance.backingState !== null ||
        entry.backingProvenance.backingQuantity !== null ||
        entry.backingProvenance.allocationId !== null ||
        entry.backingProvenance.generation !== null ||
        entry.backingProvenance.reservationId !== null ||
        entry.backingProvenance.currentEffectId !== null ||
        entry.backingProvenance.requestBindingId !== null ||
        entry.classification !== "unresolved" ||
        entry.quantity !== null ||
        (lowerBound > BigInt("0") &&
          !isOpeningResource(entry.resource, permit.meter))
      )
        throw new PilotOpeningScanError("ambiguous_backing");
    } else if (
      entry.backingProvenance.kind === "precutover_inventory" &&
      (entry.backingProvenance.reason !== null ||
        entry.backingProvenance.backingState !==
          (entry.classification === "unresolved"
            ? knownUsedEntry > BigInt("0")
              ? "used"
              : knownHeldEntry > BigInt("0")
                ? "held"
                : null
            : entry.classification) ||
        entry.backingProvenance.backingQuantity !==
          (entry.classification === "unresolved"
            ? knownUsedEntry > BigInt("0")
              ? knownUsedEntry.toString()
              : knownHeldEntry > BigInt("0")
                ? knownHeldEntry.toString()
                : null
            : entry.quantity) ||
        entry.backingProvenance.allocationId !== null ||
        entry.backingProvenance.generation !== null ||
        entry.backingProvenance.reservationId !== null ||
        entry.backingProvenance.currentEffectId !== null ||
        entry.backingProvenance.requestBindingId !== null)
    ) {
      throw new PilotOpeningScanError("ambiguous_backing");
    }
    if (
      entry.backingProvenance.domainReceiptId !== null &&
      (entry.sourceKind !== "intelligence_competitor" ||
        entry.backingProvenance.resourceVersion !== entry.sourceVersion ||
        decodePilotIntelligenceReceiptReference(
          entry.backingProvenance.domainReceiptId,
        ).workspaceId !== permit.workspaceId)
    )
      throw new PilotOpeningScanError("ambiguous_backing");
    if (entry.backingHash !== openingBackingHash(entry, permit))
      throw new PilotOpeningScanError("ambiguous_backing");
    if (entry.classification === "used" || entry.classification === "held") {
      const quantity = parsePilotUnits(entry.quantity, {
        maximum: BigInt("9000000000000000"),
      });
      if (
        !isOpeningResource(entry.resource, permit.meter) ||
        quantity !== lowerBound ||
        (entry.classification === "used"
          ? knownUsedEntry !== quantity || knownHeldEntry !== BigInt("0")
          : knownHeldEntry !== quantity || knownUsedEntry !== BigInt("0"))
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      if (entry.classification === "used") used += quantity;
      else held += quantity;
      knownUsed += knownUsedEntry;
      knownHeld += knownHeldEntry;
      known += lowerBound;
    } else if (entry.classification === "released") {
      if (
        !isOpeningResource(entry.resource, permit.meter) ||
        parsePilotUnits(entry.quantity, {
          maximum: BigInt("9000000000000000"),
        }) === BigInt("0") ||
        lowerBound !== BigInt("0") ||
        knownUsedEntry !== BigInt("0") ||
        knownHeldEntry !== BigInt("0")
      )
        throw new PilotOpeningScanError("ambiguous_backing");
    } else {
      if (
        entry.quantity !== null ||
        entry.backingProvenance.kind !== "unavailable" ||
        (entry.resource !== null &&
          !isOpeningResource(entry.resource, permit.meter)) ||
        (lowerBound > BigInt("0") &&
          !isOpeningResource(entry.resource, permit.meter))
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      known += lowerBound;
      knownUsed += knownUsedEntry;
      knownHeld += knownHeldEntry;
    }
  }
  if (
    openingEntryHash(value.entries) !== value.entryHash ||
    openingSourceSummaryHash(value.entries) !== value.sourceSummaryHash
  )
    throw new PilotOpeningScanError("missing_measurement");
  const expectedStages = collectorStages[permit.collectorId];
  if (value.stageManifest.length !== expectedStages.length)
    throw new PilotOpeningScanError("missing_measurement");
  for (const [index, stage] of expectedStages.entries()) {
    const manifest = value.stageManifest[index];
    const stageEntries = value.entries.filter(
      (entry) => entry.sourceKind === stage,
    );
    if (
      !manifest ||
      typeof manifest !== "object" ||
      Array.isArray(manifest) ||
      Object.getPrototypeOf(manifest) !== Object.prototype ||
      !sameStringSet(Object.keys(manifest), [
        "sourceKind",
        "entryCount",
        "firstSourceId",
        "lastSourceId",
        "exhausted",
      ]) ||
      manifest.sourceKind !== stage ||
      manifest.entryCount !== stageEntries.length ||
      typeof manifest.exhausted !== "boolean" ||
      manifest.firstSourceId !== (stageEntries[0]?.sourceId ?? null) ||
      manifest.lastSourceId !== (stageEntries.at(-1)?.sourceId ?? null)
    )
      throw new PilotOpeningScanError("missing_measurement");
  }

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
      }) !== knownUsed ||
      parsePilotUnits(value.totals.knownHeldLowerBound, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !== knownHeld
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
    }) !== knownUsed ||
    parsePilotUnits(value.totals.knownHeldLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    }) !== knownHeld ||
    parsePilotUnits(value.totals.knownUsedLowerBound, {
      allowZero: true,
      maximum: BigInt("9000000000000000"),
    }) +
      parsePilotUnits(value.totals.knownHeldLowerBound, {
        allowZero: true,
        maximum: BigInt("9000000000000000"),
      }) !==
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

function openingBackingHash(
  entry: Omit<PilotOpeningEntry, "backingHash"> | PilotOpeningEntry,
  permit: PilotOpeningScanPermit,
): string {
  const fields: Array<string | null> = [
    "mvp-opening-entry-backing-v1",
    permit.headerId,
    permit.workspaceId,
    permit.grantId,
    permit.meter,
    String(entry.ordinal),
    entry.sourceKind,
    entry.sourceId,
    entry.sourceFingerprint,
    entry.sourceVersion,
    entry.resource?.kind ?? null,
    entry.resource?.id ?? null,
    entry.classification,
    entry.quantity,
    entry.knownLowerBound,
    entry.knownUsedLowerBound,
    entry.knownHeldLowerBound,
    entry.backingProvenance.protocol,
    entry.backingProvenance.kind,
    entry.backingProvenance.reason,
    entry.backingProvenance.allocationId,
    entry.backingProvenance.generation,
    entry.backingProvenance.reservationId,
    entry.backingProvenance.reservationOperationId,
    entry.backingProvenance.reservationLineVersion,
    entry.backingProvenance.openingHeaderId,
    entry.backingProvenance.openingEntryOrdinal,
    entry.backingProvenance.openingAuditId,
    entry.backingProvenance.currentEffectId,
    entry.backingProvenance.effectOperationId,
    entry.backingProvenance.effectAuditId,
    entry.backingProvenance.requestBindingId,
    entry.backingProvenance.domainReceiptId,
    entry.backingProvenance.domainOperationId,
    entry.backingProvenance.domainAuditId,
    entry.backingProvenance.resourceVersion,
    entry.backingProvenance.backingState,
    entry.backingProvenance.backingQuantity,
  ];
  const hash = createHash("sha256");
  for (const value of fields) {
    if (value === null) hash.update("N;", "ascii");
    else {
      const bytes = Buffer.from(value, "utf8");
      hash
        .update(`S${bytes.length}:`, "ascii")
        .update(bytes)
        .update(";", "ascii");
    }
  }
  return hash.digest("hex");
}

function validateOpeningBackingProvenance(
  value: unknown,
): asserts value is PilotOpeningEntry["backingProvenance"] {
  const keys = [
    "protocol",
    "kind",
    "reason",
    "allocationId",
    "generation",
    "reservationId",
    "reservationOperationId",
    "reservationLineVersion",
    "openingHeaderId",
    "openingEntryOrdinal",
    "openingAuditId",
    "currentEffectId",
    "effectOperationId",
    "effectAuditId",
    "requestBindingId",
    "domainReceiptId",
    "domainOperationId",
    "domainAuditId",
    "resourceVersion",
    "backingState",
    "backingQuantity",
  ];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !sameStringSet(Object.keys(value), keys)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  const item = value as PilotOpeningEntry["backingProvenance"];
  if (
    item.protocol !== "mvp-opening-backing-v1" ||
    ![
      "precutover_inventory",
      "opening_allocation",
      "pilot_allocation",
      "unavailable",
    ].includes(item.kind) ||
    (item.reason !== null && !openingReasons.has(item.reason))
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  for (const key of keys.slice(3)) {
    const field = item[key as keyof typeof item];
    if (field !== null && typeof field !== "string")
      throw new PilotOpeningScanError("ambiguous_backing");
  }
  for (const id of [
    item.allocationId,
    item.reservationId,
    item.reservationOperationId,
    item.openingHeaderId,
    item.openingAuditId,
    item.currentEffectId,
    item.effectOperationId,
    item.effectAuditId,
    item.requestBindingId,
    item.domainOperationId,
    item.domainAuditId,
  ])
    if (id !== null && !isUuid(id))
      throw new PilotOpeningScanError("ambiguous_backing");
  if (item.domainReceiptId !== null)
    decodePilotIntelligenceReceiptReference(item.domainReceiptId);
  if (item.kind === "unavailable" && item.reason === null)
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.backingState !== null &&
    !["held", "used", "released"].includes(item.backingState)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  for (const counter of [
    item.generation,
    item.reservationLineVersion,
    item.resourceVersion,
    item.backingQuantity,
  ])
    if (
      counter !== null &&
      (!/^[1-9][0-9]{0,15}$/.test(counter) ||
        BigInt(counter) > BigInt("9000000000000000"))
    )
      throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.openingEntryOrdinal !== null &&
    !/^(0|[1-9][0-9]{0,3})$/.test(item.openingEntryOrdinal)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.kind === "unavailable" &&
    [
      item.allocationId,
      item.generation,
      item.reservationId,
      item.reservationOperationId,
      item.reservationLineVersion,
      item.openingHeaderId,
      item.openingEntryOrdinal,
      item.openingAuditId,
      item.currentEffectId,
      item.effectOperationId,
      item.effectAuditId,
      item.requestBindingId,
      item.domainReceiptId,
      item.domainOperationId,
      item.domainAuditId,
      item.resourceVersion,
      item.backingState,
      item.backingQuantity,
    ].some((field) => field !== null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.kind === "precutover_inventory" &&
    (item.reason !== null ||
      item.allocationId !== null ||
      item.generation !== null ||
      item.reservationId !== null ||
      item.reservationOperationId !== null ||
      item.reservationLineVersion !== null ||
      item.openingHeaderId !== null ||
      item.openingEntryOrdinal !== null ||
      item.openingAuditId !== null ||
      item.currentEffectId !== null ||
      item.effectOperationId !== null ||
      item.effectAuditId !== null ||
      item.requestBindingId !== null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.kind === "opening_allocation" &&
    (item.allocationId === null ||
      item.generation === null ||
      item.openingHeaderId === null ||
      item.openingEntryOrdinal === null ||
      item.openingAuditId === null ||
      item.reservationId !== null ||
      item.reservationOperationId !== null ||
      item.reservationLineVersion !== null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.kind === "pilot_allocation" &&
    (item.allocationId === null ||
      item.generation === null ||
      item.reservationId === null ||
      item.reservationOperationId === null ||
      item.reservationLineVersion === null ||
      item.openingHeaderId !== null ||
      item.openingEntryOrdinal !== null ||
      item.openingAuditId !== null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  const effectFields = [
    item.currentEffectId,
    item.effectOperationId,
    item.effectAuditId,
    item.requestBindingId,
  ];
  if (
    effectFields.some((field) => field !== null) &&
    effectFields.some((field) => field === null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
  if (
    item.domainOperationId !== null ||
    item.domainAuditId !== null ||
    (item.domainReceiptId === null && item.resourceVersion !== null)
  )
    throw new PilotOpeningScanError("ambiguous_backing");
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
  _ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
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
  return readDecisionForGrant(tx, grant, _ownerCapacity, storageQuota);
}

export async function readPilotSummaryInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
): Promise<PilotReadSummary> {
  return readPilotDecisionInTransaction(
    tx,
    context,
    ownerCapacity,
    storageQuota,
  );
}

export async function findPilotSummaryGrantInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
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
  return grant
    ? readDecisionForGrant(tx, grant, ownerCapacity, storageQuota)
    : null;
}

export async function grantPilotWorkspaceInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  source: PilotWorkspaceGrantSource,
  enrollmentLock: PilotEnrollmentLock,
  collectors: Partial<PilotOpeningCollectorRegistry> = {},
  ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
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
    .select({
      resultWorkspaceId: identityOperations.resultWorkspaceId,
      purpose: identityOperations.purpose,
    })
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
  const expectedPurpose =
    source.source === "owner_enrollment"
      ? "pilot_owner_enrollment"
      : "workspace_create";
  if (
    sourceOperation.purpose !== expectedPurpose ||
    (source.source === "owner_enrollment" &&
      !(await verifyPilotOwnerEnrollmentInTransaction(tx, {
        actorUserId: owner.actor.userId,
        operationId: source.operationId,
        workspaceId: current.workspaceId,
        policyVersion: PILOT_POLICY_VERSION,
        policyHash: PILOT_POLICY_HASH,
        disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
      })))
  )
    throw conflict(
      "Pilot grant requires its genuine Identity operation purpose and payload.",
    );
  await assertInstalledPolicy(tx, false);

  const existing = await findGrant(tx, current.workspaceId, true);
  if (existing) {
    if (
      existing.policy_hash === PILOT_POLICY_HASH &&
      existing.policy_version === PILOT_POLICY_VERSION
    )
      return readDecisionForGrant(tx, existing, ownerCapacity, storageQuota);
    throw conflict("A pilot grant already exists for this workspace.");
  }

  if (!collectors["storage.bytes"])
    throw conflict("Pilot storage opening collector is required.");
  const commercial = rows(
    await tx.execute(
      sql`SELECT id FROM billing_workspace_links WHERE workspace_id=${current.workspaceId} AND state='active' LIMIT 1`,
    ),
  );
  const legacy = rows(
    await tx.execute(
      sql`SELECT id FROM billing_media_quota_reservations WHERE workspace_id=${current.workspaceId} AND state IN ('held','committed') AND NOT EXISTS (SELECT 1 FROM billing_media_quota_deletions d WHERE d.reservation_id=billing_media_quota_reservations.id AND d.workspace_id=billing_media_quota_reservations.workspace_id) LIMIT 1`,
    ),
  );
  if (commercial.length || legacy.length)
    throw conflict("legacy_quota_mismatch");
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
    if (!validBinding) continue;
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
  }
  const storageOpening = openingResults.get("storage.bytes");
  if (!storageOpening || storageOpening.totals.state !== "verified")
    throw conflict(
      storageOpening?.totals.state === "unavailable"
        ? storageOpening.totals.reason
        : "missing_source_binding",
    );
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
      stage_manifests: Object.fromEntries(
        openingMeters.map((meter) => {
          const collectorId = collectorForMeter[meter];
          const result = openingResults.get(meter);
          const stages = collectorStages[
            collectorId
          ] as readonly PilotOpeningSourceKind[];
          return [
            meter,
            result?.stageManifest ??
              stages.map((sourceKind) => ({
                sourceKind,
                entryCount: 0,
                firstSourceId: null,
                lastSourceId: null,
                exhausted: false,
              })),
          ];
        }),
      ),
    },
    auditId: openingAuditId,
  });
  await tx.insert(billingPilotOpeningMeterSnapshots).values(snapshotRows);
  for (const meter of openingMeters) {
    const result = openingResults.get(meter);
    if (result) assertPilotOpeningCompletion(tx, result);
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
          knownUsedLowerBound: BigInt(entry.knownUsedLowerBound),
          knownHeldLowerBound: BigInt(entry.knownHeldLowerBound),
          backingProvenance: serializeOpeningBacking(entry.backingProvenance),
          sourceVersion: entry.sourceVersion,
          backingHash: entry.backingHash,
        })),
      );
    const logicalResources = new Map<
      string,
      { active: PilotOpeningEntry | null; released: PilotOpeningEntry[] }
    >();
    for (const entry of result?.entries ?? []) {
      if (!entry.resource || entry.classification === "unresolved") continue;
      const key = `${entry.resource.kind}:${entry.resource.id}`;
      const group = logicalResources.get(key) ?? { active: null, released: [] };
      if (entry.classification === "released") {
        group.released.push(entry);
      } else {
        if (group.active) throw new PilotOpeningScanError("ambiguous_backing");
        group.active = entry;
      }
      logicalResources.set(key, group);
    }
    const allocationEntries: PilotOpeningEntry[] = [];
    for (const group of logicalResources.values()) {
      const historicalQuantities = group.released.map(
        (entry) => entry.quantity,
      );
      if (
        historicalQuantities.some(
          (quantity) => quantity !== historicalQuantities[0],
        ) ||
        (group.active &&
          historicalQuantities.some(
            (quantity) => quantity !== group.active?.quantity,
          ))
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      if (group.active) allocationEntries.push(group.active);
    }
    for (const entry of allocationEntries) {
      const resource = entry.resource;
      if (!resource) throw new PilotOpeningScanError("ambiguous_backing");
      const producer = producerForResourceKind[resource.kind];
      const allocationId = randomUUID();
      await tx.insert(billingPilotResourceAllocations).values({
        id: allocationId,
        workspaceId: current.workspaceId,
        grantId: created.id,
        meter,
        producer,
        resourceKind: resource.kind,
        resourceId: resource.id,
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
    if (result) openingCompletionBindings.delete(result.scanCompletion);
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
  return readDecisionForGrant(tx, grant, ownerCapacity, storageQuota);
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
        knownHeldLowerBound: sql`${billingPilotUsage.knownHeldLowerBound} + ${BigInt(line.units)}`,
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
    usageByMeter.set(meter, {
      limit: usage.limit,
      used: usage.used,
      held: usage.held,
    });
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
      !PILOT_METERS.includes(proof.meter as PilotMeter) ||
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
      PILOT_POLICY.meters[proof.meter as PilotMeter].kind,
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
        knownUsedLowerBound: BigInt(usage.used),
        knownHeldLowerBound: BigInt(usage.held),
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
    workspaceId: workspaceId(candidate.workspaceId),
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
    workspaceId: workspaceId(candidate.workspaceId),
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
  storageQuota?: BillingPilotStorageQuota,
): Promise<PilotReadSummary> {
  const decision = await readPilotDecisionInTransaction(
    tx,
    context,
    ownerCapacity,
    storageQuota,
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
  _ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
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
        row.used < BigInt("0") ||
        row.held < BigInt("0") ||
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
    const mutationBindingReady =
      !isCapacity ||
      (meter === "storage.bytes" &&
        storageQuota !== undefined &&
        row.totalsState === "verified");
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
          : (available > BigInt("0") ? available : BigInt("0")).toString(),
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
  source: string;
  source_operation_id: string;
  issued_by: string;
};
async function findGrant(
  tx: AppTx,
  workspace: string,
  lock = false,
): Promise<GrantRow | null> {
  const query = sql`
    SELECT id, workspace_id, policy_version, policy_hash, state, source, source_operation_id, issued_by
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
