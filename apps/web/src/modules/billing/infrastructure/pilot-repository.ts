import "server-only";
import { createHash } from "node:crypto";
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
  PilotDecision,
  PilotGrantState,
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
  billingPilotGrants,
  billingPilotPolicies,
  billingPilotReservationLines,
  billingPilotReservations,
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
      | "PILOT_VERIFIER_UNBOUND",
    message: string,
  ) {
    super(message);
    this.name = "PilotPersistenceError";
  }
}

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
  return readDecisionForGrant(tx, grant);
}

export async function readPilotSummaryInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
): Promise<PilotReadSummary> {
  return readPilotDecisionInTransaction(tx, context);
}

export async function findPilotSummaryGrantInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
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
  return grant ? readDecisionForGrant(tx, grant) : null;
}

export async function grantPilotWorkspaceInTransaction(
  tx: AppTx,
  owner: WorkspaceContext,
  source: PilotWorkspaceGrantSource,
  enrollmentLock: PilotEnrollmentLock,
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
      return readDecisionForGrant(tx, existing);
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
    })
    .returning({
      id: billingPilotGrants.id,
      workspaceId: billingPilotGrants.workspaceId,
    });
  if (!created) throw new Error("Pilot grant insert returned no row");

  await tx.insert(billingPilotActorSlots).values({
    actorId: owner.actor.userId,
    policyVersion: PILOT_POLICY_VERSION,
    slotOrdinal: ordinal,
    workspaceId: current.workspaceId,
    grantId: created.id,
    sourceOperationId: source.operationId,
  });
  await tx.insert(billingPilotUsage).values(
    PILOT_METERS.map((meter) => ({
      grantId: created.id,
      workspaceId: current.workspaceId,
      meter,
      meterKind: PILOT_POLICY.meters[meter].kind,
      meterLimit: BigInt(PILOT_POLICY.meters[meter].limit),
    })),
  );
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
  return readDecisionForGrant(tx, grant);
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
): Promise<PilotReadSummary> {
  const decision = await readPilotDecisionInTransaction(tx, context);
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
    })
    .from(billingPilotUsage)
    .where(eq(billingPilotUsage.grantId, grant.id))
    .orderBy(billingPilotUsage.meter);
  if (rows.length !== PILOT_METERS.length)
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Pilot meter state is incomplete.",
    );
  const meters = {} as Record<
    PilotMeter,
    { limit: string; used: string; held: string }
  >;
  for (const row of rows) {
    const meter = row.meter as PilotMeter;
    if (
      !PILOT_METERS.includes(meter) ||
      row.kind !== PILOT_POLICY.meters[meter].kind ||
      row.limit !== BigInt(PILOT_POLICY.meters[meter].limit) ||
      row.used < BigInt(0) ||
      row.held < BigInt(0) ||
      row.used + row.held > row.limit
    )
      throw new PilotPersistenceError(
        "PILOT_POLICY_MISMATCH",
        "Pilot meter state does not match the installed policy.",
      );
    meters[meter] = {
      limit: row.limit.toString(),
      used: row.used.toString(),
      held: row.held.toString(),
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
