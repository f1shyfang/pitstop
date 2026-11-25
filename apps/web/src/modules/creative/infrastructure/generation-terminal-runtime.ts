import { createPilotCreativeAdmissionFactory } from "@/modules/billing/infrastructure/pilot-creative-action-runtime";
import {
  createPilotCreativeOriginalTerminal,
  lockOriginalPilotCreativeScope,
} from "@/modules/billing/infrastructure/pilot-creative-action-terminal";
import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { canonicalizeConfiguredBillingInput } from "@/modules/billing/application/consumer-contracts";
import { lockSettlementScopeInTransaction } from "@/modules/billing/application/credit-ledger";
import type { GeneratedOutputClaim } from "@/modules/billing/application/generated-output-terminal";
import {
  type BillingConsumerRuntimeOptions,
  createBillingConsumerRuntime,
} from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingPilotGeneratedOutputQuota } from "@/modules/billing/infrastructure/pilot-generated-output-quota";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import type { GenerationJob } from "../application/generation-jobs";
import {
  GenerationUnavailableError,
  generationBillingInputs,
} from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import {
  createCreativeGeneratedOutputTerminalEvidenceBinding,
  finalizeCreativeGeneratedOutputTerminalInTransaction,
  withCreativePilotTerminalProofScope,
} from "./generated-output-terminal-evidence";
import { createCreativePilotGeneratedOutputEvidenceBinding } from "./pilot-generated-output-evidence";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}

type ClaimInput = {
  job: GenerationJob;
  leaseToken: string;
  claimFence: number;
};

function claimFor(input: ClaimInput): GeneratedOutputClaim {
  if (
    !input.leaseToken ||
    !Number.isSafeInteger(input.claimFence) ||
    input.claimFence < 1 ||
    input.job.claimFence !== input.claimFence
  )
    throw new GenerationUnavailableError(
      "Current generation claim is required.",
    );
  return {
    workspaceId: input.job.workspaceId,
    jobId: input.job.id,
    leaseToken: input.leaseToken,
    fence: input.claimFence,
  };
}

/** Owns the transaction spanning original credits, shared bytes and deliverability. */
export function createGenerationTerminalRuntime(options: {
  database: Pick<AppDb, "transaction">;
  capability: () => ServiceCapability;
  billingOptions?: Omit<
    BillingConsumerRuntimeOptions,
    "resolveCreativeBillingTerminalEvidence"
  >;
}) {
  const evidence = createCreativeGeneratedOutputTerminalEvidenceBinding();
  const pilotActions = createPilotCreativeAdmissionFactory();
  const originalPilotTerminal = createPilotCreativeOriginalTerminal();
  const quota = createBillingPilotGeneratedOutputQuota(
    createCreativePilotGeneratedOutputEvidenceBinding(),
    evidence,
  );
  const billing = createBillingConsumerRuntime({
    ...options.billingOptions,
    async resolveCreativeBillingTerminalEvidence(tx, input, capability) {
      const [operation] = rows<{ action: string; units: string }>(
        await tx.execute(sql`SELECT action,units::text FROM billing_operations
          WHERE id=${input.operationId} FOR UPDATE`),
      );
      if (
        !operation ||
        (operation.action !== "creative.static" &&
          operation.action !== "creative.video")
      )
        throw new GenerationUnavailableError(
          "Original credit binding is missing.",
        );
      const proof = await evidence.lockTerminal(
        tx,
        capability,
        input.claim,
        input.outcome === "captured" ? "capture" : "release",
      );
      if (proof.authority !== "creative_generated_output_receipt_v1")
        throw new GenerationUnavailableError(
          "Original paid settlement requires its credit proof.",
        );
      return {
        ...proof,
        action: operation.action,
        units: operation.units,
        outcome: input.outcome,
      };
    },
  });

  function memberTransaction(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
  }) {
    const context = input.tx.workspaceContext;
    if (
      !input.tx.appTx ||
      !context ||
      context.workspaceId !== input.workspaceId ||
      context.actor.userId !== input.actorId
    )
      throw new GenerationUnavailableError(
        "Authorized member transaction is required for generated output admission.",
      );
    return { tx: input.tx.appTx as AppTx, context };
  }

  const admission = {
    async prepareInTransaction(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
    }) {
      const { tx, context } = memberTransaction(input);
      if (!quota.lockAdmissionScopeInTransaction)
        throw new GenerationUnavailableError(
          "Generated output admission lock is unavailable.",
        );
      await quota.lockAdmissionScopeInTransaction(tx, context);
    },
    async holdInTransaction(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
      jobId: string;
    }) {
      const { tx, context } = memberTransaction(input);
      const held = await quota.holdInTransaction(tx, context, {
        workspaceId: input.workspaceId,
        jobId: input.jobId,
      });
      return {
        reservationId: held.reservationId,
        requestedBytes: held.requestedBytes,
      };
    },
  };

  async function lockCredit(tx: AppTx, input: ClaimInput) {
    if (!input.job.reservationId)
      throw new GenerationUnavailableError(
        "Original credit reservation is missing.",
      );
    const locked = await lockSettlementScopeInTransaction(
      tx,
      input.job.reservationId,
      {
        workspaceId: input.job.workspaceId,
        actorId: input.job.actorId,
      },
    );
    const expectedAction =
      input.job.operation === "video" ? "creative.video" : "creative.static";
    if (!input.job.capabilityVersion || locked.action !== expectedAction)
      throw new GenerationUnavailableError(
        "Generation credit action is mismatched.",
      );
    const expectedHash = createHash("sha256")
      .update(
        canonicalizeConfiguredBillingInput(
          generationBillingInputs({
            inputHash: input.job.inputHash,
            capabilityVersion: input.job.capabilityVersion,
            operation: input.job.operation,
          }),
        ),
      )
      .digest("hex");
    const [binding] = rows<{
      quote_id: string;
      payload_hash: string;
      accepted_operation_id: string;
      billing_quote_id: string;
      input_hash: string;
      consumed_by_job_id: string;
    }>(
      await tx.execute(sql`SELECT o.quote_id,o.payload_hash,b.accepted_operation_id,
        q.billing_quote_id,q.input_hash,q.consumed_by_job_id
      FROM billing_operations o JOIN billing_quotes b ON b.id=o.quote_id
      JOIN creative_quotes q ON q.id=${input.job.quoteId}
      WHERE o.id=${input.job.reservationId}`),
    );
    if (
      !binding ||
      binding.quote_id !== input.job.billingQuoteId ||
      binding.billing_quote_id !== input.job.billingQuoteId ||
      binding.accepted_operation_id !== input.job.reservationId ||
      binding.consumed_by_job_id !== input.job.id ||
      binding.input_hash !== input.job.inputHash ||
      binding.payload_hash !== expectedHash
    )
      throw new GenerationUnavailableError(
        "Original generation quote binding changed.",
      );
    return locked;
  }

  async function isPilot(tx: AppTx, claim: GeneratedOutputClaim) {
    const [row] =
      await tx.execute(sql`SELECT to_jsonb(q)->>'generation_funding_protocol' AS protocol
      FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
      WHERE j.workspace_id=${claim.workspaceId}::uuid AND j.id=${claim.jobId}::uuid`);
    if (!row)
      throw new GenerationUnavailableError(
        "Original generation job is unavailable.",
      );
    if (row.protocol !== null && row.protocol !== "pilot_creative_v1")
      throw new GenerationUnavailableError(
        "Generation funding protocol is unavailable.",
      );
    return row.protocol === "pilot_creative_v1";
  }

  async function settlePilot(
    tx: AppTx,
    capability: ServiceCapability,
    input: ClaimInput,
    claim: GeneratedOutputClaim,
    outcome: "capture" | "release",
  ) {
    const original = await lockOriginalPilotCreativeScope(
      tx,
      capability,
      claim,
    );
    await quota.lockScopeInTransaction(tx, capability, claim);
    const proof = await evidence.lockTerminal(tx, capability, claim, outcome);
    if (
      proof.authority !== "creative_generated_output_receipt_v2" ||
      proof.pilotFunding.operationId !== input.job.pilotActionOperationId ||
      proof.intent.actorId !== input.job.actorId ||
      proof.intent.inputHash !== input.job.inputHash ||
      ("provider" in proof &&
        proof.provider.modelVersion !== input.job.capabilityVersion)
    )
      throw new GenerationUnavailableError(
        "Original Pilot generation proof changed.",
      );
    if (outcome === "capture") {
      if (proof.kind !== "captured_output" || !quota.captureInTransaction)
        throw new GenerationUnavailableError(
          "Verified Pilot output capture is unavailable.",
        );
      await quota.captureInTransaction(tx, capability, claim);
      await originalPilotTerminal.settleOriginalInTransaction(
        tx,
        capability,
        claim,
      );
      await finalizeCreativeGeneratedOutputTerminalInTransaction(
        tx,
        proof,
        "captured",
      );
      return;
    }
    if (!quota.releaseInTransaction)
      throw new GenerationUnavailableError(
        "Verified Pilot output release is unavailable.",
      );
    await quota.releaseInTransaction(tx, capability, claim);
    if (proof.kind === "deleted_output") {
      if (original.job.action_state !== "captured")
        throw new GenerationUnavailableError(
          "Delivered Pilot action cannot be refunded by deletion.",
        );
      await finalizeCreativeGeneratedOutputTerminalInTransaction(
        tx,
        proof,
        "storage_deleted",
      );
      return;
    }
    if (original.job.action_state === "captured")
      throw new GenerationUnavailableError(
        "Captured Pilot output cannot be refunded.",
      );
    await originalPilotTerminal.settleOriginalInTransaction(
      tx,
      capability,
      claim,
    );
    await finalizeCreativeGeneratedOutputTerminalInTransaction(
      tx,
      proof,
      "released",
    );
  }

  async function settle(input: ClaimInput, outcome: "capture" | "release") {
    const claim = claimFor(input);
    const capability = options.capability();
    assertServiceCapability(capability, "creative.jobs.run");
    await options.database.transaction(async (tx) => {
      if (await isPilot(tx, claim))
        return withCreativePilotTerminalProofScope(tx, capability, claim, () =>
          settlePilot(tx, capability, input, claim, outcome),
        );
      await quota.lockScopeInTransaction(tx, capability, claim);
      const credit = await lockCredit(tx, input);
      const proof = await evidence.lockTerminal(tx, capability, claim, outcome);
      if (proof.authority !== "creative_generated_output_receipt_v1")
        throw new GenerationUnavailableError(
          "Original paid settlement requires its credit proof.",
        );
      if (
        "provider" in proof &&
        proof.provider.modelVersion !== input.job.capabilityVersion
      )
        throw new GenerationUnavailableError(
          "Provider evidence differs from the approved model version.",
        );
      if (proof.billingOperationId !== input.job.reservationId)
        throw new GenerationUnavailableError(
          "Original credit operation changed.",
        );
      if (outcome === "capture") {
        if (proof.kind !== "captured_output" || !quota.captureInTransaction)
          throw new GenerationUnavailableError(
            "Verified output capture is unavailable.",
          );
        await quota.captureInTransaction(tx, capability, claim);
        await billing.generation.captureTerminal(
          tx,
          {
            kind: "service",
            context: {
              workspaceId: workspaceId(proof.intent.workspaceId),
              initiatorUserId: userId(proof.intent.actorId),
              role: "member",
              service: capability,
            },
          },
          { operationId: proof.billingOperationId, claim },
        );
        await finalizeCreativeGeneratedOutputTerminalInTransaction(
          tx,
          proof,
          "captured",
        );
        return;
      }
      if (!quota.releaseInTransaction)
        throw new GenerationUnavailableError(
          "Verified output release is unavailable.",
        );
      await quota.releaseInTransaction(tx, capability, claim);
      if (proof.kind === "deleted_output") {
        if (credit.state !== "captured")
          throw new GenerationUnavailableError(
            "Delivered output credit binding changed.",
          );
        await finalizeCreativeGeneratedOutputTerminalInTransaction(
          tx,
          proof,
          "storage_deleted",
        );
        return;
      }
      if (credit.state === "captured")
        throw new GenerationUnavailableError(
          "Captured delivery credits cannot be refunded by cleanup.",
        );
      await billing.generation.releaseTerminal(
        tx,
        {
          kind: "service",
          context: {
            workspaceId: workspaceId(proof.intent.workspaceId),
            initiatorUserId: userId(proof.intent.actorId),
            role: "member",
            service: capability,
          },
        },
        { operationId: proof.billingOperationId, claim },
      );
      await finalizeCreativeGeneratedOutputTerminalInTransaction(
        tx,
        proof,
        "released",
      );
    });
  }

  const settlement = {
    async assertHeld(input: ClaimInput) {
      const claim = claimFor(input);
      const capability = options.capability();
      assertServiceCapability(capability, "creative.jobs.run");
      await options.database.transaction(async (tx) => {
        if (await isPilot(tx, claim)) {
          const original = await lockOriginalPilotCreativeScope(
            tx,
            capability,
            claim,
          );
          await quota.lockScopeInTransaction(tx, capability, claim);
          const [held] =
            await tx.execute(sql`SELECT j.actor_id,j.input_hash,q.capability_version,a.state AS allocation_state,j.output_quota_state,
            billing_pilot_creative_assert_bound(j.workspace_id,j.pilot_action_operation_id) AS valid
            FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
            JOIN billing_pilot_generated_output_allocations a ON a.workspace_id=j.workspace_id AND a.job_id=j.id
              AND a.reservation_id::text=j.output_quota_reservation_id AND a.actor_id=j.actor_id AND a.input_hash=j.input_hash
            WHERE j.workspace_id=${claim.workspaceId}::uuid AND j.id=${claim.jobId}::uuid
              AND j.lease_token=${claim.leaseToken}::uuid AND j.claim_fence=${claim.fence} AND j.lease_until>clock_timestamp() FOR UPDATE OF j,a`);
          if (
            !held ||
            held.valid !== true ||
            held.actor_id !== input.job.actorId ||
            held.input_hash !== input.job.inputHash ||
            held.capability_version !== input.job.capabilityVersion ||
            held.allocation_state !== "held" ||
            held.output_quota_state !== "reserved" ||
            original.job.action_state !== "held" ||
            original.job.operation_id !== input.job.pilotActionOperationId
          )
            throw new GenerationUnavailableError(
              "Held Pilot generation admission is unavailable.",
            );
          if (original.job.execution_state === "queued") {
            await requireServiceWorkspaceInTransaction(
              tx,
              capability,
              {
                workspaceId: claim.workspaceId,
                initiatorUserId: String(original.job.actor_id),
              },
              "member",
            );
            if (original.grant.state !== "active")
              throw new GenerationUnavailableError(
                "Pilot generation admission is inactive.",
              );
          }
          return;
        }
        await quota.lockScopeInTransaction(tx, capability, claim);
        const credit = await lockCredit(tx, input);
        const [job] = rows<{
          actor_id: string;
          execution_state: string;
          input_hash: string;
          output_quota_reservation_id: string;
          output_quota_key: string;
          output_quota_bytes: string;
          allocation_state: string;
        }>(
          await tx.execute(sql`SELECT j.actor_id,j.execution_state,j.input_hash,
              j.output_quota_reservation_id,j.output_quota_key,j.output_quota_bytes::text,
              a.state AS allocation_state
            FROM creative_jobs j
            JOIN billing_pilot_generated_output_allocations a
              ON a.workspace_id=j.workspace_id AND a.job_id=j.id
              AND a.reservation_id::text=j.output_quota_reservation_id
              AND a.actor_id=j.actor_id AND a.input_hash=j.input_hash
              AND a.requested_bytes=j.output_quota_bytes
            WHERE j.workspace_id=${claim.workspaceId} AND j.id=${claim.jobId}
              AND j.lease_token=${claim.leaseToken} AND j.lease_until>clock_timestamp()
              AND j.claim_fence=${claim.fence} AND j.output_quota_state='reserved'
            FOR UPDATE OF j,a`),
        );
        if (
          !job ||
          job.actor_id !== input.job.actorId ||
          job.input_hash !== input.job.inputHash ||
          job.output_quota_key !== `creative:pilot-output:${claim.jobId}` ||
          job.allocation_state !== "held" ||
          credit.state !== "reserved"
        )
          throw new GenerationUnavailableError(
            "Held generation admission is unavailable.",
          );
        if (job.execution_state === "queued") {
          await requireServiceWorkspaceInTransaction(
            tx,
            capability,
            { workspaceId: claim.workspaceId, initiatorUserId: job.actor_id },
            "member",
          );
          const [grant] = rows<{ state: string }>(
            await tx.execute(sql`SELECT state FROM billing_pilot_grants
              WHERE workspace_id=${claim.workspaceId}`),
          );
          if (grant?.state !== "active")
            throw new GenerationUnavailableError(
              "Pilot generation admission is inactive.",
            );
        }
      });
    },
    capture: (input: ClaimInput) => settle(input, "capture"),
    release: (input: ClaimInput) => settle(input, "release"),
  };
  return { admission, settlement, billing, quota, pilotActions };
}
