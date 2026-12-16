import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { generatedOutputBindingHash } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  workspaceId as identityWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";
import type {
  BillingGeneratedOutputQuota,
  GeneratedOutputEvidenceBinding,
  GeneratedOutputIntent,
  GeneratedOutputLocator,
  GeneratedOutputReservation,
} from "../application/generated-output-quota";
import type {
  BillingGeneratedOutputTerminalQuota,
  GeneratedOutputAccountingProof,
  GeneratedOutputClaim,
  GeneratedOutputSettlement,
  GeneratedOutputTerminalEvidenceBinding,
} from "../application/generated-output-terminal";
import { BillingError } from "../domain/contracts";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

const PILOT_STORAGE_LIMIT = BigInt("1073741824");
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const outputBytes = (operation: GeneratedOutputIntent["operation"]) =>
  operation === "video" ? BigInt("52428800") : BigInt("10485760");

registerAuditActions("billing", {
  "pilot.generated_output_transition": {
    targetType: "job",
    metadata: {
      transition: {
        kind: "enum",
        values: ["hold", "capture", "release_held", "release_used"],
      },
    },
  },
});

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}
function fail(message: string): never {
  throw new BillingError("RECONCILIATION_PENDING", message, true);
}

type Scope = {
  grantId: string;
  state: string;
  used: bigint;
  held: bigint;
  limit: bigint;
};
type Allocation = {
  id: string;
  reservation_id: string;
  job_id: string;
  actor_id: string;
  input_hash: string;
  operation: string;
  requested_bytes: string;
  actual_bytes: string | null;
  state: "held" | "used" | "released";
  binding_hash: string;
  current_effect_id: string | null;
  version: string;
  effect_kind: string | null;
};

type GeneratedOutputScope = Scope & { workspaceId: string };

function proofHash(proof: GeneratedOutputAccountingProof, bindingHash: string) {
  const canonical = JSON.stringify({
    authority: proof.authority,
    kind: proof.kind,
    workspaceId: proof.intent.workspaceId,
    jobId: proof.intent.jobId,
    actorId: proof.intent.actorId,
    inputHash: proof.intent.inputHash,
    operation: proof.intent.operation,
    ...(proof.authority === "creative_generated_output_receipt_v1"
      ? { billingOperationId: proof.billingOperationId }
      : { pilotFunding: proof.pilotFunding }),
    receiptId: proof.receiptId,
    receiptHash: proof.receiptHash,
    receiptFence: proof.receiptFence,
    bindingHash,
    provider: "provider" in proof ? proof.provider : null,
    object: "object" in proof ? proof.object : null,
    deletionReceiptIds:
      "deletionReceiptIds" in proof ? proof.deletionReceiptIds : [],
    dispatchExclusionReceiptId:
      "dispatchExclusionReceiptId" in proof
        ? proof.dispatchExclusionReceiptId
        : null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function terminalKind(
  proof: GeneratedOutputAccountingProof,
  state: "held" | "used" | "released",
): "capture" | "release_held" | "release_used" {
  if (state === "held")
    return proof.kind === "captured_output" ? "capture" : "release_held";
  if (state === "used" && proof.kind === "captured_output") return "capture";
  if (state === "used" && proof.kind === "deleted_output")
    return "release_used";
  if (
    state === "released" &&
    (proof.kind === "never_dispatched" || proof.kind === "terminal_no_output")
  )
    return "release_held";
  if (state === "released" && proof.kind === "deleted_output")
    return "release_used";
  fail("Generated-output terminal proof conflicts with its current state");
}

export function createBillingPilotGeneratedOutputQuota(
  evidence: GeneratedOutputEvidenceBinding,
  terminalEvidence?: GeneratedOutputTerminalEvidenceBinding<GeneratedOutputAccountingProof>,
): BillingGeneratedOutputQuota & BillingGeneratedOutputTerminalQuota {
  async function prefix(
    tx: AppTx,
    workspace: string,
    active: boolean,
    context: WorkspaceContext,
  ): Promise<Scope> {
    if (!UUID.test(workspace)) fail("Generated-output workspace ID is invalid");
    if (context.workspaceId !== workspace)
      fail(
        "Generated-output workspace context differs from the requested workspace",
      );
    await requireWorkspaceInTransaction(tx, context.actor, workspace, "member");
    const membership = rows<{ user_id: string }>(
      await tx.execute(sql`
        SELECT user_id FROM identity_memberships
        WHERE workspace_id=${workspace} AND user_id=${context.actor.userId}
        FOR KEY SHARE
      `),
    )[0];
    if (!membership) fail("Current workspace membership unavailable");
    const [grant] = rows<{
      id: string;
      state: string;
      policy_hash: string;
      policy_version: string;
    }>(
      await tx.execute(sql`
      SELECT id,state,policy_hash,policy_version FROM billing_pilot_grants WHERE workspace_id=${workspace} FOR UPDATE
    `),
    );
    if (
      !grant ||
      grant.policy_hash !== PILOT_POLICY_HASH ||
      grant.policy_version !== PILOT_POLICY_VERSION ||
      (active && grant.state !== "active")
    )
      fail("Active fixed Pilot storage authority unavailable");
    const [usage] = rows<{
      meter_limit: string;
      used: string | null;
      held: string | null;
      totals_state: string;
    }>(
      await tx.execute(sql`
      SELECT meter_limit::text,used::text,held::text,totals_state FROM billing_pilot_usage
      WHERE grant_id=${grant.id} AND workspace_id=${workspace} AND meter='storage.bytes' FOR UPDATE
    `),
    );
    if (
      usage?.totals_state !== "verified" ||
      usage.meter_limit !== PILOT_STORAGE_LIMIT.toString() ||
      usage.used === null ||
      usage.held === null
    )
      fail("Verified Pilot storage baseline unavailable");
    return {
      grantId: grant.id,
      state: grant.state,
      used: BigInt(usage.used),
      held: BigInt(usage.held),
      limit: BigInt(usage.meter_limit),
    };
  }

  function validate(
    facts: GeneratedOutputIntent,
    locator: GeneratedOutputLocator,
    context: WorkspaceContext,
  ) {
    if (
      facts.workspaceId !== locator.workspaceId ||
      facts.jobId !== locator.jobId ||
      !UUID.test(facts.actorId) ||
      facts.actorId !== context.actor.userId ||
      !/^[0-9a-f]{64}$/.test(facts.inputHash) ||
      !["image", "video", "persona_base"].includes(facts.operation)
    )
      fail("Persisted Creative generated-output binding mismatch");
    return outputBytes(facts.operation);
  }

  async function allocation(
    tx: AppTx,
    scope: Scope,
    facts: GeneratedOutputIntent,
  ): Promise<Allocation | undefined> {
    return rows<Allocation>(
      await tx.execute(sql`
      SELECT a.id,a.reservation_id,a.job_id,a.actor_id,a.input_hash,a.operation,
             a.requested_bytes::text,a.actual_bytes::text,a.state,a.binding_hash,a.current_effect_id,a.version::text,
             e.kind AS effect_kind
        FROM billing_pilot_generated_output_allocations a
        LEFT JOIN billing_pilot_generated_output_effects e ON e.id=a.current_effect_id AND e.allocation_id=a.id
       WHERE a.workspace_id=${facts.workspaceId} AND a.grant_id=${scope.grantId} AND a.job_id=${facts.jobId}
       FOR UPDATE OF a
    `),
    )[0];
  }

  async function terminalPrefix(
    tx: AppTx,
    capability: ServiceCapability,
    workspace: string,
  ): Promise<GeneratedOutputScope> {
    assertServiceCapability(capability, "creative.jobs.run");
    if (!UUID.test(workspace)) fail("Generated-output workspace ID is invalid");
    const workspaceRow = rows<{ id: string }>(
      await tx.execute(sql`
        SELECT id FROM identity_workspaces WHERE id=${workspace} FOR UPDATE
      `),
    )[0];
    if (!workspaceRow) fail("Original Creative workspace is unavailable");
    const [grant] = rows<{
      id: string;
      state: string;
      policy_hash: string;
      policy_version: string;
    }>(
      await tx.execute(sql`
        SELECT id,state,policy_hash,policy_version
        FROM billing_pilot_grants WHERE workspace_id=${workspace} FOR UPDATE
      `),
    );
    if (
      !grant ||
      !["active", "revoked"].includes(grant.state) ||
      grant.policy_hash !== PILOT_POLICY_HASH ||
      grant.policy_version !== PILOT_POLICY_VERSION
    )
      fail("Original Pilot generated-output authority unavailable");
    const [usage] = rows<{
      meter_limit: string;
      used: string | null;
      held: string | null;
      totals_state: string;
    }>(
      await tx.execute(sql`
        SELECT meter_limit::text,used::text,held::text,totals_state
        FROM billing_pilot_usage
        WHERE grant_id=${grant.id} AND workspace_id=${workspace}
          AND meter='storage.bytes' FOR UPDATE
      `),
    );
    if (
      usage?.totals_state !== "verified" ||
      usage.meter_limit !== PILOT_STORAGE_LIMIT.toString() ||
      usage.used === null ||
      usage.held === null
    )
      fail("Verified Pilot storage baseline unavailable");
    return {
      workspaceId: workspace,
      grantId: grant.id,
      state: grant.state,
      used: BigInt(usage.used),
      held: BigInt(usage.held),
      limit: BigInt(usage.meter_limit),
    };
  }

  function validateTerminalProof(
    proof: GeneratedOutputAccountingProof,
    claim: GeneratedOutputClaim,
  ) {
    if (
      ![
        "creative_generated_output_receipt_v1",
        "creative_generated_output_receipt_v2",
      ].includes(proof.authority) ||
      proof.claim.workspaceId !== claim.workspaceId ||
      proof.claim.jobId !== claim.jobId ||
      proof.claim.leaseToken !== claim.leaseToken ||
      proof.claim.fence !== claim.fence ||
      !Number.isSafeInteger(claim.fence) ||
      claim.fence < 1 ||
      !UUID.test(claim.leaseToken) ||
      !Number.isSafeInteger(proof.receiptFence) ||
      proof.receiptFence < 1 ||
      proof.receiptFence > claim.fence ||
      (proof.authority === "creative_generated_output_receipt_v1"
        ? !UUID.test(proof.billingOperationId)
        : !UUID.test(proof.pilotFunding.operationId) ||
          !UUID.test(proof.pilotFunding.reservationId) ||
          !UUID.test(proof.pilotFunding.quoteId) ||
          !UUID.test(proof.pilotFunding.grantId) ||
          proof.pilotFunding.protocol !== "pilot_creative_v1" ||
          proof.pilotFunding.policyVersion !== "mvp-free-pilot-v1" ||
          !/^[a-f0-9]{64}$/.test(proof.pilotFunding.policyHash) ||
          proof.pilotFunding.action !==
            (proof.intent.operation === "video"
              ? "creative.video"
              : "creative.static")) ||
      !UUID.test(proof.receiptId) ||
      !/^[0-9a-f]{64}$/.test(proof.receiptHash) ||
      proof.intent.workspaceId !== claim.workspaceId ||
      proof.intent.jobId !== claim.jobId ||
      !UUID.test(proof.intent.actorId) ||
      !/^[0-9a-f]{64}$/.test(proof.intent.inputHash)
    )
      fail(
        "Creative generated-output terminal proof does not match the current claim",
      );
    if ("provider" in proof) {
      if (
        !proof.provider.provider ||
        !proof.provider.providerJobId ||
        !proof.provider.clientReference ||
        !proof.provider.modelVersion ||
        !UUID.test(proof.provider.receiptId) ||
        !/^[0-9a-f]{64}$/.test(proof.provider.receiptHash)
      )
        fail("Authenticated provider receipt is incomplete");
    }
    if ("object" in proof) {
      if (
        !UUID.test(proof.object.assetId) ||
        !proof.object.objectKey ||
        !proof.object.objectVersion ||
        !/^[0-9a-f]{64}$/.test(proof.object.checksumSha256) ||
        !/^[1-9]\d{0,15}$/.test(proof.object.byteSize) ||
        !UUID.test(proof.object.writeReceiptId)
      )
        fail("Verified immutable generated-output object proof is incomplete");
    }
    if (
      proof.kind === "never_dispatched" &&
      !UUID.test(proof.dispatchExclusionReceiptId)
    )
      fail("Never-dispatched proof is missing its persisted exclusion receipt");
    if (
      "deletionReceiptIds" in proof &&
      ((proof.kind === "deleted_output" &&
        proof.deletionReceiptIds.length === 0) ||
        proof.deletionReceiptIds.some((id) => !UUID.test(id)))
    )
      fail("Generated-output deletion proof is incomplete");
  }

  async function terminal(
    tx: AppTx,
    capability: import("@/lib/jobs/service").ServiceCapability,
    claim: GeneratedOutputClaim,
    outcome: "capture" | "release",
  ): Promise<GeneratedOutputSettlement> {
    if (!terminalEvidence)
      fail("Generated-output terminal evidence is not configured");
    const scope = await terminalPrefix(tx, capability, claim.workspaceId);
    const proof = await terminalEvidence.lockTerminal(
      tx,
      capability,
      claim,
      outcome,
    );
    validateTerminalProof(proof, claim);
    const facts = proof.intent;
    const expected = outputBytes(facts.operation);
    if (
      facts.workspaceId !== claim.workspaceId ||
      facts.jobId !== claim.jobId ||
      !UUID.test(facts.actorId) ||
      !/^[0-9a-f]{64}$/.test(facts.inputHash)
    )
      fail("Persisted Creative job binding is invalid");
    const row = await allocation(tx, scope, facts);
    if (!row) fail("Generated-output reservation is unavailable");
    const binding = generatedOutputBindingHash({
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      actorId: facts.actorId,
      inputHash: facts.inputHash,
      operation: facts.operation,
      requestedBytes: expected.toString(),
    });
    if (
      row.actor_id !== facts.actorId ||
      row.input_hash !== facts.inputHash ||
      row.operation !== facts.operation ||
      row.requested_bytes !== expected.toString() ||
      row.binding_hash !== binding ||
      facts.reservationId !== row.reservation_id ||
      facts.reservationKey !== `creative:pilot-output:${facts.jobId}` ||
      facts.reservationBytes !== expected.toString() ||
      !["reserved", "committed", "released"].includes(facts.quotaState)
    )
      fail(
        "Generated-output settlement does not match its original reservation",
      );

    const kind = terminalKind(proof, row.state);
    const effectHash = proofHash(proof, binding);
    const isReplay =
      row.state === "released" ||
      (row.state === "used" && outcome === "capture");
    if (isReplay) {
      const wantedState = outcome === "capture" ? "used" : "released";
      const [current] = rows<{
        kind: string;
        evidence_revision: string;
        result_hash: string;
      }>(
        await tx.execute(sql`
          SELECT kind,evidence_revision,result_hash
          FROM billing_pilot_generated_output_effects
          WHERE id=${row.current_effect_id} AND allocation_id=${row.id}
        `),
      );
      if (
        row.state !== wantedState ||
        current?.kind !== kind ||
        current.evidence_revision !== proof.receiptId ||
        current.result_hash !== effectHash
      )
        fail(
          "Conflicting generated-output terminal evidence requires reconciliation",
        );
      await terminalEvidence.projectTerminal(
        tx,
        proof,
        outcome === "capture" ? "committed" : "released",
      );
      return {
        reservationId: row.reservation_id,
        workspaceId: facts.workspaceId,
        jobId: facts.jobId,
        state: row.state,
        requestedBytes: row.requested_bytes,
        actualBytes: row.actual_bytes,
        receiptId: proof.receiptId,
      };
    }

    if (
      row.state !== "held" &&
      !(row.state === "used" && outcome === "release")
    )
      fail("Generated-output reservation is terminal");
    if (
      outcome === "capture" &&
      (proof.kind !== "captured_output" || !("object" in proof))
    )
      fail(
        "Output capture requires verified successful provider and object receipts",
      );
    if (outcome === "release" && proof.kind === "captured_output")
      fail("Successful output evidence cannot release its reservation");

    const actual =
      proof.kind === "captured_output"
        ? BigInt(proof.object.byteSize)
        : BigInt(0);
    if (actual > expected)
      fail("Generated output exceeds its approved byte hold");
    if (outcome === "capture" && actual < BigInt(1))
      fail("Generated output must have a positive measured byte size");
    const auditTransition = kind;
    const auditId = await appendAuditReturningId(tx, {
      workspaceId: identityWorkspaceId(facts.workspaceId),
      actorUserId: null,
      actorKind: "system",
      action: "billing.pilot.generated_output_transition",
      targetType: "job",
      targetId: facts.jobId,
      metadata: { transition: auditTransition },
    });
    const effectId = randomUUID();
    const providerRequestId =
      "provider" in proof ? proof.provider.providerJobId : null;
    const objectFields = "object" in proof ? proof.object : null;
    const noOutputEffectId =
      proof.kind === "never_dispatched"
        ? proof.dispatchExclusionReceiptId
        : proof.kind === "terminal_no_output"
          ? proof.receiptId
          : null;
    const deletionEffectId =
      "deletionReceiptIds" in proof
        ? (proof.deletionReceiptIds[0] ?? null)
        : null;
    await tx.execute(sql`
      INSERT INTO billing_pilot_generated_output_effects(
        id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,
        input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,
        binding_hash,object_key,object_version,checksum_sha256,output_effect_id,
        no_output_effect_id,deletion_effect_id,provider_request_id,evidence_revision,
        job_fence,previous_effect_id,previous_version,audit_id,result_hash,
        terminal_receipt_id,terminal_receipt_hash,job_claim_token
      ) VALUES (
        ${effectId},${row.id},${row.reservation_id},${facts.workspaceId},${scope.grantId},
        ${facts.jobId},${facts.actorId},${facts.inputHash},${facts.operation},${kind},
        ${row.state},${outcome === "capture" ? "used" : "released"},${row.requested_bytes},
        ${outcome === "capture" ? actual.toString() : row.actual_bytes},${binding},
        ${objectFields?.objectKey ?? null},${objectFields?.objectVersion ?? null},
        ${objectFields?.checksumSha256 ?? null},${objectFields?.writeReceiptId ?? null},
        ${noOutputEffectId},${deletionEffectId},${providerRequestId},${proof.receiptId},
        ${claim.fence},${row.current_effect_id},${row.version},${auditId},${effectHash},
        ${proof.receiptId},${proof.receiptHash},${claim.leaseToken}
      )
    `);
    const nextState = outcome === "capture" ? "used" : "released";
    const allocationUpdated = rows(
      await tx.execute(sql`
      UPDATE billing_pilot_generated_output_allocations
      SET state=${nextState},actual_bytes=${outcome === "capture" ? actual.toString() : row.actual_bytes},
          current_effect_id=${effectId},version=version+1
      WHERE id=${row.id} AND state=${row.state} AND version=${row.version}
        AND current_effect_id IS NOT DISTINCT FROM ${row.current_effect_id}
      RETURNING id
    `),
    );
    if (allocationUpdated.length !== 1)
      fail("Generated-output allocation changed during terminal settlement");
    if (outcome === "capture") {
      const lineUpdated = rows(
        await tx.execute(sql`
        UPDATE billing_pilot_reservation_lines
        SET held=0,committed=${actual.toString()},released=${(expected - actual).toString()},
            producer_version=1,evidence_revision=${effectId},result_hash=${effectHash},
            resource_id=${facts.jobId},evidence_id=${proof.receiptId},version=version+1
        WHERE reservation_id=${row.reservation_id} AND workspace_id=${facts.workspaceId}
          AND meter='storage.bytes' AND held=${expected.toString()} AND committed=0 AND released=0
        RETURNING reservation_id
      `),
      );
      if (lineUpdated.length !== 1)
        fail("Generated-output hold line changed during capture");
      const reservationUpdated = rows(
        await tx.execute(sql`
        UPDATE billing_pilot_reservations SET state='captured',version=version+1,updated_at=clock_timestamp()
        WHERE id=${row.reservation_id} AND state='held'
        RETURNING id
      `),
      );
      if (reservationUpdated.length !== 1)
        fail("Generated-output reservation changed during capture");
    } else {
      const lineUpdated =
        row.state === "used"
          ? rows(
              await tx.execute(sql`
            UPDATE billing_pilot_reservation_lines
            SET held=0,committed=0,released=requested,producer_version=1,
                evidence_revision=${effectId},result_hash=${effectHash},resource_id=${facts.jobId},
                evidence_id=${proof.receiptId},version=version+1
            WHERE reservation_id=${row.reservation_id} AND workspace_id=${facts.workspaceId}
              AND meter='storage.bytes' AND requested=${expected.toString()} AND held=0
              AND committed=${row.actual_bytes} AND released=${(expected - BigInt(row.actual_bytes ?? "0")).toString()}
            RETURNING reservation_id
          `),
            )
          : rows(
              await tx.execute(sql`
        UPDATE billing_pilot_reservation_lines
        SET held=0,committed=0,released=requested,producer_version=1,
            evidence_revision=${effectId},result_hash=${effectHash},resource_id=${facts.jobId},
            evidence_id=${proof.receiptId},version=version+1
        WHERE reservation_id=${row.reservation_id} AND workspace_id=${facts.workspaceId}
          AND meter='storage.bytes' AND requested=${expected.toString()}
          AND held=${expected.toString()} AND committed=0 AND released=0
        RETURNING reservation_id
      `),
            );
      if (lineUpdated.length !== 1)
        fail("Generated-output reservation line changed during release");
      const reservationState = row.state === "used" ? "captured" : "held";
      const reservationUpdated = rows(
        await tx.execute(sql`
        UPDATE billing_pilot_reservations SET state='released',version=version+1,updated_at=clock_timestamp()
        WHERE id=${row.reservation_id} AND state=${reservationState}
        RETURNING id
      `),
      );
      if (reservationUpdated.length !== 1)
        fail("Generated-output reservation changed during release");
    }
    const used =
      outcome === "capture"
        ? scope.used + actual
        : row.state === "used"
          ? scope.used - BigInt(row.actual_bytes ?? "0")
          : scope.used;
    const held = row.state === "held" ? scope.held - expected : scope.held;
    if (held < BigInt(0) || used + held > scope.limit)
      fail("Pilot storage counters are inconsistent with terminal settlement");
    const updated = rows(
      await tx.execute(sql`
        UPDATE billing_pilot_usage
        SET used=${used.toString()},held=${held.toString()},
            known_used_lower_bound=${used.toString()},known_held_lower_bound=${held.toString()},
            version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
        WHERE grant_id=${scope.grantId} AND workspace_id=${facts.workspaceId}
          AND meter='storage.bytes' AND totals_state='verified'
          AND used=${scope.used.toString()} AND held=${scope.held.toString()}
        RETURNING grant_id
      `),
    );
    if (updated.length !== 1)
      fail("Pilot storage counters changed during terminal settlement");
    await terminalEvidence.projectTerminal(
      tx,
      proof,
      outcome === "capture" ? "committed" : "released",
    );
    return {
      reservationId: row.reservation_id,
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      state: nextState,
      requestedBytes: row.requested_bytes,
      actualBytes: outcome === "capture" ? actual.toString() : row.actual_bytes,
      receiptId: proof.receiptId,
    };
  }

  function assertSame(
    row: Allocation,
    facts: GeneratedOutputIntent,
    expectedBytes: bigint,
  ) {
    const binding = generatedOutputBindingHash({
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      actorId: facts.actorId,
      inputHash: facts.inputHash,
      operation: facts.operation,
      requestedBytes: expectedBytes.toString(),
    });
    if (
      row.actor_id !== facts.actorId ||
      row.input_hash !== facts.inputHash ||
      row.operation !== facts.operation ||
      row.requested_bytes !== expectedBytes.toString() ||
      row.binding_hash !== binding ||
      row.state !== "held" ||
      row.effect_kind !== "hold" ||
      facts.reservationId !== row.reservation_id ||
      facts.reservationKey !== `creative:pilot-output:${facts.jobId}` ||
      facts.reservationBytes !== expectedBytes.toString() ||
      facts.quotaState !== "reserved"
    )
      fail("Generated-output reservation replay changed job binding");
  }

  async function lookup(
    tx: AppTx,
    context: WorkspaceContext,
    locator: GeneratedOutputLocator,
  ): Promise<GeneratedOutputReservation | null> {
    const scope = await prefix(tx, locator.workspaceId, false, context);
    const facts = await evidence.lockIntent(tx, locator);
    const expected = validate(facts, locator, context);
    const row = await allocation(tx, scope, facts);
    if (!row) return null;
    assertSame(row, facts, expected);
    return {
      reservationId: row.reservation_id,
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      requestedBytes: row.requested_bytes,
      state: "held",
    };
  }

  const api: BillingGeneratedOutputQuota & BillingGeneratedOutputTerminalQuota =
    {
      async lockAdmissionScopeInTransaction(tx, context) {
        await prefix(tx, context.workspaceId, true, context);
      },
      async holdInTransaction(tx, context, locator) {
        const scope = await prefix(tx, locator.workspaceId, true, context);
        const facts = await evidence.lockIntent(tx, locator);
        const requested = validate(facts, locator, context);
        const prior = await allocation(tx, scope, facts);
        if (prior) {
          assertSame(prior, facts, requested);
          return {
            reservationId: prior.reservation_id,
            workspaceId: facts.workspaceId,
            jobId: facts.jobId,
            requestedBytes: prior.requested_bytes,
            state: "held" as const,
          };
        }
        if (
          facts.executionState !== "queued" ||
          facts.settlementState !== "reserved" ||
          facts.quotaState !== "none" ||
          facts.reservationId !== null ||
          facts.reservationKey !== null ||
          facts.reservationBytes !== null
        )
          fail(
            "Generated-output hold requires a persisted reserved job without a prior Pilot hold",
          );
        if (scope.used + scope.held + requested > scope.limit)
          throw new BillingError(
            "ENTITLEMENT_DENIED",
            "Workspace storage capacity would be exceeded",
          );
        const reservationId = randomUUID();
        const allocationId = randomUUID();
        const operationId = randomUUID();
        const key = `creative:pilot-output:${facts.jobId}`;
        const bindingHash = generatedOutputBindingHash({
          workspaceId: facts.workspaceId,
          jobId: facts.jobId,
          actorId: facts.actorId,
          inputHash: facts.inputHash,
          operation: facts.operation,
          requestedBytes: requested.toString(),
        });
        const intentJson = {
          actorId: facts.actorId,
          jobId: facts.jobId,
          inputHash: facts.inputHash,
          operation: facts.operation,
          outputCount: 1,
          requestedBytes: requested.toString(),
          bindingHash,
        };
        await tx.execute(
          sql`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash) VALUES(${reservationId},${scope.grantId},${facts.workspaceId},'creative',${operationId},${facts.jobId},${key},${JSON.stringify(intentJson)}::jsonb,${bindingHash},${PILOT_POLICY_HASH})`,
        );
        await tx.execute(
          sql`INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held) VALUES(${reservationId},${facts.workspaceId},'storage.bytes',${requested.toString()},${requested.toString()})`,
        );
        await tx.execute(
          sql`INSERT INTO billing_pilot_generated_output_allocations(id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,requested_bytes,actual_bytes,state,binding_hash,current_effect_id,version) VALUES(${allocationId},${reservationId},${facts.workspaceId},${scope.grantId},${facts.jobId},${facts.actorId},${facts.inputHash},${facts.operation},${requested.toString()},NULL,'held',${bindingHash},NULL,0)`,
        );
        const auditId = await appendAuditReturningId(tx, {
          workspaceId: identityWorkspaceId(facts.workspaceId),
          actorUserId: userId(facts.actorId),
          actorKind: "user",
          action: "billing.pilot.generated_output_transition",
          targetType: "job",
          targetId: facts.jobId,
          metadata: { transition: "hold" },
        });
        const effectId = randomUUID();
        await tx.execute(
          sql`INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES(${effectId},${allocationId},${reservationId},${facts.workspaceId},${scope.grantId},${facts.jobId},${facts.actorId},${facts.inputHash},${facts.operation},'hold',NULL,'held',${requested.toString()},NULL,${bindingHash},'1',0,NULL,0,${auditId},${bindingHash})`,
        );
        await tx.execute(
          sql`UPDATE billing_pilot_generated_output_allocations SET current_effect_id=${effectId},version=version+1 WHERE id=${allocationId}`,
        );
        const updated = rows(
          await tx.execute(
            sql`UPDATE billing_pilot_usage SET used=${scope.used.toString()},held=${(scope.held + requested).toString()},known_used_lower_bound=${scope.used.toString()},known_held_lower_bound=${(scope.held + requested).toString()},version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()) WHERE grant_id=${scope.grantId} AND workspace_id=${facts.workspaceId} AND meter='storage.bytes' AND totals_state='verified' AND used=${scope.used.toString()} AND held=${scope.held.toString()} RETURNING grant_id`,
          ),
        );
        if (updated.length !== 1)
          fail("Pilot storage counters changed during generated-output hold");
        await evidence.attachReservation(
          tx,
          facts,
          reservationId,
          requested.toString(),
        );
        return {
          reservationId,
          workspaceId: facts.workspaceId,
          jobId: facts.jobId,
          requestedBytes: requested.toString(),
          state: "held" as const,
        };
      },
      lookupInTransaction: lookup,
      async lockScopeInTransaction(tx, capability, claim) {
        await terminalPrefix(tx, capability, claim.workspaceId);
      },
      async captureInTransaction(tx, capability, claim) {
        return terminal(tx, capability, claim, "capture");
      },
      async releaseInTransaction(tx, capability, claim) {
        return terminal(tx, capability, claim, "release");
      },
    };
  return api;
}
