import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  canonicalizeConfiguredBillingInput,
  createResearchUsageBillingPort,
  type ResearchPurpose,
  type ResearchUsageBillingPort,
  type ResearchUsageRequest,
  type VerifiedResearchNonDispatchEvidence,
  type VerifiedResearchUsageEvidence,
} from "../application/consumer-contracts";
import {
  type BillingAuthorizationPort,
  type BillingDatabase,
  type BillingTransaction,
  createCreditLedger,
} from "../application/credit-ledger";
import { BillingError, type WorkspaceContext } from "../domain/contracts";

registerAuditActions("billing", {
  "research.credits_settled": {
    targetType: "billing_operation",
    metadata: {
      outcome: { kind: "enum", values: ["captured", "released"] },
    },
  },
});

/** Current Identity authorization executed against the consumer's supplied AppTx. */
export type ResearchIdentityContextResolver<Tx extends BillingTransaction> = (
  tx: Tx,
  input: Pick<ResearchUsageRequest, "workspaceId" | "actorId">,
) => Promise<WorkspaceContext>;

export type ResearchServiceContextResolver<Tx extends BillingTransaction> = (
  tx: Tx,
  identity: ServiceWorkspaceContext,
) => Promise<WorkspaceContext>;

/**
 * Intelligence owns provider/job truth. It must reload persisted job, provider request, and live
 * lease/fence in the supplied transaction. `provider` and `purpose` bind the exact reservation
 * intent; they are returned by the verifier, never copied from a settlement caller.
 */
export type ResearchBillingEvidence = {
  operationId: string;
  workspaceId: string;
  initiatorUserId: string;
  providerRequestId: string;
  jobId: string;
  evidenceId: string;
  outcome: "billable" | "zero_capture" | "not_dispatched" | "unknown";
  leaseToken: string;
  fenceVersion: number;
  reason?: string;
  units?: string;
  provider: string;
  purpose: ResearchPurpose;
};

export type ResearchEvidenceResolver<Tx extends BillingTransaction> = (
  tx: Tx,
  input: {
    reservationId: string;
    usageReference?: string;
    intent: "capture" | "verified_not_dispatched" | "reconcile";
  },
  capability: ServiceCapability,
) => Promise<ResearchBillingEvidence | null>;

/**
 * Production Research binding. Credit reservation and settlement execute on the exact supplied
 * AppTx. The Intelligence verifier is mandatory; this adapter never accepts caller evidence or
 * a free-form authority string as proof.
 */
export function createResearchBillingAdapter<
  Tx extends BillingTransaction,
>(input: {
  authorization: BillingAuthorizationPort;
  currentContext: ResearchIdentityContextResolver<Tx>;
  resolveResearchBillingEvidence: ResearchEvidenceResolver<Tx>;
  serviceCapability?: () => ServiceCapability;
}): ResearchUsageBillingPort<Tx> {
  const serviceCapability =
    input.serviceCapability ??
    (() => serviceCapabilityForCli("intelligence.jobs.run"));
  // This instance is used only for its supplied-transaction reserve method. Calling its public
  // transaction-opening methods is an explicit programming error.
  const ledger = createCreditLedger(
    {
      transaction: async () => {
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Research billing requires the caller-owned transaction",
          true,
        );
      },
    } as unknown as BillingDatabase,
    input.authorization,
  );

  async function resolve(
    tx: Tx,
    args: Parameters<ResearchEvidenceResolver<Tx>>[1],
  ): Promise<ResearchBillingEvidence> {
    const capability = serviceCapability();
    assertServiceCapability(capability, "intelligence.jobs.run");
    const proof = await input.resolveResearchBillingEvidence(
      tx,
      args,
      capability,
    );
    if (
      !proof ||
      proof.operationId !== args.reservationId ||
      !isUuid(proof.operationId) ||
      !isUuid(proof.workspaceId) ||
      !isUuid(proof.initiatorUserId) ||
      !isUuid(proof.jobId) ||
      !isUuid(proof.evidenceId) ||
      !/^[a-zA-Z0-9:_-]{1,80}$/.test(proof.provider) ||
      !isResearchPurpose(proof.purpose) ||
      !proof.providerRequestId ||
      proof.providerRequestId.length > 256 ||
      !proof.leaseToken ||
      proof.leaseToken.length > 256 ||
      !Number.isSafeInteger(proof.fenceVersion) ||
      proof.fenceVersion < 1 ||
      (args.usageReference !== undefined &&
        proof.providerRequestId !== args.usageReference)
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Intelligence billing proof is unavailable or mismatched",
        true,
      );
    return proof;
  }

  function toUsageEvidence(
    proof: ResearchBillingEvidence,
  ): VerifiedResearchUsageEvidence {
    if (proof.outcome === "unknown" || proof.outcome === "not_dispatched")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Research provider outcome does not authorize usage capture",
        true,
      );
    const zeroReason =
      proof.outcome === "zero_capture" &&
      (proof.reason === "stale" || proof.reason === "cancelled")
        ? proof.reason
        : undefined;
    if (proof.outcome === "zero_capture" && !zeroReason)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Zero-capture evidence must prove stale or cancelled work",
        true,
      );
    return {
      reservationId: proof.operationId,
      operationId: proof.operationId,
      jobId: proof.jobId,
      workspaceId: proof.workspaceId,
      actorId: proof.initiatorUserId,
      provider: proof.provider,
      purpose: proof.purpose,
      usageReference: proof.providerRequestId,
      evidenceId: proof.evidenceId,
      authority: "intelligence.jobs.run",
      outcome: proof.outcome === "billable" ? "usage" : "zero_capture",
      zeroCaptureReason: zeroReason,
      actualUsage: proof.units ?? null,
      proof,
    };
  }

  function toNonDispatchEvidence(
    proof: ResearchBillingEvidence,
  ): VerifiedResearchNonDispatchEvidence {
    if (proof.outcome !== "not_dispatched")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Research job is not verified as undispatched",
        true,
      );
    return {
      reservationId: proof.operationId,
      operationId: proof.operationId,
      jobId: proof.jobId,
      workspaceId: proof.workspaceId,
      actorId: proof.initiatorUserId,
      provider: proof.provider,
      purpose: proof.purpose,
      evidenceId: proof.evidenceId,
      authority: "intelligence.jobs.run",
      outcome: "verified_not_dispatched",
      proof,
    };
  }

  async function settle(
    tx: Tx,
    original:
      | VerifiedResearchUsageEvidence
      | VerifiedResearchNonDispatchEvidence,
    outcome: "captured" | "released",
  ) {
    const usageReference =
      "usageReference" in original ? original.usageReference : undefined;
    const intent =
      outcome === "released" && usageReference === undefined
        ? "verified_not_dispatched"
        : outcome === "released"
          ? "capture"
          : "capture";
    const liveProof = await resolve(tx, {
      reservationId: original.reservationId,
      usageReference,
      intent,
    });
    const live =
      intent === "verified_not_dispatched"
        ? toNonDispatchEvidence(liveProof)
        : toUsageEvidence(liveProof);
    if (!sameEvidence(live, original))
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Research terminal evidence changed before settlement",
        true,
      );
    if (
      outcome === "captured" &&
      !("usageReference" in live && live.outcome === "usage")
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Only verified billable usage can capture credits",
        true,
      );
    if (
      outcome === "released" &&
      !("usageReference" in live && live.outcome === "zero_capture") &&
      !("outcome" in live && live.outcome === "verified_not_dispatched")
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Research proof does not authorize releasing credits",
        true,
      );

    const settleAuthorization: BillingAuthorizationPort = {
      ...input.authorization,
      authorizeSettlement: async (settlementTx, command) => {
        if (
          command.operationId !== live.operationId ||
          command.evidenceId !== live.evidenceId ||
          command.authority !== "intelligence.jobs.run" ||
          command.outcome !== outcome
        )
          throw new BillingError(
            "FORBIDDEN",
            "Research settlement proof scope is invalid",
          );
        // Re-resolve within the ledger's same transaction and service capability boundary.
        const proof = await resolve(settlementTx as Tx, {
          reservationId: live.reservationId,
          usageReference,
          intent,
        });
        const current =
          intent === "verified_not_dispatched"
            ? toNonDispatchEvidence(proof)
            : toUsageEvidence(proof);
        if (!sameEvidence(current, live))
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Research proof lease or fence changed before settlement",
            true,
          );
        const row = rows<{
          account_id: string;
          workspace_id: string;
          link_id: string;
          actor_id: string;
          action: string;
          idempotency_key: string;
          payload_hash: string;
          quote_id: string | null;
          units: string;
          quote_account_id: string | null;
          quote_workspace_id: string | null;
          quote_link_id: string | null;
          quote_actor_id: string | null;
          quote_action: string | null;
          quote_input_hash: string | null;
          quote_units: string | null;
          quote_operation_id: string | null;
        }>(
          await settlementTx.execute(sql`
            select account_id from billing_operations where id=${live.operationId}`),
        )[0];
        if (!row)
          throw new BillingError(
            "FORBIDDEN",
            "Research reservation origin is unavailable",
          );
        await settlementTx.execute(sql`
        select id from billing_accounts where id=${row.account_id} for update`);
        const operation = rows<{
          account_id: string;
          workspace_id: string;
          link_id: string;
          actor_id: string;
          action: string;
          idempotency_key: string;
          payload_hash: string;
          quote_id: string | null;
          units: string;
          quote_account_id: string | null;
          quote_workspace_id: string | null;
          quote_link_id: string | null;
          quote_actor_id: string | null;
          quote_action: string | null;
          quote_input_hash: string | null;
          quote_units: string | null;
          quote_operation_id: string | null;
        }>(
          await settlementTx.execute(sql`
          select o.account_id,o.workspace_id,q.link_id,o.actor_id,o.action,
            o.idempotency_key,o.payload_hash,o.quote_id,o.units::text,
            q.account_id as quote_account_id,q.workspace_id as quote_workspace_id,
            q.link_id as quote_link_id,q.actor_id as quote_actor_id,
            q.action as quote_action,q.input_hash as quote_input_hash,
            q.units::text as quote_units,q.accepted_operation_id as quote_operation_id
          from billing_operations o
          left join billing_quotes q on q.id=o.quote_id
          where o.id=${live.operationId} for update of o`),
        )[0];
        if (!operation || operation.account_id !== row.account_id)
          throw new BillingError(
            "FORBIDDEN",
            "Research reservation origin changed",
          );
        const expectedPayloadHash = createHash("sha256")
          .update(
            canonicalizeConfiguredBillingInput({
              actorId: live.actorId,
              jobId: live.jobId,
              provider: live.provider,
              purpose: live.purpose,
              workspaceId: live.workspaceId,
            }),
          )
          .digest("hex");
        if (
          operation.action !== "intelligence.research" ||
          operation.workspace_id !== live.workspaceId ||
          operation.actor_id !== live.actorId ||
          operation.idempotency_key !== live.jobId ||
          operation.payload_hash !== expectedPayloadHash ||
          !operation.quote_id ||
          operation.quote_account_id !== operation.account_id ||
          operation.quote_workspace_id !== live.workspaceId ||
          operation.quote_link_id !== operation.link_id ||
          operation.quote_actor_id !== live.actorId ||
          operation.quote_action !== "intelligence.research" ||
          operation.quote_input_hash !== expectedPayloadHash ||
          operation.quote_units !== operation.units ||
          operation.quote_operation_id !== live.operationId
        )
          throw new BillingError(
            "FORBIDDEN",
            "Research reservation origin does not match verified evidence",
          );
        return {
          accountId: operation.account_id,
          workspaceId: operation.workspace_id,
        };
      },
    };
    const sameTransactionDb = {
      transaction: <T>(work: (inner: BillingTransaction) => Promise<T>) =>
        work(tx),
    } as BillingDatabase;
    const settlementLedger = createCreditLedger(
      sameTransactionDb,
      settleAuthorization,
    );
    const result =
      outcome === "captured"
        ? await settlementLedger.capture(live.operationId, {
            evidenceId: live.evidenceId,
            authority: "intelligence.jobs.run",
          })
        : await settlementLedger.release(live.operationId, {
            evidenceId: live.evidenceId,
            authority: "intelligence.jobs.run",
          });
    if (!isReplay(result))
      await appendAudit(tx as unknown as AppTx, {
        workspaceId: workspaceId(live.workspaceId),
        actorUserId: null,
        actorKind: "system",
        action: "billing.research.credits_settled",
        targetType: "billing_operation",
        targetId: live.operationId,
        metadata: { outcome },
      });
  }

  return createResearchUsageBillingPort<Tx>({
    authorization: input.authorization,
    resolveAuthorizedContext: input.currentContext,
    reserveCredits: async (tx, command) => {
      const result = await ledger.reserveInTransaction(tx, command.context, {
        action: command.action,
        idempotencyKey: command.jobId,
        canonicalPayload: command.canonicalPayload,
        quoteId: command.quoteId,
        cost: BigInt(command.units),
      });
      return {
        reservationId: result.operationId,
        billable:
          (result.state === "reserved" || result.state === "captured") &&
          BigInt(result.units) > BigInt(0),
      };
    },
    settlement: {
      resolveUsageEvidence: async (tx, reservationId, usageReference) => {
        const proof = await resolve(tx, {
          reservationId,
          usageReference,
          intent: "capture",
        });
        return toUsageEvidence(proof);
      },
      resolveNonDispatchEvidence: async (tx, reservationId) => {
        const proof = await resolve(tx, {
          reservationId,
          intent: "verified_not_dispatched",
        });
        return toNonDispatchEvidence(proof);
      },
      reconcile: async (tx, reservationId) => {
        const proof = await resolve(tx, { reservationId, intent: "reconcile" });
        if (proof.outcome === "unknown") return "unknown";
        if (proof.outcome === "not_dispatched") {
          await settle(tx, toNonDispatchEvidence(proof), "released");
          return "settled";
        }
        const evidence = toUsageEvidence(proof);
        await settle(
          tx,
          evidence,
          evidence.outcome === "zero_capture" ? "released" : "captured",
        );
        return "settled";
      },
      capture: async (tx, evidence) =>
        settle(
          tx,
          evidence,
          evidence.outcome === "zero_capture" ? "released" : "captured",
        ),
      release: async (tx, evidence) => settle(tx, evidence, "released"),
    },
  });
}

/**
 * Bind one request's genuine service workspace context. The context is supplied explicitly by
 * the caller on the same AppTx; it is never read from ambient process state. Workspace and
 * initiator must match the Research request before service authorization runs.
 */
export function createServiceResearchBillingAdapter<
  Tx extends BillingTransaction,
>(input: {
  authorization: BillingAuthorizationPort;
  serviceContext: ServiceWorkspaceContext;
  resolveServiceContext: ResearchServiceContextResolver<Tx>;
  resolveResearchBillingEvidence: ResearchEvidenceResolver<Tx>;
  serviceCapability?: () => ServiceCapability;
}): ResearchUsageBillingPort<Tx> {
  return createResearchBillingAdapter<Tx>({
    authorization: input.authorization,
    serviceCapability: input.serviceCapability,
    resolveResearchBillingEvidence: input.resolveResearchBillingEvidence,
    currentContext: async (tx, request) => {
      if (
        request.workspaceId !== input.serviceContext.workspaceId ||
        request.actorId !== input.serviceContext.initiatorUserId
      )
        throw new BillingError(
          "FORBIDDEN",
          "Research service scope does not match the job.",
        );
      return input.resolveServiceContext(tx, input.serviceContext);
    },
  });
}

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function isReplay(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      "replay" in value &&
      (value as { replay?: unknown }).replay === true,
  );
}

function sameEvidence(
  current: VerifiedResearchUsageEvidence | VerifiedResearchNonDispatchEvidence,
  original: VerifiedResearchUsageEvidence | VerifiedResearchNonDispatchEvidence,
): boolean {
  if (
    current.reservationId !== original.reservationId ||
    current.operationId !== original.operationId ||
    current.jobId !== original.jobId ||
    current.workspaceId !== original.workspaceId ||
    current.actorId !== original.actorId ||
    current.provider !== original.provider ||
    current.purpose !== original.purpose ||
    current.evidenceId !== original.evidenceId ||
    current.authority !== original.authority ||
    current.outcome !== original.outcome
  )
    return false;
  try {
    if (
      canonicalizeConfiguredBillingInput(current.proof) !==
      canonicalizeConfiguredBillingInput(original.proof)
    )
      return false;
  } catch {
    return false;
  }
  if ("usageReference" in original) {
    return (
      "usageReference" in current &&
      current.usageReference === original.usageReference &&
      current.actualUsage === original.actualUsage &&
      current.zeroCaptureReason === original.zeroCaptureReason
    );
  }
  return !("usageReference" in current);
}

function isResearchPurpose(value: unknown): value is ResearchPurpose {
  return [
    "competitor_ads",
    "customer_sources",
    "trend_sources",
    "customer_analysis",
    "trends",
  ].includes(String(value));
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}
