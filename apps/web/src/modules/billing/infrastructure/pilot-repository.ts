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
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
} from "@/lib/jobs/service";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  verifyPilotOwnerEnrollmentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
  type PilotCompetitorRecoveryIdentity,
  recordPilotCompetitorRecoveryIntentInTransaction,
  verifyPilotCompetitorRecoveryInTransaction,
} from "@/modules/identity/application/pilot-recovery";
import { workspaceId } from "@/modules/identity/domain/ids";
import { identityOperations } from "@/modules/identity/infrastructure/schema";
import type { Receipt } from "@/modules/intelligence/application/idempotency";
import {
  readIntelligencePilotCapacityEvidenceInTransaction,
  readIntelligencePilotOwnerReceiptInTransaction,
} from "@/modules/intelligence/infrastructure/pilot-capacity-evidence";
import type {
  PilotAnalyticsAccess,
  PilotAnalyticsPrincipal,
} from "../application/pilot-analytics-access";
import {
  assertPilotEnrollmentLock,
  type PilotEnrollmentLock,
} from "../application/pilot-enrollment-lock";
import type {
  PilotCapacityMeter,
  PilotCompetitorRecoveryCommand,
  PilotCompetitorRecoveryPage,
  PilotCompetitorRecoveryPermit,
  PilotCompetitorRecoveryReceipt,
  PilotCompetitorRecoveryResult,
  PilotCompetitorRecoverySource,
  PilotDecision,
  PilotFirstOwnerCapacityPorts,
  PilotGrantState,
  PilotIntelligenceCapacityEvidence,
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
  PilotOwnerPreparationInput,
  PilotOwnerPreparationResult,
  PilotPreparedOwnerCapacity,
  PilotPreparedOwnerCapacityView,
  PilotProducerEvidenceCommand,
  PilotProducerEvidenceRegistry,
  PilotReadSummary,
  PilotResearchPorts,
  PilotReservationCommand,
  PilotReservationReceipt,
  PilotSealedOwnerCapacityProof,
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
  withResearchAdmissionScope,
  withResearchTerminalScope,
} from "./pilot-research-scope";
import {
  billingPilotActorSlots,
  billingPilotAllocationGenerations,
  billingPilotCapacityEffects,
  billingPilotCapacityRequestBindings,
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
      | "PILOT_BASELINE_UNAVAILABLE"
      | "PILOT_RECOVERY_ALREADY_EXISTS",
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

type FirstOwnerIntent = Readonly<{
  protocol: "intelligence-pilot-owner-v1";
  domainOperation: PilotOwnerPreparationInput["domainOperation"];
  requestDigest: string;
  resourceId?: string;
  expectedResourceVersion?: number;
}>;
type FirstOwnerPreparedRecord = {
  readonly scope: FirstOwnerScope;
  readonly view: PilotPreparedOwnerCapacityView;
  readonly intent: FirstOwnerIntent;
  readonly intentHash: string;
  readonly usageVersion: bigint;
  readonly consumed: boolean;
};
type FirstOwnerProofRecord = {
  readonly scope: FirstOwnerScope;
  readonly prepared: PilotPreparedOwnerCapacity;
  readonly actualAuditId: string;
  readonly consumed: boolean;
};
type FirstOwnerScope = {
  readonly tx: AppTx;
  readonly current: WorkspaceContext;
  active: boolean;
};
const firstOwnerPrepared = new WeakMap<object, FirstOwnerPreparedRecord>();
const firstOwnerProofs = new WeakMap<object, FirstOwnerProofRecord>();

function parseFirstOwnerIntent(
  input: PilotOwnerPreparationInput,
): FirstOwnerIntent {
  if (
    !input ||
    typeof input !== "object" ||
    !/^[\x21-\x7e]{16,128}$/u.test(input.requestKey) ||
    typeof input.canonicalIntent !== "string" ||
    Buffer.byteLength(input.canonicalIntent, "utf8") > 1024
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Intelligence owner request intent is invalid.",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.canonicalIntent);
  } catch {
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Intelligence owner request intent is invalid.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Intelligence owner request intent is invalid.",
    );
  const value = parsed as Record<string, unknown>;
  const expectedKeys =
    input.domainOperation === "intelligence.competitor.create"
      ? ["domainOperation", "protocol", "requestDigest"]
      : [
          "domainOperation",
          "expectedResourceVersion",
          "protocol",
          "requestDigest",
          "resourceId",
        ];
  if (
    Object.keys(value).sort().join("\0") !== expectedKeys.join("\0") ||
    canonicalJson(value) !== input.canonicalIntent ||
    value.protocol !== "intelligence-pilot-owner-v1" ||
    value.domainOperation !== input.domainOperation ||
    typeof value.requestDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(value.requestDigest)
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Intelligence owner request intent is invalid.",
    );
  if (input.domainOperation === "intelligence.competitor.create")
    return Object.freeze({
      protocol: "intelligence-pilot-owner-v1",
      domainOperation: input.domainOperation,
      requestDigest: value.requestDigest,
    });
  if (
    typeof value.resourceId !== "string" ||
    !isCanonicalUuidFirstOwner(value.resourceId) ||
    typeof value.expectedResourceVersion !== "number" ||
    !Number.isInteger(value.expectedResourceVersion) ||
    value.expectedResourceVersion < 1 ||
    value.expectedResourceVersion >= 2_147_483_647
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Intelligence archive intent is invalid.",
    );
  return Object.freeze({
    protocol: "intelligence-pilot-owner-v1",
    domainOperation: input.domainOperation,
    requestDigest: value.requestDigest,
    resourceId: value.resourceId,
    expectedResourceVersion: value.expectedResourceVersion,
  });
}

function isCanonicalUuidFirstOwner(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
    value,
  );
}

function assertFirstOwnerScope(
  scope: FirstOwnerScope,
  tx: AppTx,
  current: WorkspaceContext,
): void {
  if (
    !scope.active ||
    tx !== scope.tx ||
    current.workspaceId !== scope.current.workspaceId ||
    current.actor.userId !== scope.current.actor.userId ||
    current.role !== "owner" ||
    scope.current.role !== "owner"
  )
    throw new PilotPersistenceError(
      "PILOT_VERIFIER_UNBOUND",
      "FirstOwner proof scope is no longer live.",
    );
}

function assertPreparedFirstOwner(
  scope: FirstOwnerScope,
  tx: AppTx,
  current: WorkspaceContext,
  prepared: PilotPreparedOwnerCapacity,
): FirstOwnerPreparedRecord {
  assertFirstOwnerScope(scope, tx, current);
  const record =
    prepared && typeof prepared === "object"
      ? firstOwnerPrepared.get(prepared)
      : undefined;
  if (!record || record.scope !== scope || record.consumed)
    throw new PilotPersistenceError(
      "PILOT_VERIFIER_UNBOUND",
      "FirstOwner preparation is not valid in this transaction.",
    );
  return record;
}

function assertFirstOwnerCapacityReady(
  row:
    | {
        totals_state: string;
        used: bigint | null;
        held: bigint | null;
        meter_limit: bigint;
        version: bigint;
      }
    | undefined,
): asserts row is {
  totals_state: "verified";
  used: bigint;
  held: bigint;
  meter_limit: bigint;
  version: bigint;
} {
  if (
    !row ||
    row.totals_state !== "verified" ||
    row.used === null ||
    row.held === null ||
    row.used < BigInt(0) ||
    row.held < BigInt(0)
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Competitor pilot capacity is unavailable.",
    );
}

async function validateFirstOwnerAuthority(
  tx: AppTx,
  current: WorkspaceContext,
): Promise<GrantRow> {
  if (current.role !== "owner")
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  const actual = await requireWorkspaceInTransaction(
    tx,
    current.actor,
    current.workspaceId,
    "owner",
  );
  if (
    actual.actor.userId !== current.actor.userId ||
    actual.workspaceId !== current.workspaceId ||
    actual.role !== "owner"
  )
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, actual.workspaceId, true);
  if (!grant || grant.state !== "active")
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
  return grant;
}

/** Fixed same-AppTx authority used only by the Billing runtime adapter. */
export async function withPilotFirstOwnerCapacityInTransaction<T>(
  tx: AppTx,
  current: WorkspaceContext,
  run: (ports: PilotFirstOwnerCapacityPorts) => Promise<T>,
): Promise<T> {
  const scope: FirstOwnerScope = { tx, current, active: true };
  const ports: PilotFirstOwnerCapacityPorts = {
    prepareOwnerCapacityInTransaction: async (
      actualTx: AppTx,
      actualCurrent: WorkspaceContext,
      input: PilotOwnerPreparationInput,
    ) => {
      assertFirstOwnerScope(scope, actualTx, actualCurrent);
      const intent = parseFirstOwnerIntent(input);
      const grant = await validateFirstOwnerAuthority(actualTx, actualCurrent);
      const [usage] = rows<{
        totals_state: string;
        used: bigint | null;
        held: bigint | null;
        meter_limit: bigint;
        version: bigint;
      }>(
        await actualTx.execute(sql`
          SELECT totals_state,used,held,meter_limit,version
          FROM billing_pilot_usage
          WHERE workspace_id=${actualCurrent.workspaceId}::uuid
            AND grant_id=${grant.id}::uuid
            AND meter='intelligence.competitors'
          FOR UPDATE
        `),
      );
      assertFirstOwnerCapacityReady(usage);
      const op = intent.domainOperation;
      const requestIntentHash = createHash("sha256")
        .update(input.canonicalIntent, "utf8")
        .digest("hex");
      const [binding] = rows<{
        id: string;
        state: string;
        request_digest: string | null;
        resource_id: string | null;
        allocation_id: string | null;
        generation: bigint | null;
        effect_id: string | null;
        grant_id: string;
        audit_id: string;
      }>(
        await actualTx.execute(sql`
          SELECT id,state,request_digest,resource_id,allocation_id,generation,effect_id,grant_id,audit_id
          FROM billing_pilot_capacity_request_bindings
          WHERE workspace_id=${actualCurrent.workspaceId}::uuid
            AND actor_id=${actualCurrent.actor.userId}::uuid
            AND domain_operation=${op}
            AND request_key=${input.requestKey}
          FOR UPDATE
        `),
      );
      if (binding) {
        if (binding.state === "scrubbed")
          return { state: "blocked", reason: "scrubbed" } as const;
        if (
          binding.state !== "committed" ||
          binding.request_digest !== intent.requestDigest ||
          binding.grant_id !== grant.id ||
          !binding.resource_id ||
          !binding.allocation_id ||
          !binding.generation ||
          !binding.effect_id
        )
          return { state: "conflict", reason: "digest_mismatch" } as const;
        const expectedPermanentEffect = op.endsWith(".create")
          ? "create"
          : "archive";
        const expectedPermanentAction =
          expectedPermanentEffect === "create"
            ? "intelligence.competitor.created"
            : "intelligence.competitor.archived";
        const [immutableProof] = rows<{ resource_id: string }>(
          await actualTx.execute(sql`
            SELECT a.resource_id
            FROM billing_pilot_capacity_effects e
            JOIN billing_pilot_resource_allocations a
              ON a.id=e.allocation_id AND a.workspace_id=e.workspace_id AND a.grant_id=e.grant_id
            JOIN billing_pilot_allocation_generations g
              ON g.allocation_id=e.allocation_id AND g.generation=e.generation
                AND g.workspace_id=e.workspace_id AND g.grant_id=e.grant_id AND g.meter=e.meter
            JOIN identity_audit_events audit ON audit.id=e.audit_id
            WHERE e.id=${binding.effect_id}::uuid
              AND e.allocation_id=${binding.allocation_id}::uuid
              AND e.generation=${binding.generation}
              AND e.workspace_id=${actualCurrent.workspaceId}::uuid
              AND e.grant_id=${grant.id}::uuid
              AND e.meter='intelligence.competitors'
              AND e.actor_id=${actualCurrent.actor.userId}::uuid
              AND e.domain_operation=${op}
              AND e.request_key=${input.requestKey}
              AND e.request_digest=${intent.requestDigest}
              AND e.intent_hash=${requestIntentHash}
              AND e.effect=${expectedPermanentEffect}
              AND e.after_state=${expectedPermanentEffect === "create" ? "used" : "released"}
              AND e.audit_id=${binding.audit_id}::uuid
              AND a.resource_id=${binding.resource_id}::uuid
              AND a.current_generation=e.generation
              AND audit.workspace_id=e.workspace_id
              AND audit.actor_user_id=e.actor_id AND audit.actor_kind='user'
              AND audit.action=${expectedPermanentAction}
              AND audit.target_type='competitor' AND audit.target_id=a.resource_id::text
            LIMIT 1
          `),
        );
        if (!immutableProof)
          throw new PilotPersistenceError(
            "PILOT_BASELINE_UNAVAILABLE",
            "Permanent competitor replay lineage is unavailable.",
          );
        const [resource] = rows<{
          id: string;
          version: number;
          archived_at: Date | null;
        }>(
          await actualTx.execute(sql`
            SELECT id,version,archived_at FROM intelligence_competitors
            WHERE workspace_id=${actualCurrent.workspaceId}::uuid
              AND id=${binding.resource_id}::uuid
            FOR UPDATE
          `),
        );
        if (!resource)
          throw new PilotPersistenceError(
            "PILOT_BASELINE_UNAVAILABLE",
            "Permanent competitor replay evidence is unavailable.",
          );
        return {
          state: "replay",
          bindingId: binding.id,
          resourceId: binding.resource_id,
          currentResourceVersion: resource.version,
          active: resource.archived_at === null,
        } as const;
      }
      const operation = op.replace(
        "intelligence.",
        "",
      ) as PilotIntelligenceReceiptReference["operation"];
      const legacy = await readIntelligencePilotOwnerReceiptInTransaction(
        actualTx,
        actualCurrent,
        {
          workspaceId: actualCurrent.workspaceId,
          actorId: actualCurrent.actor.userId,
          operation,
          key: input.requestKey,
        },
      );
      if (legacy?.state === "scrubbed") {
        const bindingId = randomUUID();
        const auditId = await appendAuditReturningId(actualTx, {
          workspaceId: actualCurrent.workspaceId as never,
          actorUserId: actualCurrent.actor.userId as never,
          actorKind: "user",
          action: "billing.pilot.request_blocked",
          targetType: "pilot_request",
          targetId: bindingId,
          metadata: { reason: "scrubbed" },
        });
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_capacity_request_bindings
            (id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,audit_id,scrubbed_at)
          VALUES
            (${bindingId}::uuid,${actualCurrent.workspaceId}::uuid,${actualCurrent.actor.userId}::uuid,${op},${input.requestKey},NULL,'scrubbed',${grant.id}::uuid,${auditId}::uuid,now())
        `);
        return { state: "blocked", reason: "scrubbed" } as const;
      }
      if (legacy)
        throw new PilotPersistenceError(
          "PILOT_BASELINE_UNAVAILABLE",
          "Legacy competitor request requires reconciliation.",
        );
      const available = usage.meter_limit - usage.used - usage.held;
      if (op === "intelligence.competitor.create") {
        if (available < BigInt(1))
          return { state: "blocked", reason: "capacity_exhausted" } as const;
        const resourceId = randomUUID();
        const allocationId = randomUUID();
        const operationId = randomUUID();
        const reservationId = randomUUID();
        const allocationGeneration = BigInt(1);
        const intentHash = requestIntentHash;
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_reservations
            (id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash,state)
          VALUES
            (${reservationId}::uuid,${grant.id}::uuid,${actualCurrent.workspaceId}::uuid,'intelligence',${operationId}::uuid,${resourceId},${input.requestKey},${JSON.stringify(intent)}::jsonb,${intentHash},${grant.policy_hash},'held')
        `);
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_reservation_lines
            (reservation_id,workspace_id,meter,requested,committed,held,released)
          VALUES
            (${reservationId}::uuid,${actualCurrent.workspaceId}::uuid,'intelligence.competitors',1,0,1,0)
        `);
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_resource_allocations
            (id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version)
          VALUES
            (${allocationId}::uuid,${actualCurrent.workspaceId}::uuid,${grant.id}::uuid,'intelligence.competitors','intelligence','competitor',${resourceId}::uuid,1,1)
        `);
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_allocation_generations
            (allocation_id,generation,workspace_id,grant_id,meter,backing,reservation_id,birth_operation_id,state,quantity,row_version)
          VALUES
            (${allocationId}::uuid,1,${actualCurrent.workspaceId}::uuid,${grant.id}::uuid,'intelligence.competitors','pilot_reservation',${reservationId}::uuid,${operationId}::uuid,'held',1,1)
        `);
        // Transactions can reach the owner lock out of start order. Keep the
        // usage projection monotonic across reserve, capture and archive.
        const changed = rows<{ version: bigint }>(
          await actualTx.execute(sql`
            UPDATE billing_pilot_usage SET held=held+1,known_held_lower_bound=known_held_lower_bound+1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
            WHERE grant_id=${grant.id}::uuid AND workspace_id=${actualCurrent.workspaceId}::uuid
              AND meter='intelligence.competitors' AND version=${usage.version}
              AND totals_state='verified' AND used+held< meter_limit
            RETURNING version
          `),
        );
        if (changed.length !== 1)
          throw new PilotPersistenceError(
            "PILOT_POLICY_MISMATCH",
            "Competitor capacity changed while reserving the resource.",
          );
        const view: PilotPreparedOwnerCapacityView = Object.freeze({
          domainOperation: op,
          requestKey: input.requestKey,
          requestDigest: intent.requestDigest,
          grantId: grant.id,
          allocationId,
          lifecycleGeneration: "1",
          resourceId,
          operationId,
          reservationId,
          openingManifestId: null,
          openingEntryOrdinal: null,
          backing: "pilot_reservation",
        });
        const prepared = Object.freeze({}) as PilotPreparedOwnerCapacity;
        firstOwnerPrepared.set(prepared, {
          scope,
          view,
          intent,
          intentHash,
          usageVersion: usage.version,
          consumed: false,
        });
        return { state: "prepared", prepared } as const;
      }
      if (!intent.resourceId || !intent.expectedResourceVersion)
        throw new PilotPersistenceError(
          "PILOT_POLICY_MISMATCH",
          "Competitor archive intent is incomplete.",
        );
      const [resource] = rows<{
        id: string;
        version: number;
        archived_at: Date | null;
      }>(
        await actualTx.execute(sql`
          SELECT id,version,archived_at FROM intelligence_competitors
          WHERE workspace_id=${actualCurrent.workspaceId}::uuid
            AND id=${intent.resourceId}::uuid
          FOR UPDATE
        `),
      );
      if (!resource || resource.archived_at)
        throw new IdentityError("NOT_FOUND", "Competitor not found.");
      if (resource.version !== intent.expectedResourceVersion)
        throw conflict("Competitor version conflict.");
      const [allocation] = rows<{
        id: string;
        current_generation: bigint;
        row_version: bigint;
      }>(
        await actualTx.execute(sql`
          SELECT id,current_generation,row_version FROM billing_pilot_resource_allocations
          WHERE workspace_id=${actualCurrent.workspaceId}::uuid
            AND grant_id=${grant.id}::uuid AND meter='intelligence.competitors'
            AND producer='intelligence' AND resource_kind='competitor'
            AND resource_id=${intent.resourceId}::uuid
          FOR UPDATE
        `),
      );
      let allocationId: string;
      let generation = BigInt(1);
      let operationId: string;
      let reservationId: string | null = null;
      let openingManifestId: string | null = null;
      let openingEntryOrdinal: number | null = null;
      let backing: PilotPreparedOwnerCapacityView["backing"];
      if (allocation) {
        allocationId = allocation.id;
        generation = allocation.current_generation;
        const [generationRow] = rows<{
          state: string;
          backing: string;
          reservation_id: string | null;
          opening_header_id: string | null;
          opening_entry_ordinal: number | null;
          birth_operation_id: string;
          current_effect_id: string | null;
        }>(
          await actualTx.execute(sql`
            SELECT state,backing,reservation_id,opening_header_id,opening_entry_ordinal,birth_operation_id,current_effect_id
            FROM billing_pilot_allocation_generations
            WHERE allocation_id=${allocationId}::uuid AND generation=${generation}
              AND workspace_id=${actualCurrent.workspaceId}::uuid AND grant_id=${grant.id}::uuid
              AND meter='intelligence.competitors'
            FOR UPDATE
          `),
        );
        if (!generationRow || generationRow.state !== "used")
          throw conflict("Competitor capacity was already released.");
        reservationId = generationRow.reservation_id;
        openingManifestId = generationRow.opening_header_id;
        openingEntryOrdinal = generationRow.opening_entry_ordinal;
        operationId = randomUUID();
        backing =
          generationRow.backing as PilotPreparedOwnerCapacityView["backing"];
        if (generationRow.backing === "pilot_reservation") {
          const [createEffect] = rows<{
            effect: string;
            after_state: string;
            current_resource_version: bigint;
          }>(
            await actualTx.execute(sql`
              SELECT e.effect,e.after_state,e.current_resource_version
              FROM billing_pilot_capacity_effects e
              JOIN billing_pilot_capacity_request_bindings b
                ON b.effect_id=e.id AND b.allocation_id=e.allocation_id
                  AND b.generation=e.generation AND b.workspace_id=e.workspace_id AND b.grant_id=e.grant_id
              WHERE e.id=${generationRow.current_effect_id}::uuid
                AND e.allocation_id=${allocationId}::uuid AND e.generation=${generation}
                AND e.workspace_id=${actualCurrent.workspaceId}::uuid AND e.grant_id=${grant.id}::uuid
                AND e.meter='intelligence.competitors'
                AND e.domain_operation='intelligence.competitor.create'
                AND e.effect='create' AND e.after_state='used'
                AND b.domain_operation='intelligence.competitor.create'
                AND b.actor_id=e.actor_id
                AND b.request_digest=e.request_digest AND b.operation_id=e.operation_id
                AND b.resource_id=${intent.resourceId}::uuid AND b.state='committed'
              LIMIT 1
            `),
          );
          if (
            !createEffect ||
            createEffect.effect !== "create" ||
            createEffect.after_state !== "used" ||
            createEffect.current_resource_version > BigInt(resource.version)
          )
            throw new PilotPersistenceError(
              "PILOT_BASELINE_UNAVAILABLE",
              "Competitor allocation lineage is unavailable.",
            );
        }
      } else {
        const [entry] = rows<{
          header_id: string;
          entry_ordinal: number;
          source_version: string;
          classification: string;
          quantity: bigint;
          backing_provenance: Record<string, unknown>;
        }>(
          await actualTx.execute(sql`
            SELECT e.header_id,e.entry_ordinal,e.source_version,e.classification,e.quantity,e.backing_provenance
            FROM billing_pilot_opening_entries e
            WHERE e.header_id=(SELECT opening_header_id FROM billing_pilot_usage WHERE grant_id=${grant.id}::uuid AND meter='intelligence.competitors')
              AND e.workspace_id=${actualCurrent.workspaceId}::uuid AND e.grant_id=${grant.id}::uuid
              AND e.meter='intelligence.competitors' AND e.source_kind='intelligence_competitor'
              AND e.resource_kind='competitor' AND e.resource_id=${intent.resourceId}::uuid
              AND e.classification='used' AND e.quantity=1
              AND e.backing_provenance->>'kind'='precutover_inventory'
            FOR UPDATE
          `),
        );
        if (!entry)
          throw new PilotPersistenceError(
            "PILOT_BASELINE_UNAVAILABLE",
            "Competitor has no proven opening capacity.",
          );
        allocationId = randomUUID();
        operationId = randomUUID();
        openingManifestId = entry.header_id;
        openingEntryOrdinal = entry.entry_ordinal;
        backing = "opening_capacity";
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_resource_allocations
            (id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version)
          VALUES
            (${allocationId}::uuid,${actualCurrent.workspaceId}::uuid,${grant.id}::uuid,'intelligence.competitors','intelligence','competitor',${intent.resourceId}::uuid,1,1)
        `);
        await actualTx.execute(sql`
          INSERT INTO billing_pilot_allocation_generations
            (allocation_id,generation,workspace_id,grant_id,meter,backing,opening_header_id,opening_entry_ordinal,birth_operation_id,state,quantity,row_version)
          VALUES
            (${allocationId}::uuid,1,${actualCurrent.workspaceId}::uuid,${grant.id}::uuid,'intelligence.competitors','opening_capacity',${entry.header_id}::uuid,${entry.entry_ordinal},${entry.header_id}::uuid,'used',1,1)
        `);
      }
      const intentHash = requestIntentHash;
      const view: PilotPreparedOwnerCapacityView = Object.freeze({
        domainOperation: op,
        requestKey: input.requestKey,
        requestDigest: intent.requestDigest,
        grantId: grant.id,
        allocationId,
        lifecycleGeneration: generation.toString(),
        resourceId: intent.resourceId,
        operationId,
        reservationId,
        openingManifestId,
        openingEntryOrdinal,
        backing,
      });
      const prepared = Object.freeze({}) as PilotPreparedOwnerCapacity;
      firstOwnerPrepared.set(prepared, {
        scope,
        view,
        intent,
        intentHash,
        usageVersion: usage.version,
        consumed: false,
      });
      return { state: "prepared", prepared } as const;
    },
    inspectPreparedOwnerCapacityInTransaction: (
      actualTx: AppTx,
      actualCurrent: WorkspaceContext,
      prepared: PilotPreparedOwnerCapacity,
    ) => {
      const record = assertPreparedFirstOwner(
        scope,
        actualTx,
        actualCurrent,
        prepared,
      );
      return Object.freeze({ ...record.view });
    },
    verifyPreparedOwnerCapacityInTransaction: async (
      actualTx: AppTx,
      actualCurrent: WorkspaceContext,
      prepared: PilotPreparedOwnerCapacity,
      evidence: PilotIntelligenceCapacityEvidence,
      actualAuditId: string,
    ) => {
      const record = assertPreparedFirstOwner(
        scope,
        actualTx,
        actualCurrent,
        prepared,
      );
      if (!isCanonicalUuidFirstOwner(actualAuditId))
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Competitor audit proof is invalid.",
        );
      const actualEvidence =
        await readIntelligencePilotCapacityEvidenceInTransaction(
          actualTx,
          actualCurrent,
          record.view,
        );
      if (canonicalJson(actualEvidence) !== canonicalJson(evidence))
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Competitor evidence changed during verification.",
        );
      const expectedVersion =
        record.intent.domainOperation === "intelligence.competitor.create"
          ? 1
          : record.intent.expectedResourceVersion! + 1;
      const expectedActive =
        record.intent.domainOperation === "intelligence.competitor.create";
      const expectedAction = expectedActive
        ? "intelligence.competitor.created"
        : "intelligence.competitor.archived";
      if (
        evidence.resourceId !== record.view.resourceId ||
        evidence.currentResourceVersion !== expectedVersion ||
        evidence.active !== expectedActive ||
        evidence.domainReceiptId !==
          encodePilotIntelligenceReceiptReference({
            workspaceId: actualCurrent.workspaceId,
            actorId: actualCurrent.actor.userId,
            operation: record.view.domainOperation.replace(
              "intelligence.",
              "",
            ) as PilotIntelligenceReceiptReference["operation"],
            key: record.view.requestKey,
          })
      )
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Competitor receipt does not prove the prepared transition.",
        );
      const [audit] = rows<{
        id: string;
        actor_user_id: string;
        actor_kind: string;
        action: string;
        target_type: string;
        target_id: string;
        metadata: Record<string, unknown>;
      }>(
        await actualTx.execute(sql`
          SELECT id,actor_user_id,actor_kind,action,target_type,target_id,metadata FROM identity_audit_events
          WHERE id=${actualAuditId}::uuid
            AND workspace_id=${actualCurrent.workspaceId}::uuid
        `),
      );
      if (
        !audit ||
        audit.actor_user_id !== actualCurrent.actor.userId ||
        audit.actor_kind !== "user" ||
        audit.action !== expectedAction ||
        audit.target_type !== "competitor" ||
        audit.target_id !== record.view.resourceId ||
        canonicalJson(audit.metadata) !==
          canonicalJson({ outcome: expectedActive ? "created" : "archived" })
      ) {
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Competitor audit does not prove the prepared transition.",
        );
      }
      const proof = Object.freeze({}) as PilotSealedOwnerCapacityProof;
      firstOwnerProofs.set(proof, {
        scope,
        prepared,
        actualAuditId,
        consumed: false,
      });
      return proof;
    },
    commitPilotOwnerCapacityInTransaction: async (
      actualTx: AppTx,
      actualCurrent: WorkspaceContext,
      prepared: PilotPreparedOwnerCapacity,
      proof: PilotSealedOwnerCapacityProof,
    ) => {
      const record = assertPreparedFirstOwner(
        scope,
        actualTx,
        actualCurrent,
        prepared,
      );
      const proofRecord = firstOwnerProofs.get(proof as object);
      if (
        !proofRecord ||
        proofRecord.scope !== scope ||
        proofRecord.prepared !== prepared ||
        proofRecord.consumed
      )
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "FirstOwner proof has already been consumed or is mismatched.",
        );
      if (record.intent.domainOperation !== "intelligence.competitor.create")
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Create proof is bound to another lifecycle operation.",
        );
      await settleFirstOwnerEffect(
        actualTx,
        actualCurrent,
        record,
        proofRecord.actualAuditId,
        "create",
      );
      firstOwnerPrepared.set(prepared as object, { ...record, consumed: true });
      firstOwnerProofs.set(proof as object, { ...proofRecord, consumed: true });
      return { state: "captured" } as const;
    },
    releasePilotOwnerCapacityInTransaction: async (
      actualTx: AppTx,
      actualCurrent: WorkspaceContext,
      prepared: PilotPreparedOwnerCapacity,
      proof: PilotSealedOwnerCapacityProof,
    ) => {
      const record = assertPreparedFirstOwner(
        scope,
        actualTx,
        actualCurrent,
        prepared,
      );
      const proofRecord = firstOwnerProofs.get(proof as object);
      if (
        !proofRecord ||
        proofRecord.scope !== scope ||
        proofRecord.prepared !== prepared ||
        proofRecord.consumed
      )
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "FirstOwner proof has already been consumed or is mismatched.",
        );
      if (record.intent.domainOperation !== "intelligence.competitor.archive")
        throw new PilotPersistenceError(
          "PILOT_VERIFIER_UNBOUND",
          "Archive proof is bound to another lifecycle operation.",
        );
      await settleFirstOwnerEffect(
        actualTx,
        actualCurrent,
        record,
        proofRecord.actualAuditId,
        "archive",
      );
      firstOwnerPrepared.set(prepared as object, { ...record, consumed: true });
      firstOwnerProofs.set(proof as object, { ...proofRecord, consumed: true });
      return { state: "released" } as const;
    },
  };
  Object.freeze(ports);
  try {
    return await run(ports);
  } finally {
    scope.active = false;
  }
}

async function settleFirstOwnerEffect(
  tx: AppTx,
  current: WorkspaceContext,
  record: FirstOwnerPreparedRecord,
  auditId: string,
  effect: "create" | "archive",
): Promise<void> {
  const view = record.view;
  const intent = record.intent;
  const resourceVersion =
    effect === "create" ? 1 : intent.expectedResourceVersion! + 1;
  const previousVersion =
    effect === "create" ? null : intent.expectedResourceVersion!;
  const beforeState = effect === "create" ? "held" : "used";
  const afterState = effect === "create" ? "used" : "released";
  const effectId = randomUUID();
  const evidenceRevision = `${view.domainOperation}:${createHash("sha256")
    .update(
      encodePilotIntelligenceReceiptReference({
        workspaceId: current.workspaceId,
        actorId: current.actor.userId,
        operation: view.domainOperation.replace(
          "intelligence.",
          "",
        ) as PilotIntelligenceReceiptReference["operation"],
        key: view.requestKey,
      }),
    )
    .digest("hex")}`;
  const [hashRow] = rows<{ result_hash: string }>(
    await tx.execute(sql`
      SELECT encode(digest(jsonb_build_object(
        'workspaceId',${current.workspaceId}::uuid,'grantId',${view.grantId}::uuid,
        'allocationId',${view.allocationId}::uuid,'generation',${BigInt(view.lifecycleGeneration)}::bigint,
        'meter','intelligence.competitors','producer','intelligence','resourceKind','competitor',
        'resourceId',${view.resourceId}::uuid,'backing',${view.backing}::text,
        'openingHeaderId',${view.openingManifestId}::uuid,'openingEntryOrdinal',${view.openingEntryOrdinal}::integer,
        'reservationId',${view.reservationId}::uuid,'operationId',${view.operationId}::uuid,
        'actorId',${current.actor.userId}::uuid,'domainOperation',${view.domainOperation}::text,
        'requestKey',${view.requestKey}::text,'requestDigest',${intent.requestDigest}::text,'intentHash',${record.intentHash}::text,
        'effect',${effect}::text,'previousResourceVersion',${previousVersion}::integer,'currentResourceVersion',${resourceVersion}::integer,
        'beforeState',${beforeState}::text,'afterState',${afterState}::text,'units',1,
        'auditId',${auditId}::uuid,'evidenceRevision',${evidenceRevision}::text
      )::text,'sha256'),'hex') AS result_hash
    `),
  );
  if (!hashRow) throw new Error("pilot_capacity_effect_hash_unavailable");
  await tx.execute(sql`
    INSERT INTO billing_pilot_capacity_effects
      (id,workspace_id,grant_id,allocation_id,generation,meter,producer,operation_id,actor_id,domain_operation,request_key,request_digest,intent_hash,effect,previous_resource_version,current_resource_version,before_state,after_state,units,audit_id,evidence_revision,result_hash)
    VALUES
      (${effectId}::uuid,${current.workspaceId}::uuid,${view.grantId}::uuid,${view.allocationId}::uuid,${BigInt(view.lifecycleGeneration)},'intelligence.competitors','intelligence',${view.operationId}::uuid,${current.actor.userId}::uuid,${view.domainOperation},${view.requestKey},${intent.requestDigest},${record.intentHash},${effect},${previousVersion},${resourceVersion},${beforeState},${afterState},1,${auditId}::uuid,${evidenceRevision},${hashRow.result_hash})
  `);
  await tx.execute(sql`
    INSERT INTO billing_pilot_capacity_request_bindings
      (id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id)
    VALUES
      (${randomUUID()}::uuid,${current.workspaceId}::uuid,${current.actor.userId}::uuid,${view.domainOperation},${view.requestKey},${intent.requestDigest},'committed',${view.grantId}::uuid,${view.allocationId}::uuid,${BigInt(view.lifecycleGeneration)},${view.resourceId}::uuid,${view.operationId}::uuid,${effectId}::uuid,${auditId}::uuid)
  `);
  await tx.execute(sql`
    UPDATE billing_pilot_allocation_generations
    SET state=${afterState},current_effect_id=${effectId}::uuid,row_version=row_version+1
    WHERE allocation_id=${view.allocationId}::uuid AND generation=${BigInt(view.lifecycleGeneration)}
      AND workspace_id=${current.workspaceId}::uuid AND grant_id=${view.grantId}::uuid
      AND meter='intelligence.competitors' AND state=${beforeState}
  `);
  if (effect === "create") {
    await tx.execute(sql`
      UPDATE billing_pilot_reservation_lines
      SET committed=1,held=0,version=version+1,producer_version=1,evidence_revision=${evidenceRevision},result_hash=${hashRow.result_hash},resource_id=${view.resourceId},evidence_id=${view.resourceId}
      WHERE reservation_id=${view.reservationId}::uuid AND workspace_id=${current.workspaceId}::uuid AND meter='intelligence.competitors' AND held=1 AND committed=0
    `);
    await tx.execute(sql`
      UPDATE billing_pilot_reservations SET state='captured',version=version+1,updated_at=now()
      WHERE id=${view.reservationId}::uuid AND workspace_id=${current.workspaceId}::uuid AND grant_id=${view.grantId}::uuid AND state='held'
    `);
    const updated = rows<{ version: bigint }>(
      await tx.execute(sql`
        UPDATE billing_pilot_usage SET used=used+1,held=held-1,known_used_lower_bound=known_used_lower_bound+1,known_held_lower_bound=known_held_lower_bound-1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
        WHERE grant_id=${view.grantId}::uuid AND workspace_id=${current.workspaceId}::uuid
          AND meter='intelligence.competitors' AND totals_state='verified' AND held>=1
          AND version=${BigInt(record.usageVersion) + BigInt(1)}
        RETURNING version
      `),
    );
    if (updated.length !== 1)
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Competitor capacity projection changed during capture.",
      );
  } else {
    if (view.reservationId) {
      await tx.execute(sql`
        UPDATE billing_pilot_reservation_lines
        SET committed=0,released=1,version=version+1
        WHERE reservation_id=${view.reservationId}::uuid AND workspace_id=${current.workspaceId}::uuid AND meter='intelligence.competitors' AND committed=1
      `);
      await tx.execute(sql`
        UPDATE billing_pilot_reservations SET state='released',version=version+1,updated_at=now()
        WHERE id=${view.reservationId}::uuid AND workspace_id=${current.workspaceId}::uuid AND grant_id=${view.grantId}::uuid AND state='captured'
      `);
    }
    const updated = rows<{ version: bigint }>(
      await tx.execute(sql`
        UPDATE billing_pilot_usage SET used=used-1,known_used_lower_bound=known_used_lower_bound-1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
        WHERE grant_id=${view.grantId}::uuid AND workspace_id=${current.workspaceId}::uuid
          AND meter='intelligence.competitors' AND totals_state='verified' AND used>=1
          AND version=${record.usageVersion}
        RETURNING version
      `),
    );
    if (updated.length !== 1)
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Competitor capacity projection changed during release.",
      );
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

type PilotCompetitorRecoveryEntry = PilotOpeningEntry & {
  readonly resource: Readonly<{ kind: "competitor"; id: string }>;
  readonly classification: "used" | "released";
  readonly quantity: "1";
};
type PilotCompetitorRecoveryScan = Readonly<{
  permit: PilotCompetitorRecoveryPermit;
  entries: readonly PilotCompetitorRecoveryEntry[];
  activeCount: string;
  archivedCount: string;
  entryHash: string;
  sourceSummaryHash: string;
  inventoryHash: string;
  firstSourceId: string | null;
  lastSourceId: string | null;
}>;
type PilotCompetitorRecoveryPermitBinding = Readonly<{
  tx: AppTx;
  permit: PilotCompetitorRecoveryPermit;
  deadline: number;
}>;
const competitorRecoveryPermitBindings = new WeakMap<
  object,
  PilotCompetitorRecoveryPermitBinding
>();

/** Internal source boundary. The permit is live only in its exact caller transaction. */
export function assertPilotCompetitorRecoveryPermit(
  tx: AppTx,
  permit: PilotCompetitorRecoveryPermit,
  expected: Readonly<{
    collectorId: PilotCompetitorRecoveryPermit["collectorId"];
    collectorSourceHash: string;
  }>,
): void {
  const binding =
    permit && typeof permit === "object"
      ? competitorRecoveryPermitBindings.get(permit)
      : undefined;
  if (
    !binding ||
    binding.tx !== tx ||
    binding.permit !== permit ||
    permit.protocol !== "mvp-current-competitor-v1" ||
    permit.collectorId !== expected.collectorId ||
    permit.collectorSourceHash !== expected.collectorSourceHash ||
    permit.meter !== "intelligence.competitors" ||
    !isCanonicalUuid(permit.workspaceId) ||
    !isCanonicalUuid(permit.grantId) ||
    !isCanonicalUuid(permit.headerId) ||
    !isCanonicalUuid(permit.operationId) ||
    !isSha256(permit.collectorSourceHash)
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "Competitor recovery permit is not bound to this transaction and source.",
    );
}

function issuePilotCompetitorRecoveryPermit(input: {
  tx: AppTx;
  workspaceId: string;
  grantId: string;
  headerId: string;
  headerSequence: string;
  cutoverAt: Date;
  observedAt: Date;
  operationId: string;
  source: PilotCompetitorRecoverySource;
}): PilotCompetitorRecoveryPermit {
  if (
    input.source.id !== "intelligence.competitors.current.v1" ||
    !isSha256(input.source.sourceHash)
  )
    throw new PilotOpeningScanError("missing_source_binding");
  const permit = Object.freeze({
    protocol: "mvp-current-competitor-v1" as const,
    scanRunId: randomUUID(),
    workspaceId: input.workspaceId,
    grantId: input.grantId,
    headerId: input.headerId,
    headerSequence: input.headerSequence,
    cutoverAt: input.cutoverAt.toISOString(),
    observedAt: input.observedAt.toISOString(),
    operationId: input.operationId,
    collectorId: input.source.id,
    collectorSourceHash: input.source.sourceHash,
    meter: "intelligence.competitors" as const,
    pageSize: 200 as const,
    maximumEntries: 10_000 as const,
  }) as PilotCompetitorRecoveryPermit;
  competitorRecoveryPermitBindings.set(permit, {
    tx: input.tx,
    permit,
    deadline: performance.now() + 10_000,
  });
  return permit;
}

async function scanPilotCurrentCompetitorsInTransaction(input: {
  tx: AppTx;
  workspaceId: string;
  grantId: string;
  headerId: string;
  headerSequence: string;
  cutoverAt: Date;
  observedAt: Date;
  operationId: string;
  source: PilotCompetitorRecoverySource;
}): Promise<PilotCompetitorRecoveryScan> {
  const { tx } = input;
  const permit = issuePilotCompetitorRecoveryPermit(input);
  try {
    assertPilotCompetitorRecoveryPermit(tx, permit, {
      collectorId: input.source.id,
      collectorSourceHash: input.source.sourceHash,
    });
    const [timeoutRow] = rows<{ statement_timeout: string }>(
      await tx.execute(
        sql`SELECT current_setting('statement_timeout') AS statement_timeout`,
      ),
    );
    const baseStatementTimeout = timeoutRow?.statement_timeout;
    if (typeof baseStatementTimeout !== "string")
      throw new PilotOpeningScanError("missing_measurement");
    const existingTimeoutMs = parsePostgresTimeoutMs(baseStatementTimeout);
    const binding = competitorRecoveryPermitBindings.get(permit);
    if (!binding) throw new PilotOpeningScanError("missing_source_binding");
    const entries: PilotCompetitorRecoveryEntry[] = [];
    const seen = new Set<string>();
    let activeCount = 0;
    let archivedCount = 0;
    let firstSourceId: string | null = null;
    let lastSourceId: string | null = null;
    let afterSourceId: string | null = null;

    while (true) {
      const remaining = binding.deadline - performance.now();
      if (remaining <= 0)
        throw new PilotOpeningScanError("missing_measurement");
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
      let page: PilotCompetitorRecoveryPage;
      try {
        page = freezeDeep(
          structuredClone(
            await input.source.readPageInTransaction(
              tx,
              permit,
              afterSourceId,
              200,
            ),
          ),
        );
      } finally {
        await tx.execute(
          sql`SELECT set_config('statement_timeout', ${baseStatementTimeout}, true)`,
        );
      }
      if (performance.now() > binding.deadline)
        throw new PilotOpeningScanError("missing_measurement");
      if (
        !page ||
        typeof page !== "object" ||
        !Array.isArray(page.entries) ||
        typeof page.sourceExhausted !== "boolean" ||
        page.entries.length > 200
      )
        throw new PilotOpeningScanError("ambiguous_backing");
      let priorId = afterSourceId;
      for (const observation of page.entries) {
        if (
          !observation ||
          !isCanonicalUuid(observation.sourceId) ||
          (priorId !== null && observation.sourceId <= priorId) ||
          seen.has(observation.sourceId) ||
          !/^[1-9][0-9]{0,15}$/.test(observation.sourceVersion) ||
          !isSha256(observation.sourceFingerprint) ||
          (observation.classification !== "used" &&
            observation.classification !== "released") ||
          observation.quantity !== "1"
        )
          throw new PilotOpeningScanError("ambiguous_backing");
        if (entries.length >= permit.maximumEntries)
          throw new PilotOpeningScanError("inventory_limit_exceeded");
        priorId = observation.sourceId;
        seen.add(observation.sourceId);
        firstSourceId ??= observation.sourceId;
        lastSourceId = observation.sourceId;
        const active = observation.classification === "used";
        if (active) activeCount++;
        else archivedCount++;
        const backingProvenance: PilotOpeningEntry["backingProvenance"] = {
          protocol: "mvp-opening-backing-v1",
          kind: "current_inventory",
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
          domainReceiptId: null,
          domainOperationId: null,
          domainAuditId: null,
          resourceVersion: null,
          backingState: observation.classification,
          backingQuantity: "1",
        };
        const entryWithoutHash = {
          ordinal: entries.length,
          sourceKind: "intelligence_competitor" as const,
          sourceId: observation.sourceId,
          sourceFingerprint: observation.sourceFingerprint,
          sourceVersion: observation.sourceVersion,
          resource: { kind: "competitor" as const, id: observation.sourceId },
          classification: observation.classification,
          quantity: "1" as const,
          knownLowerBound: active ? "1" : "0",
          knownUsedLowerBound: active ? "1" : "0",
          knownHeldLowerBound: "0",
          backingProvenance,
        };
        const entry = {
          ...entryWithoutHash,
          backingHash: currentCompetitorEntryBackingHash(
            entryWithoutHash,
            permit,
          ),
        };
        entries.push(entry);
      }
      if (page.sourceExhausted) break;
      if (page.entries.length === 0)
        throw new PilotOpeningScanError("missing_measurement");
      afterSourceId = page.entries[page.entries.length - 1]!.sourceId;
    }
    if (performance.now() > binding.deadline)
      throw new PilotOpeningScanError("missing_measurement");
    const entryHash = openingEntryHash(entries);
    const sourceSummaryHash = openingSourceSummaryHash(entries);
    const inventoryHash = createHash("sha256")
      .update(
        [
          "intelligence.competitors",
          "verified",
          String(activeCount),
          "0",
          String(activeCount),
          "0",
          "~",
          String(entries.length),
          entryHash,
          sourceSummaryHash,
        ].join(":"),
        "utf8",
      )
      .digest("hex");
    return {
      permit,
      entries: Object.freeze(entries),
      activeCount: String(activeCount),
      archivedCount: String(archivedCount),
      entryHash,
      sourceSummaryHash,
      inventoryHash,
      firstSourceId,
      lastSourceId,
    };
  } finally {
    competitorRecoveryPermitBindings.delete(permit);
  }
}

function currentCompetitorEntryBackingHash(
  entry: Omit<PilotCompetitorRecoveryEntry, "backingHash">,
  permit: PilotCompetitorRecoveryPermit,
): string {
  const provenance = entry.backingProvenance;
  const fields: Array<string | null> = [
    "mvp-opening-entry-backing-v1",
    permit.headerId,
    permit.workspaceId,
    permit.grantId,
    "intelligence.competitors",
    String(entry.ordinal),
    entry.sourceKind,
    entry.sourceId,
    entry.sourceFingerprint,
    entry.sourceVersion,
    "competitor",
    entry.resource.id,
    entry.classification,
    entry.quantity,
    entry.knownLowerBound,
    entry.knownUsedLowerBound,
    entry.knownHeldLowerBound,
    provenance.protocol,
    provenance.kind,
    provenance.reason,
    provenance.allocationId,
    provenance.generation,
    provenance.reservationId,
    provenance.reservationOperationId,
    provenance.reservationLineVersion,
    provenance.openingHeaderId,
    provenance.openingEntryOrdinal,
    provenance.openingAuditId,
    provenance.currentEffectId,
    provenance.effectOperationId,
    provenance.effectAuditId,
    provenance.requestBindingId,
    provenance.domainReceiptId,
    provenance.domainOperationId,
    provenance.domainAuditId,
    provenance.resourceVersion,
    provenance.backingState,
    provenance.backingQuantity,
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

export async function readPilotAnalyticsAccessInTransaction(
  tx: AppTx,
  principal: PilotAnalyticsPrincipal,
): Promise<PilotAnalyticsAccess> {
  let workspace: string;
  if (principal.kind === "user") {
    const current = await requireWorkspaceInTransaction(
      tx,
      principal.context.actor,
      principal.context.workspaceId,
      "member",
    );
    if (current.role !== principal.context.role)
      throw conflict("Workspace membership changed.");
    workspace = current.workspaceId;
  } else {
    assertServiceCapability(principal.context.service, "performance.jobs.run");
    const current = await requireServiceWorkspaceInTransaction(
      tx,
      principal.context.service,
      {
        workspaceId: principal.context.workspaceId,
        initiatorUserId: principal.context.initiatorUserId,
      },
      "owner",
    );
    if (current.role !== principal.context.role)
      throw conflict("Service workspace role changed.");
    workspace = current.workspaceId;
  }
  const grant = await findGrant(tx, workspace, true);
  if (!grant) return { kind: "not-enrolled" };
  await assertInstalledPolicy(tx, true);
  if (
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH ||
    (grant.state !== "active" && grant.state !== "revoked")
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot Analytics policy differs from this server.",
    );
  return {
    kind: "pilot",
    decision: grant.state === "active" ? "allowed" : "denied",
    reason: grant.state === "active" ? "pilot_active" : "pilot_revoked",
    policyVersion: `${PILOT_POLICY_VERSION}@${PILOT_POLICY_HASH}`,
    effectiveAt: null,
  };
}

export async function readPilotDecisionInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  _ownerCapacity: PilotOwnerCapacityRegistry = {},
  storageQuota?: BillingPilotStorageQuota,
  boundMutations: readonly PilotMeter[] = [],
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
  return readDecisionForGrant(
    tx,
    grant,
    _ownerCapacity,
    storageQuota,
    boundMutations,
  );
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
  boundMutations: readonly PilotMeter[] = [],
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
      return readDecisionForGrant(
        tx,
        existing,
        ownerCapacity,
        storageQuota,
        boundMutations,
      );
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
  const initialProvenance = {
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
  };
  // Keep the v1 initial insert column set stable as recovery-only nullable columns are added.
  await tx.execute(sql`
    INSERT INTO billing_pilot_opening_headers (
      id,grant_id,workspace_id,policy_version,policy_hash,sequence,predecessor_id,
      cutover_at,captured_at,issuer_actor_id,source_kind,collector_version,
      collector_source_hash,inventory_hash,provenance,audit_id
    ) VALUES (
      ${openingHeaderId}::uuid,${created.id}::uuid,${current.workspaceId}::uuid,
      ${PILOT_POLICY_VERSION},${PILOT_POLICY_HASH},${openingSequence},NULL,
      ${cutoverAt.toISOString()}::timestamptz,${cutoverAt.toISOString()}::timestamptz,
      ${owner.actor.userId}::uuid,'initial_enrollment','mvp-opening-v1',
      ${collectorSourceHash},${inventoryHash},${JSON.stringify(initialProvenance)}::jsonb,
      ${openingAuditId}::uuid
    )
  `);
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
        updatedAt: sql`now()`,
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
  return readDecisionForGrant(
    tx,
    grant,
    ownerCapacity,
    storageQuota,
    boundMutations,
  );
}

export async function recoverPilotPlanningCapacityInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  operationId: string,
) {
  if (!isCanonicalUuid(operationId))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Recovery operation id is invalid.",
    );
  const owner = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "owner",
  );
  const workspace = owner.workspaceId;
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, workspace, true);
  if (
    !grant ||
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Planning capacity recovery is unavailable.",
    );

  const [prior] = rows<{
    openingHeaderId: string;
    snapshotSequence: string;
    operationId: string;
    actorId: string;
    occupied: string;
    archived: number;
  }>(
    await tx.execute(sql`
    SELECT h.id AS "openingHeaderId", h.sequence::text AS "snapshotSequence",
      h.provenance->>'operation_id' AS "operationId", h.issuer_actor_id AS "actorId",
      s.used::text AS occupied, (s.entry_count-s.used)::integer AS archived
    FROM billing_pilot_opening_headers h
    JOIN billing_pilot_opening_meter_snapshots s ON s.header_id=h.id
      AND s.grant_id=h.grant_id AND s.workspace_id=h.workspace_id AND s.meter='planning.campaigns'
    WHERE h.grant_id=${grant.id}::uuid AND h.workspace_id=${workspace}::uuid
      AND h.provenance->>'protocol'='mvp-current-planning-campaigns-v1'
  `),
  );
  if (prior) {
    if (
      prior.operationId !== operationId ||
      prior.actorId !== owner.actor.userId
    )
      throw conflict("Planning capacity has already been recovered.");
    return {
      openingHeaderId: prior.openingHeaderId,
      snapshotSequence: prior.snapshotSequence,
      occupied: prior.occupied,
      archived: prior.archived,
      replayed: true,
    };
  }

  const [baseline] = rows<{ nextSequence: string; eligible: boolean }>(
    await tx.execute(sql`
    SELECT (h.sequence+1)::text AS "nextSequence",
      (u.opening_meter_sequence=1 AND u.totals_state='unavailable'
        AND u.unavailable_reason='missing_source_binding'
        AND u.known_used_lower_bound=0 AND u.known_held_lower_bound=0) AS eligible
    FROM billing_pilot_usage u
    CROSS JOIN LATERAL (
      SELECT sequence FROM billing_pilot_opening_headers
      WHERE grant_id=u.grant_id ORDER BY sequence DESC LIMIT 1
    ) h
    WHERE u.grant_id=${grant.id}::uuid AND u.workspace_id=${workspace}::uuid AND u.meter='planning.campaigns'
    FOR UPDATE OF u
  `),
  );
  if (grant.state !== "active" || !baseline?.eligible)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "This grant has no recoverable Planning baseline.",
    );
  const openingHeaderId = randomUUID();
  const snapshotSequence = baseline.nextSequence;
  const audit = await appendAuditReturningId(tx, {
    workspaceId: workspace,
    actorUserId: owner.actor.userId,
    actorKind: "user",
    action: "billing.pilot.opening_recorded",
    targetType: "pilot_grant",
    targetId: grant.id,
    metadata: {
      opening_id: openingHeaderId,
      sequence: Number(snapshotSequence),
    },
  });

  try {
    const [receipt] = rows<{ occupied: string; archived: number }>(
      await tx.execute(sql`
      SELECT * FROM planning_pilot_recover_baseline(
        ${workspace}::uuid,${owner.actor.userId}::uuid,${operationId}::uuid,
        ${openingHeaderId}::uuid,${audit}::uuid
      )
    `),
    );
    if (!receipt) throw new Error("Planning recovery did not return a receipt");
    return { openingHeaderId, snapshotSequence, ...receipt, replayed: false };
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if (
      cause &&
      typeof cause === "object" &&
      "code" in cause &&
      cause.code === "PL503"
    )
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "The complete Planning inventory could not be verified.",
      );
    throw error;
  }
}

/**
 * Accept one current-owner competitor inventory for an existing eligible grant.
 * The caller owns the AppTx; all intent, evidence, births and the usage CAS commit together.
 */
export async function recoverPilotCompetitorCapacityInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  command: PilotCompetitorRecoveryCommand,
  source: PilotCompetitorRecoverySource,
): Promise<PilotCompetitorRecoveryResult> {
  if (
    owner.role !== "owner" ||
    !isCanonicalUuid(command.operationId) ||
    command.disclosureVersion !== PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Competitor recovery request is invalid.",
    );
  const current = await requireWorkspaceInTransaction(
    tx,
    owner.actor,
    owner.workspaceId,
    "owner",
  );
  if (
    current.actor.userId !== owner.actor.userId ||
    current.workspaceId !== owner.workspaceId ||
    current.role !== "owner"
  )
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  await assertInstalledPolicy(tx, false);
  const grant = await findGrant(tx, current.workspaceId, true);
  if (!grant)
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "Existing pilot access is required for competitor recovery.",
    );
  if (
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot policy does not match this server.",
    );

  const identity: PilotCompetitorRecoveryIdentity = {
    actorUserId: current.actor.userId,
    operationId: command.operationId,
    workspaceId: current.workspaceId,
    grantId: grant.id,
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: grant.policy_hash,
    disclosureVersion: command.disclosureVersion,
  };
  await recordPilotCompetitorRecoveryIntentInTransaction(
    tx,
    current.actor,
    identity,
  );
  if (!(await verifyPilotCompetitorRecoveryInTransaction(tx, identity)))
    throw conflict("Competitor recovery intent does not match this grant.");

  const priorForOperation = rows<{
    id: string;
    grant_id: string;
    workspace_id: string;
    issuer_actor_id: string;
    recovery_operation_id: string | null;
    source_kind: string;
    provenance: Record<string, unknown>;
  }>(
    await tx.execute(sql`
      SELECT id,grant_id,workspace_id,issuer_actor_id,recovery_operation_id,source_kind,provenance
      FROM billing_pilot_opening_headers
      WHERE issuer_actor_id=${current.actor.userId}::uuid
        AND recovery_operation_id=${command.operationId}::uuid
      FOR UPDATE
    `),
  )[0];
  if (priorForOperation) {
    if (
      priorForOperation.grant_id !== grant.id ||
      priorForOperation.workspace_id !== current.workspaceId ||
      priorForOperation.issuer_actor_id !== current.actor.userId ||
      priorForOperation.source_kind !== "reconciliation"
    )
      throw conflict("Recovery operation key was already used.");
    return {
      delivery: "replayed",
      receipt: await recoveryReceiptFromHeader(tx, priorForOperation),
    };
  }

  const priorForGrant = rows<{ id: string }>(
    await tx.execute(sql`
      SELECT id FROM billing_pilot_opening_headers
      WHERE grant_id=${grant.id}::uuid AND recovery_operation_id IS NOT NULL
      FOR UPDATE
    `),
  )[0];
  if (priorForGrant)
    throw new PilotPersistenceError(
      "PILOT_RECOVERY_ALREADY_EXISTS",
      "Competitor capacity was already recovered for this grant.",
    );
  if (grant.state !== "active")
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "Active pilot access is required for first competitor recovery.",
    );
  if (
    source.id !== "intelligence.competitors.current.v1" ||
    !isSha256(source.sourceHash)
  )
    throw new PilotOpeningScanError("missing_source_binding");

  const lockedUsage = rows<{
    meter: string;
    totals_state: string;
    used: bigint | null;
    held: bigint | null;
    known_used_lower_bound: bigint | string;
    known_held_lower_bound: bigint | string;
    unavailable_reason: string | null;
    opening_header_id: string;
    opening_meter_sequence: bigint | string;
    version: bigint | string;
  }>(
    await tx.execute(sql`
      SELECT meter,totals_state,used,held,known_used_lower_bound,known_held_lower_bound,
        unavailable_reason,opening_header_id,opening_meter_sequence,version
      FROM billing_pilot_usage
      WHERE grant_id=${grant.id}::uuid AND meter_kind='capacity'
      ORDER BY meter FOR UPDATE
    `),
  );
  const competitorUsage = lockedUsage.find(
    (usage) => usage.meter === "intelligence.competitors",
  );
  const storageUsage = lockedUsage.find(
    (usage) => usage.meter === "storage.bytes",
  );
  if (
    !competitorUsage ||
    !storageUsage ||
    lockedUsage.length !== PILOT_CAPACITY_METERS.length ||
    competitorUsage.totals_state !== "unavailable" ||
    competitorUsage.used !== null ||
    competitorUsage.held !== null ||
    competitorUsage.unavailable_reason !== "missing_source_binding" ||
    BigInt(competitorUsage.known_used_lower_bound) !== BigInt(0) ||
    BigInt(competitorUsage.known_held_lower_bound) !== BigInt(0) ||
    BigInt(competitorUsage.opening_meter_sequence) !== BigInt(1) ||
    storageUsage.totals_state !== "verified" ||
    storageUsage.used === null ||
    storageUsage.held === null
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "This grant is outside the supported competitor recovery cohort.",
    );

  const originalHeaders = rows<{
    id: string;
    sequence: bigint | string;
    predecessor_id: string | null;
    cutover_at: Date | string;
    policy_version: string;
    policy_hash: string;
    issuer_actor_id: string;
    source_kind: string;
    collector_version: string;
    collector_source_hash: string;
    inventory_hash: string;
    provenance: Record<string, unknown>;
  }>(
    await tx.execute(sql`
      SELECT id,sequence,predecessor_id,cutover_at,policy_version,policy_hash,
        issuer_actor_id,source_kind,collector_version,collector_source_hash,
        inventory_hash,provenance
      FROM billing_pilot_opening_headers
      WHERE id=${competitorUsage.opening_header_id}::uuid AND grant_id=${grant.id}::uuid
      FOR UPDATE
    `),
  );
  const originalHeader = originalHeaders[0];
  const originalCutoverAt = exactSqlDate(originalHeader?.cutover_at);
  const originalSnapshot = rows<{
    totals_state: string;
    reason: string | null;
    entry_count: number;
    known_used_lower_bound: bigint | string;
    known_held_lower_bound: bigint | string;
  }>(
    await tx.execute(sql`
      SELECT totals_state,reason,entry_count,known_used_lower_bound,known_held_lower_bound
      FROM billing_pilot_opening_meter_snapshots
      WHERE header_id=${competitorUsage.opening_header_id}::uuid
        AND grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid
        AND meter='intelligence.competitors' AND header_sequence=1
    `),
  )[0];
  const priorLineage = rows<{ present: boolean }>(
    await tx.execute(sql`
      SELECT (
        EXISTS(SELECT 1 FROM billing_pilot_resource_allocations WHERE grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid AND meter='intelligence.competitors') OR
        EXISTS(SELECT 1 FROM billing_pilot_allocation_generations WHERE grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid AND meter='intelligence.competitors') OR
        EXISTS(SELECT 1 FROM billing_pilot_capacity_effects WHERE grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid AND meter='intelligence.competitors') OR
        EXISTS(SELECT 1 FROM billing_pilot_capacity_request_bindings WHERE grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid AND domain_operation LIKE 'intelligence.competitor.%') OR
        EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=r.workspace_id WHERE r.grant_id=${grant.id}::uuid AND r.workspace_id=${current.workspaceId}::uuid AND l.meter='intelligence.competitors')
      ) AS present
    `),
  )[0]?.present;
  const originalCompetitorEntries = rows<{ count: number }>(
    await tx.execute(sql`
      SELECT count(*)::int AS count FROM billing_pilot_opening_entries
      WHERE header_id=${competitorUsage.opening_header_id}::uuid
        AND grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid
        AND meter='intelligence.competitors'
    `),
  )[0]?.count;
  const grantSource = rows<{
    source: string;
    source_operation_id: string;
    issued_by: string;
    created_at: Date | string;
  }>(
    await tx.execute(sql`
      SELECT source,source_operation_id,issued_by,created_at
      FROM billing_pilot_grants WHERE id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid
    `),
  )[0];
  const sourceOperation = grantSource
    ? rows<{ purpose: string; result_workspace_id: string }>(
        await tx.execute(sql`
          SELECT purpose,result_workspace_id FROM identity_operations
          WHERE actor_user_id=${grantSource.issued_by}::uuid
            AND operation_id=${grantSource.source_operation_id}::uuid
        `),
      )[0]
    : undefined;
  const sourceIsGenuine = Boolean(
    grantSource &&
      originalHeader &&
      exactSqlBigInt(originalHeader.sequence) === BigInt(1) &&
      originalHeader.predecessor_id === null &&
      originalHeader.source_kind === "initial_enrollment" &&
      originalCutoverAt !== null &&
      originalCutoverAt.getTime() ===
        exactSqlDate(grantSource.created_at)?.getTime() &&
      originalHeader.policy_version === grant.policy_version &&
      originalHeader.policy_hash === grant.policy_hash &&
      originalHeader.issuer_actor_id === grantSource.issued_by &&
      ((grantSource.source === "owner_enrollment" &&
        sourceOperation?.purpose === "pilot_owner_enrollment" &&
        sourceOperation.result_workspace_id === current.workspaceId &&
        (await verifyPilotOwnerEnrollmentInTransaction(tx, {
          actorUserId: grantSource.issued_by,
          operationId: grantSource.source_operation_id,
          workspaceId: current.workspaceId,
          policyVersion: PILOT_POLICY_VERSION,
          policyHash: grant.policy_hash,
          disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
        }))) ||
        (grantSource.source === "workspace_create" &&
          sourceOperation?.purpose === "workspace_create" &&
          sourceOperation.result_workspace_id === current.workspaceId)),
  );
  if (
    !sourceIsGenuine ||
    !originalSnapshot ||
    originalSnapshot.totals_state !== "unavailable" ||
    originalSnapshot.reason !== "missing_source_binding" ||
    originalSnapshot.entry_count !== 0 ||
    exactSqlBigInt(originalSnapshot.known_used_lower_bound) !== BigInt(0) ||
    exactSqlBigInt(originalSnapshot.known_held_lower_bound) !== BigInt(0) ||
    originalCompetitorEntries !== 0 ||
    priorLineage
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "This grant is outside the supported competitor recovery cohort.",
    );

  const latestHeaders = rows<{
    id: string;
    sequence: bigint | string;
    cutover_at: Date | string;
    policy_version: string;
    policy_hash: string;
  }>(
    await tx.execute(sql`
      SELECT id,sequence,cutover_at,policy_version,policy_hash
      FROM billing_pilot_opening_headers
      WHERE grant_id=${grant.id}::uuid ORDER BY sequence DESC LIMIT 1 FOR UPDATE
    `),
  );
  const predecessor = latestHeaders[0];
  if (
    !predecessor ||
    !originalCutoverAt ||
    exactSqlDate(predecessor.cutover_at)?.getTime() !==
      originalCutoverAt.getTime() ||
    predecessor.policy_version !== grant.policy_version ||
    predecessor.policy_hash !== grant.policy_hash
  )
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "The existing grant history cannot accept a competitor recovery successor.",
    );

  const observedRows = rows<{ observed_at: Date | string }>(
    await tx.execute(sql`SELECT clock_timestamp() AS observed_at`),
  );
  const observedAt = new Date(observedRows[0]?.observed_at ?? Number.NaN);
  if (
    !Number.isFinite(observedAt.getTime()) ||
    !originalCutoverAt ||
    observedAt.getTime() < originalCutoverAt.getTime()
  )
    throw new PilotOpeningScanError("missing_measurement");
  const headerId = randomUUID();
  const predecessorSequence = exactSqlBigInt(predecessor.sequence);
  if (predecessorSequence === null)
    throw new PilotPersistenceError(
      "PILOT_BASELINE_UNAVAILABLE",
      "The existing grant history has an invalid sequence.",
    );
  const sequence = predecessorSequence + BigInt(1);
  let scan: PilotCompetitorRecoveryScan;
  try {
    scan = await scanPilotCurrentCompetitorsInTransaction({
      tx,
      workspaceId: current.workspaceId,
      grantId: grant.id,
      headerId,
      headerSequence: sequence.toString(),
      cutoverAt: originalCutoverAt,
      observedAt,
      operationId: command.operationId,
      source,
    });
  } catch (error) {
    if (error instanceof PilotOpeningScanError)
      throw new PilotPersistenceError(
        "PILOT_BASELINE_UNAVAILABLE",
        "Current competitor inventory could not be verified.",
      );
    throw error;
  }
  const provenance = {
    protocol: "mvp-current-competitor-v1",
    observation_mode: "current_inventory",
    operation_id: command.operationId,
    original_header_id: originalHeader!.id,
    predecessor_header_id: predecessor.id,
    observed_at: observedAt.toISOString(),
    collector_id: source.id,
    collector_source_hash: source.sourceHash,
    source_stage_manifest: {
      source_kind: "intelligence_competitor",
      entry_count: scan.entries.length,
      first_source_id: scan.firstSourceId,
      last_source_id: scan.lastSourceId,
      exhausted: true,
    },
    active_competitors: String(scan.activeCount),
    archived_competitors: String(scan.archivedCount),
  } as const;
  const auditId = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "billing.pilot.opening_recorded",
    targetType: "pilot_grant",
    targetId: grant.id,
    metadata: { sequence: Number(sequence), opening_id: headerId },
  });
  await tx.insert(billingPilotOpeningHeaders).values({
    id: headerId,
    grantId: grant.id,
    workspaceId: current.workspaceId,
    policyVersion: grant.policy_version,
    policyHash: grant.policy_hash,
    sequence,
    predecessorId: predecessor.id,
    cutoverAt: originalCutoverAt,
    capturedAt: observedAt,
    issuerActorId: current.actor.userId,
    sourceKind: "reconciliation",
    collectorVersion: source.id,
    collectorSourceHash: source.sourceHash,
    inventoryHash: scan.inventoryHash,
    provenance,
    auditId,
    recoveryOperationId: command.operationId,
  });
  await tx.insert(billingPilotOpeningMeterSnapshots).values({
    headerId,
    workspaceId: current.workspaceId,
    grantId: grant.id,
    headerSequence: sequence,
    meter: "intelligence.competitors",
    totalsState: "verified",
    used: BigInt(scan.activeCount),
    held: BigInt(0),
    knownUsedLowerBound: BigInt(scan.activeCount),
    knownHeldLowerBound: BigInt(0),
    reason: null,
    entryCount: scan.entries.length,
    entryHash: scan.entryHash,
    collectorVersion: source.id,
    sourceSummaryHash: scan.sourceSummaryHash,
  });
  const entryInsertBatchSize = 250;
  for (
    let offset = 0;
    offset < scan.entries.length;
    offset += entryInsertBatchSize
  ) {
    const batch = scan.entries.slice(offset, offset + entryInsertBatchSize);
    await tx.insert(billingPilotOpeningEntries).values(
      batch.map((entry) => ({
        headerId,
        workspaceId: current.workspaceId,
        grantId: grant.id,
        meter: "intelligence.competitors",
        entryOrdinal: entry.ordinal,
        sourceKind: entry.sourceKind,
        sourceId: entry.sourceId,
        sourceFingerprint: entry.sourceFingerprint,
        resourceKind: entry.resource.kind,
        resourceId: entry.resource.id,
        classification: entry.classification,
        quantity: BigInt(entry.quantity),
        knownLowerBound: BigInt(entry.knownLowerBound),
        knownUsedLowerBound: BigInt(entry.knownUsedLowerBound),
        knownHeldLowerBound: BigInt(entry.knownHeldLowerBound),
        backingProvenance: serializeOpeningBacking(entry.backingProvenance),
        sourceVersion: entry.sourceVersion,
        backingHash: entry.backingHash,
      })),
    );
  }
  for (const entry of scan.entries) {
    if (entry.classification !== "used") continue;
    const allocationId = randomUUID();
    await tx.insert(billingPilotResourceAllocations).values({
      id: allocationId,
      workspaceId: current.workspaceId,
      grantId: grant.id,
      meter: "intelligence.competitors",
      producer: "intelligence",
      resourceKind: "competitor",
      resourceId: entry.resource.id,
      currentGeneration: BigInt(1),
      rowVersion: BigInt(1),
    });
    await tx.insert(billingPilotAllocationGenerations).values({
      allocationId,
      generation: BigInt(1),
      workspaceId: current.workspaceId,
      grantId: grant.id,
      meter: "intelligence.competitors",
      backing: "opening_capacity",
      openingHeaderId: headerId,
      openingEntryOrdinal: entry.ordinal,
      reservationId: null,
      birthOperationId: headerId,
      state: "used",
      quantity: BigInt(1),
      currentEffectId: null,
      rowVersion: BigInt(1),
    });
  }
  const updated = rows<{ version: bigint }>(
    await tx.execute(sql`
      UPDATE billing_pilot_usage SET totals_state='verified',used=${BigInt(scan.activeCount)},held=0,
        known_used_lower_bound=${BigInt(scan.activeCount)},known_held_lower_bound=0,
        unavailable_reason=NULL,opening_header_id=${headerId}::uuid,
        opening_meter_sequence=${sequence},version=version+1,
        updated_at=${observedAt.toISOString()}::timestamptz
      WHERE grant_id=${grant.id}::uuid AND workspace_id=${current.workspaceId}::uuid
        AND meter='intelligence.competitors' AND version=${competitorUsage.version}
        AND opening_header_id=${competitorUsage.opening_header_id}::uuid
        AND opening_meter_sequence=${competitorUsage.opening_meter_sequence}
        AND totals_state='unavailable' AND unavailable_reason='missing_source_binding'
        AND known_used_lower_bound=0 AND known_held_lower_bound=0
      RETURNING version
    `),
  );
  if (updated.length !== 1)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Competitor usage changed during recovery.",
    );

  return {
    delivery: "accepted",
    receipt: {
      evidenceId: headerId,
      workspaceId: current.workspaceId,
      grantId: grant.id,
      observedAt: observedAt.toISOString(),
      activeCompetitors: scan.activeCount,
      archivedCompetitors: scan.archivedCount,
    },
  };
}

async function recoveryReceiptFromHeader(
  tx: AppTx,
  header: {
    id: string;
    grant_id: string;
    workspace_id: string;
    provenance: Record<string, unknown>;
  },
): Promise<PilotCompetitorRecoveryReceipt> {
  const provenance = header.provenance;
  const stage = provenance.source_stage_manifest as
    | Record<string, unknown>
    | undefined;
  if (
    provenance.protocol !== "mvp-current-competitor-v1" ||
    provenance.observation_mode !== "current_inventory" ||
    typeof provenance.operation_id !== "string" ||
    !isCanonicalUuid(provenance.operation_id) ||
    typeof provenance.observed_at !== "string" ||
    !Number.isFinite(new Date(provenance.observed_at).getTime()) ||
    !stage ||
    stage.source_kind !== "intelligence_competitor" ||
    stage.exhausted !== true ||
    !Number.isSafeInteger(stage.entry_count) ||
    typeof provenance.collector_id !== "string" ||
    provenance.collector_id !== "intelligence.competitors.current.v1" ||
    typeof provenance.collector_source_hash !== "string" ||
    !isSha256(provenance.collector_source_hash) ||
    typeof provenance.active_competitors !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test(provenance.active_competitors) ||
    typeof provenance.archived_competitors !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test(provenance.archived_competitors)
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Accepted competitor recovery receipt is malformed.",
    );
  const snapshots = rows<{
    used: bigint | string | null;
    entry_count: number;
  }>(
    await tx.execute(sql`
      SELECT used,entry_count FROM billing_pilot_opening_meter_snapshots
      WHERE header_id=${header.id}::uuid AND workspace_id=${header.workspace_id}::uuid
        AND grant_id=${header.grant_id}::uuid AND meter='intelligence.competitors'
    `),
  );
  if (
    snapshots.length !== 1 ||
    exactSqlBigInt(snapshots[0]?.used) !==
      exactSqlBigInt(provenance.active_competitors) ||
    snapshots[0]?.entry_count !== stage.entry_count
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Accepted competitor recovery receipt does not match its evidence.",
    );
  return {
    evidenceId: header.id,
    workspaceId: header.workspace_id,
    grantId: header.grant_id,
    observedAt: provenance.observed_at,
    activeCompetitors: String(provenance.active_competitors ?? ""),
    archivedCompetitors: String(provenance.archived_competitors ?? ""),
  };
}

export async function reservePilotActionInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  command: PilotReservationCommand,
): Promise<PilotReservationReceipt> {
  const { current, grant } = await lockPilotReservationGrant(
    tx,
    context,
    "member",
  );
  const prepared = await preparePilotReservation(tx, grant, command);
  if (prepared.kind === "replay") return prepared.receipt;
  const usage = await readPilotReservationUsage(
    tx,
    grant,
    prepared.lines,
    true,
  );
  return commitPilotReservation(tx, current, grant, prepared, usage);
}

async function lockPilotReservationGrant(
  tx: AppTx,
  context: WorkspaceContext,
  required: "member" | "owner",
) {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    required,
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

  return { current, grant };
}

async function preparePilotReservation(
  tx: AppTx,
  grant: GrantRow,
  command: PilotReservationCommand,
) {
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
      kind: "replay" as const,
      receipt: {
        reservationId: replay.id,
        state: replay.state as PilotReservationReceipt["state"],
        policyHash: replay.policyHash,
        intentHash: replay.intentHash,
      },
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

  return {
    kind: "new" as const,
    command: { ...command },
    lines,
    intent,
    intentHash,
  };
}
type PreparedPilotReservation = Extract<
  Awaited<ReturnType<typeof preparePilotReservation>>,
  { kind: "new" }
>;

async function readPilotReservationUsage(
  tx: AppTx,
  grant: Pick<GrantRow, "id">,
  lines: PilotReservationCommand["lines"],
  lock: boolean,
) {
  const usage = new Map<
    PilotMeter,
    { limit: bigint; used: bigint; held: bigint }
  >();
  for (const line of [...lines].sort((a, b) =>
    a.meter.localeCompare(b.meter),
  )) {
    const query = tx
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
      );
    const [meter] = await (lock ? query.for("update") : query);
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
  return usage;
}

async function commitPilotReservation(
  tx: AppTx,
  current: WorkspaceContext,
  grant: GrantRow,
  prepared: PreparedPilotReservation,
  usage: Awaited<ReturnType<typeof readPilotReservationUsage>>,
  reservationId?: string,
  beforeWrite: () => void = () => {},
): Promise<PilotReservationReceipt> {
  const { command, lines, intent, intentHash } = prepared;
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

  beforeWrite();
  const [reservation] = await tx
    .insert(billingPilotReservations)
    .values({
      ...(reservationId ? { id: reservationId } : {}),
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
  beforeWrite();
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
    beforeWrite();
    await tx
      .update(billingPilotUsage)
      .set({
        held: sql`${billingPilotUsage.held} + ${BigInt(line.units)}`,
        knownHeldLowerBound: sql`${billingPilotUsage.knownHeldLowerBound} + ${BigInt(line.units)}`,
        version: sql`${billingPilotUsage.version} + 1`,
        updatedAt: sql`GREATEST(${billingPilotUsage.updatedAt}, clock_timestamp())`,
      })
      .where(
        and(
          eq(billingPilotUsage.grantId, grant.id),
          eq(billingPilotUsage.meter, line.meter),
        ),
      );
  }
  beforeWrite();
  await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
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

/** Internal only: callers must supply the real composed producer registry. */
export function createPilotResearchRepositoryPorts(
  verifiers: Partial<PilotProducerEvidenceRegistry>,
): PilotResearchPorts {
  const researchVerifier = verifiers.intelligence;
  const researchVerifiers: Partial<PilotProducerEvidenceRegistry> =
    researchVerifier
      ? {
          intelligence: {
            producer: "intelligence",
            async verifyPersistedEvidenceInTransaction(
              tx,
              capability,
              command,
            ) {
              const proof =
                await researchVerifier.verifyPersistedEvidenceInTransaction(
                  tx,
                  capability,
                  command,
                );
              const line = proof.lines[0];
              if (
                proof.producer !== "intelligence" ||
                proof.lines.length !== 1 ||
                !line ||
                line.meter !== "intelligence.research" ||
                line.originallyHeld !== "1" ||
                line.approvedGrowth !== "0" ||
                line.stillHeld !== "0" ||
                !(
                  (line.committed === "1" && line.released === "0") ||
                  (line.committed === "0" && line.released === "1")
                )
              )
                throw conflict(
                  "Research final proof must settle exactly its original one-unit hold.",
                );
              return proof;
            },
          },
        }
      : {};
  const assertBound = () => {
    if (
      researchVerifier?.producer !== "intelligence" ||
      typeof researchVerifier.verifyPersistedEvidenceInTransaction !==
        "function"
    )
      unboundVerifier("Intelligence research");
  };
  const researchLines = [
    { meter: "intelligence.research", units: "1" },
  ] as const;
  return {
    async withAdmissionInTransaction(tx, owner, run) {
      assertBound();
      const { current: authorized, grant } = await lockPilotReservationGrant(
        tx,
        owner,
        "owner",
      );
      const current = Object.freeze({
        ...authorized,
        actor: Object.freeze({ ...authorized.actor }),
      });
      await readPilotReservationUsage(tx, grant, researchLines, true);
      return withResearchAdmissionScope({
        tx,
        owner: current,
        grantId: grant.id,
        policyHash: grant.policy_hash,
        run,
        async prepare(input) {
          if (!isCanonicalUuid(input.jobId))
            throw new IdentityError(
              "VALIDATION_ERROR",
              "Research job identity is invalid.",
            );
          const prepared = await preparePilotReservation(tx, grant, {
            ...input,
            producer: "intelligence",
            jobOrResourceId: input.jobId,
            lines: researchLines,
          });
          if (prepared.kind === "replay") return prepared;
          const usage = await readPilotReservationUsage(
            tx,
            grant,
            researchLines,
            false,
          );
          const meter = usage.get("intelligence.research");
          if (!meter) throw new Error("Research usage is missing");
          admitPilotHold(
            meter.limit.toString(),
            meter.used.toString(),
            meter.held.toString(),
            "1",
          );
          return {
            kind: "new",
            record: prepared,
            intentHash: prepared.intentHash,
          };
        },
        async commit(prepared, reservationId, assertActive) {
          // Locks are already owned; refresh same-transaction grant and totals without reacquiring the prefix.
          assertActive();
          await assertInstalledPolicy(tx, false);
          const authority = rows<{ owner_user_id: string; member: boolean }>(
            await tx.execute(sql`
            SELECT w.owner_user_id,EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=w.id AND m.user_id=${current.actor.userId}) AS member
            FROM identity_workspaces w WHERE w.id=${current.workspaceId}`),
          )[0];
          if (
            authority?.owner_user_id !== current.actor.userId ||
            !authority.member
          )
            throw conflict(
              "Research owner authority changed after preparation.",
            );
          const actualGrant = await findGrant(tx, current.workspaceId, false);
          if (
            actualGrant?.id !== grant.id ||
            actualGrant.state !== "active" ||
            actualGrant.policy_hash !== grant.policy_hash ||
            actualGrant.policy_version !== grant.policy_version
          )
            throw conflict("Research grant changed after preparation.");
          const usage = await readPilotReservationUsage(
            tx,
            grant,
            researchLines,
            false,
          );
          return commitPilotReservation(
            tx,
            current,
            grant,
            prepared,
            usage,
            reservationId,
            assertActive,
          );
        },
      });
    },
    async withTerminalInTransaction(tx, capability, locator, run) {
      assertBound();
      const immutableLocator = Object.freeze({ ...locator });
      const prefix = await lockPilotSettlementPrefix(tx, capability, {
        ...immutableLocator,
        evidenceRevision: "research-prefix-only",
      });
      if (
        prefix.candidate.producer !== "intelligence" ||
        prefix.savedLines.length !== 1 ||
        prefix.savedLines[0]?.meter !== "intelligence.research"
      )
        throw conflict(
          "Research settlement requires its original research reservation.",
        );
      const [binding] = await tx
        .select({ operationId: billingPilotReservations.operationId })
        .from(billingPilotReservations)
        .where(eq(billingPilotReservations.id, immutableLocator.reservationId));
      assertServiceCapability(capability, "intelligence.jobs.run");
      if (binding?.operationId !== immutableLocator.producerOperationId)
        throw conflict(
          "Research operation differs from the original reservation.",
        );
      return withResearchTerminalScope({
        tx,
        capability,
        locator: immutableLocator,
        run,
        async settle(command, assertActive) {
          if (
            typeof command.evidenceRevision !== "string" ||
            command.evidenceRevision.length < 1 ||
            command.evidenceRevision.length > 256
          )
            throw new IdentityError(
              "VALIDATION_ERROR",
              "Pilot settlement identifiers are invalid.",
            );
          assertActive();
          await assertInstalledPolicy(tx, false);
          const actualGrant = await findGrant(
            tx,
            prefix.candidate.workspaceId,
            false,
          );
          if (
            actualGrant?.id !== prefix.candidate.grantId ||
            actualGrant.policy_hash !== prefix.grant.policyHash ||
            actualGrant.policy_version !== prefix.grant.policyVersion
          )
            throw conflict("Research original grant binding changed.");
          prefix.grant.state = actualGrant.state;
          const [original] = await tx
            .select({
              workspaceId: billingPilotReservations.workspaceId,
              grantId: billingPilotReservations.grantId,
              producer: billingPilotReservations.producer,
              policyHash: billingPilotReservations.policyHash,
              operationId: billingPilotReservations.operationId,
            })
            .from(billingPilotReservations)
            .where(
              eq(billingPilotReservations.id, immutableLocator.reservationId),
            );
          if (
            original?.workspaceId !== prefix.candidate.workspaceId ||
            original.grantId !== prefix.candidate.grantId ||
            original.producer !== "intelligence" ||
            original.policyHash !== prefix.candidate.policyHash ||
            original.operationId !== immutableLocator.producerOperationId
          )
            throw conflict("Research original reservation binding changed.");
          prefix.usageByMeter = await readPilotReservationUsage(
            tx,
            { id: prefix.candidate.grantId },
            researchLines,
            false,
          );
          return settleWithPilotPrefix(
            tx,
            capability,
            command,
            researchVerifiers,
            prefix,
            assertActive,
          );
        },
      });
    },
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
  const prefix = await lockPilotSettlementPrefix(tx, capability, command);
  return settleWithPilotPrefix(tx, capability, command, verifiers, prefix);
}

async function lockPilotSettlementPrefix(
  tx: AppTx,
  capability: import("@/lib/jobs/service").ServiceCapability,
  command: PilotProducerEvidenceCommand,
) {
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

  assertServiceCapability(capability, `${candidate.producer}.jobs.run`);
  return {
    candidate: { ...candidate, producer: candidate.producer as PilotProducer },
    grant,
    savedLines,
    usageByMeter,
  };
}

async function settleWithPilotPrefix(
  tx: AppTx,
  capability: import("@/lib/jobs/service").ServiceCapability,
  command: PilotProducerEvidenceCommand,
  verifiers: Partial<PilotProducerEvidenceRegistry>,
  prefix: Awaited<ReturnType<typeof lockPilotSettlementPrefix>>,
  beforeWrite: () => void = () => {},
): Promise<PilotSettlementReceipt> {
  const { candidate, grant, savedLines, usageByMeter } = prefix;
  assertServiceCapability(capability, `${candidate.producer}.jobs.run`);
  beforeWrite();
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

  assertServiceCapability(capability, `${candidate.producer}.jobs.run`);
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
      {
        limit: usage.limit.toString(),
        used: usage.used.toString(),
        held: usage.held.toString(),
      },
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
    beforeWrite();
    await tx
      .update(billingPilotUsage)
      .set({
        used: BigInt(usage.used),
        held: BigInt(usage.held),
        knownUsedLowerBound: BigInt(usage.used),
        knownHeldLowerBound: BigInt(usage.held),
        version: sql`${billingPilotUsage.version} + 1`,
        updatedAt: sql`GREATEST(${billingPilotUsage.updatedAt}, clock_timestamp())`,
      })
      .where(
        and(
          eq(billingPilotUsage.grantId, candidate.grantId),
          eq(billingPilotUsage.meter, proof.meter),
        ),
      );
    beforeWrite();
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
  beforeWrite();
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
  beforeWrite();
  await tx
    .update(billingPilotReservations)
    .set({
      state: familyState,
      version: sql`${billingPilotReservations.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(billingPilotReservations.id, candidate.id));
  beforeWrite();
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
  assertServiceCapability(capability, `${producer}.jobs.run`);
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
  boundMutations: readonly PilotMeter[] = [],
): Promise<PilotReadSummary> {
  const decision = await readPilotDecisionInTransaction(
    tx,
    context,
    ownerCapacity,
    storageQuota,
    boundMutations,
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
  boundMutations: readonly PilotMeter[] = [],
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
    // Verified totals can precede a producer's admission and settlement wiring.
    const mutationBindingReady =
      row.totalsState === "verified" &&
      (boundMutations.includes(meter) ||
        meter === "creative.static" ||
        meter === "creative.video" ||
        meter === "intelligence.research" ||
        meter === "publishing.posts" ||
        (meter === "storage.bytes" && storageQuota !== undefined) ||
        (meter === "intelligence.competitors" &&
          typeof readIntelligencePilotCapacityEvidenceInTransaction ===
            "function" &&
          typeof readIntelligencePilotOwnerReceiptInTransaction ===
            "function"));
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
function exactSqlBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value))
    return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value))
    return BigInt(value);
  return null;
}
function exactSqlDate(value: unknown): Date | null {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const date = value instanceof Date ? new Date(value) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}
function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isSha256(value: string): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
