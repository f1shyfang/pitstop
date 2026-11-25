import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  createCreativeGeneratedOutputTerminalEvidenceBinding,
  withCreativePilotTerminalProofScope,
} from "@/modules/creative/infrastructure/generated-output-terminal-evidence";
import type {
  GeneratedOutputClaim,
  PilotGeneratedOutputTerminalProof,
} from "../application/generated-output-terminal";
import type {
  PilotProducerEvidenceCommand,
  PilotProducerEvidenceVerifier,
} from "../application/pilot-ports";
import {
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import { invalidCreativeAction } from "./pilot-creative-action-repository";
import {
  lockPilotSettlementWorkspaceInTransaction,
  settlePilotActionInTransaction,
} from "./pilot-repository";

/** Only immutable locator discovery precedes tenant/grant/usage/producer locks. */
export async function lockOriginalPilotCreativeScope(
  tx: AppTx,
  capability: ServiceCapability,
  raw: GeneratedOutputClaim,
) {
  assertServiceCapability(capability, "creative.jobs.run");
  const claim = Object.freeze({
    workspaceId: raw.workspaceId,
    jobId: raw.jobId,
    leaseToken: raw.leaseToken,
    fence: raw.fence,
  });
  if (
    ![claim.workspaceId, claim.jobId, claim.leaseToken].every(
      (value) =>
        typeof value === "string" &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value),
    ) ||
    !Number.isSafeInteger(claim.fence) ||
    claim.fence < 1
  )
    return invalidCreativeAction();
  await lockPilotSettlementWorkspaceInTransaction(
    tx,
    capability,
    "creative",
    claim.workspaceId,
  );
  const [locator] =
    await tx.execute(sql`SELECT id,grant_id,action FROM billing_pilot_creative_operations
    WHERE workspace_id=${claim.workspaceId}::uuid AND job_id=${claim.jobId}::uuid`);
  if (
    !locator ||
    (locator.action !== "creative.static" &&
      locator.action !== "creative.video")
  )
    return invalidCreativeAction();
  const [grant] =
    await tx.execute(sql`SELECT id,state,policy_hash,policy_version FROM billing_pilot_grants
    WHERE workspace_id=${claim.workspaceId}::uuid AND id=${locator.grant_id}::uuid FOR UPDATE`);
  if (
    !grant ||
    !["active", "revoked"].includes(String(grant.state)) ||
    grant.policy_hash !== PILOT_POLICY_HASH ||
    grant.policy_version !== PILOT_POLICY_VERSION
  )
    return invalidCreativeAction();
  const usage =
    await tx.execute(sql`SELECT meter,meter_limit::text,used::text,held::text,totals_state FROM billing_pilot_usage
    WHERE workspace_id=${claim.workspaceId}::uuid AND grant_id=${grant.id}::uuid AND meter IN (${locator.action},'storage.bytes') ORDER BY meter FOR UPDATE`);
  if (usage.length !== 2) return invalidCreativeAction();
  for (const row of usage) {
    if (
      (row.meter !== locator.action && row.meter !== "storage.bytes") ||
      row.totals_state !== "verified"
    )
      return invalidCreativeAction();
    for (const value of [row.meter_limit, row.used, row.held])
      if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value))
        return invalidCreativeAction();
    const meter = row.meter as
      | "creative.static"
      | "creative.video"
      | "storage.bytes";
    if (
      BigInt(String(row.meter_limit)) !==
        BigInt(PILOT_POLICY.meters[meter].limit) ||
      BigInt(String(row.used)) + BigInt(String(row.held)) >
        BigInt(String(row.meter_limit))
    )
      return invalidCreativeAction();
  }
  const [job] =
    await tx.execute(sql`SELECT j.id,j.actor_id,j.execution_state,j.settlement_state,o.id AS operation_id,o.reservation_id AS action_reservation_id,
    r.state AS action_state,billing_pilot_creative_assert_bound(j.workspace_id,o.id) AS valid
    FROM creative_jobs j JOIN billing_pilot_creative_operations o ON o.workspace_id=j.workspace_id AND o.id=j.pilot_action_operation_id
    JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id
    WHERE j.workspace_id=${claim.workspaceId}::uuid AND j.id=${claim.jobId}::uuid AND j.reservation_id IS NULL
      AND j.lease_token=${claim.leaseToken}::uuid AND j.claim_fence=${claim.fence} AND j.lease_until>clock_timestamp() FOR UPDATE OF j`);
  if (!job || job.valid !== true || job.operation_id !== locator.id)
    return invalidCreativeAction();
  assertServiceCapability(capability, "creative.jobs.run");
  return { claim, job, grant };
}

async function issueOriginalProof(
  tx: AppTx,
  capability: ServiceCapability,
  claim: GeneratedOutputClaim,
): Promise<PilotGeneratedOutputTerminalProof> {
  const { job } = await lockOriginalPilotCreativeScope(tx, capability, claim);
  const outcome =
    job.execution_state === "output_verified"
      ? "capture"
      : ["failed_definitive", "cancelled_confirmed"].includes(
            String(job.execution_state),
          )
        ? "release"
        : null;
  if (!outcome) return invalidCreativeAction();
  const proof =
    await createCreativeGeneratedOutputTerminalEvidenceBinding().lockTerminal(
      tx,
      capability,
      claim,
      outcome,
    );
  if (
    proof.authority !== "creative_generated_output_receipt_v2" ||
    proof.pilotFunding.operationId !== job.operation_id ||
    proof.pilotFunding.reservationId !== job.action_reservation_id ||
    proof.kind === "deleted_output"
  )
    return invalidCreativeAction();
  return proof;
}

/** No outcome, quantity or receipt is accepted from callers; the real Creative issuer reloads all facts. */
export function createPilotCreativeOriginalTerminal() {
  return Object.freeze({
    async settleOriginalInTransaction(
      tx: AppTx,
      capability: ServiceCapability,
      raw: GeneratedOutputClaim,
    ): Promise<void> {
      const claim = Object.freeze({
        workspaceId: raw.workspaceId,
        jobId: raw.jobId,
        leaseToken: raw.leaseToken,
        fence: raw.fence,
      });
      return withCreativePilotTerminalProofScope(
        tx,
        capability,
        claim,
        async () => {
          const original = await issueOriginalProof(tx, capability, claim);
          const verifier: PilotProducerEvidenceVerifier = Object.freeze({
            producer: "creative" as const,
            async verifyPersistedEvidenceInTransaction(
              actualTx: AppTx,
              actualCapability: ServiceCapability,
              command: PilotProducerEvidenceCommand,
            ) {
              if (
                actualTx !== tx ||
                actualCapability !== capability ||
                command.producerOperationId !==
                  original.pilotFunding.operationId ||
                command.reservationId !== original.pilotFunding.reservationId ||
                command.evidenceRevision !== original.receiptId
              )
                return invalidCreativeAction();
              const proof = await issueOriginalProof(tx, capability, claim);
              if (
                proof.receiptId !== original.receiptId ||
                proof.receiptHash !== original.receiptHash
              )
                return invalidCreativeAction();
              const [receipt] = await tx.execute(
                sql`SELECT receipt_sequence::text FROM creative_generation_receipts WHERE workspace_id=${claim.workspaceId}::uuid AND job_id=${claim.jobId}::uuid AND id=${proof.receiptId}::uuid`,
              );
              const version = Number(receipt?.receipt_sequence);
              if (!Number.isSafeInteger(version) || version < 1)
                return invalidCreativeAction();
              const captured = proof.kind === "captured_output";
              if (
                !captured &&
                proof.kind !== "never_dispatched" &&
                proof.kind !== "terminal_no_output"
              )
                return invalidCreativeAction();
              return {
                producer: "creative" as const,
                producerOperationId: proof.pilotFunding.operationId,
                lines: [
                  {
                    meter: proof.pilotFunding.action,
                    originallyHeld: "1",
                    approvedGrowth: "0",
                    committed: captured ? "1" : "0",
                    released: captured ? "0" : "1",
                    stillHeld: "0",
                    resourceId: claim.jobId,
                    evidenceId: proof.receiptId,
                    evidenceRevision: proof.receiptId,
                    producerVersion: version,
                    resultHash: proof.receiptHash,
                  },
                ],
              };
            },
          });
          await settlePilotActionInTransaction(
            tx,
            capability,
            {
              reservationId: original.pilotFunding.reservationId,
              producerOperationId: original.pilotFunding.operationId,
              evidenceRevision: original.receiptId,
            },
            { creative: verifier },
          );
        },
      );
    },
  });
}
