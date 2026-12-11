import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceWorkspaceReconciliationContext,
  type PlanningReconciliationLocator,
  type ServiceWorkspaceReconciliationContext,
} from "@/lib/jobs/planning-reconciliation";
import {
  assertServiceCapability,
  assertServiceWorkspaceSettlementContext,
  type PlanningSettlementServiceLocator,
  type ServiceWorkspaceContext,
  type ServiceWorkspaceSettlementContext,
} from "@/lib/jobs/service";
import {
  type ConfiguredActionQuote,
  canonicalizeConfiguredBillingInput,
} from "../application/consumer-contracts";
import type {
  BillingAuthorizationPort,
  LockedCreditSettlementScope,
  ReserveCommand,
} from "../application/credit-ledger";
import type {
  PlanningBillingConsumer,
  PlanningReconciliationCommand,
  PlanningReconciliationVerifier,
  PlanningReservationRequest,
  PlanningSettlementCommand,
  PlanningSettlementVerifier,
  VerifiedPlanningReconciliationEvidence,
  VerifiedPlanningSettlementEvidence,
} from "../application/planning-consumer-contract";
import { BillingError, type WorkspaceContext } from "../domain/contracts";

type Transaction = AppTx &
  Parameters<BillingAuthorizationPort["authorizeOperation"]>[0];

type OriginalCreditOperation = LockedCreditSettlementScope &
  Readonly<{
    quoteId: string;
    quoteInputHash: string;
    catalogVersion: string;
  }>;

export type PlanningBillingAdapterDependencies = Readonly<{
  authorization: BillingAuthorizationPort;
  resolveServiceContext(
    tx: Transaction,
    principal: ServiceWorkspaceContext,
  ): Promise<WorkspaceContext>;
  issueQuote(
    tx: Transaction,
    context: WorkspaceContext,
    inputs: Record<string, unknown>,
  ): Promise<ConfiguredActionQuote<"planning.relay">>;
  reserveCredits(
    tx: Transaction,
    context: WorkspaceContext,
    command: ReserveCommand,
  ): Promise<{
    operationId: string;
    state: string;
    units: string;
    replay: boolean;
  }>;
  lockSettlementScope(
    tx: Transaction,
    operationId: string,
    expected: Readonly<{ workspaceId: string; actorId: string }>,
  ): Promise<LockedCreditSettlementScope>;
  settleCredits(
    tx: Transaction,
    outcome: "captured" | "released",
    operationId: string,
    evidence: Readonly<{ evidenceId: string; authority: string }>,
    scope: LockedCreditSettlementScope,
  ): Promise<unknown>;
  verifyPlanningEvidence?: PlanningSettlementVerifier;
  verifyPlanningReconciliationEvidence?: PlanningReconciliationVerifier;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const INTEGER = /^(0|[1-9]\d{0,15})$/;
const IDEMPOTENCY = /^[a-zA-Z0-9:_-]{16,128}$/;

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function rows<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object" && "rows" in value) {
    const result = (value as { rows?: unknown }).rows;
    if (Array.isArray(result)) return result as T[];
  }
  throw new TypeError("Billing driver returned an unsupported row shape");
}

function invalid(message: string): never {
  throw new BillingError("INVALID_INPUT", message);
}

function forbidden(message: string): never {
  throw new BillingError("FORBIDDEN", message);
}

function unavailable(message: string): never {
  throw new BillingError("RECONCILIATION_PENDING", message, true);
}

function validFence(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function assertReconciliationEvidenceMatches(
  evidence: VerifiedPlanningReconciliationEvidence,
  input: PlanningReconciliationCommand,
  principal: ServiceWorkspaceReconciliationContext,
  operation: OriginalCreditOperation,
) {
  const { attemptFence } = input;
  const { evidenceHash, ...evidencePayload } = evidence;
  if (
    evidence.authority !== "planning_relay_reconciliation_v1" ||
    evidence.workspaceId !== input.workspaceId ||
    evidence.workspaceId !== principal.workspaceId ||
    evidence.requestId !== input.requestId ||
    evidence.requestId !== principal.requestId ||
    evidence.attemptId !== input.attemptId ||
    evidence.attemptId !== principal.attemptId ||
    evidence.attemptFence !== attemptFence ||
    evidence.operationId !== input.operationId ||
    evidence.operationId !== principal.operationId ||
    evidence.providerOperationId !== input.providerOperationId ||
    evidence.providerOperationId !== principal.providerOperationId ||
    evidence.originalActorId !== principal.initiatorUserId ||
    evidence.originalActorId !== operation.actorId ||
    evidence.action !== "planning.relay" ||
    evidence.action !== operation.action ||
    evidence.quoteId !== operation.quoteId ||
    evidence.catalogVersion !== operation.catalogVersion ||
    evidence.billingUnits !== operation.units ||
    evidence.billingInputHash !== operation.quoteInputHash ||
    evidence.clientOperationId !== `${input.requestId}:${attemptFence}` ||
    !UUID.test(evidence.dispatchIntentReceiptId) ||
    !SHA256.test(evidence.dispatchIntentReceiptHash) ||
    !UUID.test(evidence.providerObservationReceiptId) ||
    !SHA256.test(evidence.providerObservationReceiptHash) ||
    !["pending", "unknown"].includes(evidence.providerStatus) ||
    !evidence.providerId.trim() ||
    evidence.providerId.length > 120 ||
    !evidence.providerVersion.trim() ||
    evidence.providerVersion.length > 120 ||
    !evidence.modelId.trim() ||
    evidence.modelId.length > 120 ||
    !evidence.modelVersion.trim() ||
    evidence.modelVersion.length > 120 ||
    !SHA256.test(evidence.authenticatedIdentityHash) ||
    !SHA256.test(evidence.requestInputHash) ||
    (evidence.brandSnapshotHash !== null &&
      !SHA256.test(evidence.brandSnapshotHash)) ||
    (evidence.brandKnowledgeRevision !== null &&
      (!Number.isSafeInteger(evidence.brandKnowledgeRevision) ||
        evidence.brandKnowledgeRevision < 0)) ||
    !SHA256.test(evidenceHash) ||
    hash(canonicalizeConfiguredBillingInput(evidencePayload)) !== evidenceHash
  )
    forbidden(
      "Planning reconciliation evidence does not match the original Billing operation",
    );
}

function assertReservationRequest(
  principal: ServiceWorkspaceContext,
  input: PlanningReservationRequest,
) {
  if (
    !UUID.test(input.workspaceId) ||
    !UUID.test(input.requestId) ||
    !UUID.test(input.attemptId) ||
    !UUID.test(input.initiatorUserId) ||
    principal.workspaceId !== input.workspaceId ||
    principal.initiatorUserId !== input.initiatorUserId ||
    !Number.isSafeInteger(input.attemptNumber) ||
    input.attemptNumber < 1 ||
    input.attemptNumber > 3 ||
    !validFence(input.attemptFence) ||
    !UUID.test(input.requestLeaseToken) ||
    !Number.isFinite(Date.parse(input.requestLeaseExpiresAt)) ||
    !SHA256.test(input.requestInputHash) ||
    (input.brandSnapshotHash !== null &&
      !SHA256.test(input.brandSnapshotHash)) ||
    (input.brandKnowledgeRevision !== null &&
      (!Number.isSafeInteger(input.brandKnowledgeRevision) ||
        input.brandKnowledgeRevision < 0)) ||
    !IDEMPOTENCY.test(input.idempotencyKey) ||
    input.idempotencyKey !== `${input.requestId}:${input.attemptNumber}` ||
    !input.quoteInputs ||
    typeof input.quoteInputs !== "object" ||
    Array.isArray(input.quoteInputs)
  )
    invalid("Planning reservation binding is invalid");
}

function assertEvidenceMatches(
  evidence: VerifiedPlanningSettlementEvidence,
  input: PlanningSettlementCommand,
  principal: ServiceWorkspaceSettlementContext,
  operation: OriginalCreditOperation,
) {
  const locator = input.locator;
  if (
    evidence.authority !== "planning_relay_receipt_v1" ||
    evidence.workspaceId !== locator.workspaceId ||
    evidence.requestId !== locator.requestId ||
    evidence.attemptId !== locator.attemptId ||
    evidence.attemptFence !== locator.attemptFence ||
    evidence.outboxId !== locator.outboxId ||
    evidence.outboxFence !== locator.outboxFence ||
    evidence.reservationId !== locator.reservationId ||
    evidence.operationId !== input.operationId ||
    evidence.operationId !== locator.reservationId ||
    evidence.originalActorId !== principal.initiatorUserId ||
    evidence.originalActorId !== operation.actorId ||
    evidence.action !== "planning.relay" ||
    evidence.action !== operation.action ||
    evidence.quoteId !== operation.quoteId ||
    evidence.catalogVersion !== operation.catalogVersion ||
    evidence.billingUnits !== operation.units ||
    evidence.billingInputHash !== operation.quoteInputHash ||
    !SHA256.test(evidence.requestInputHash) ||
    (evidence.brandSnapshotHash !== null &&
      !SHA256.test(evidence.brandSnapshotHash)) ||
    (evidence.brandKnowledgeRevision !== null &&
      (!Number.isSafeInteger(evidence.brandKnowledgeRevision) ||
        evidence.brandKnowledgeRevision < 0)) ||
    evidence.causalReceiptIds.length === 0 ||
    evidence.causalReceiptIds.some((id) => !UUID.test(id)) ||
    evidence.receiptHashes.length !== evidence.causalReceiptIds.length ||
    evidence.receiptHashes.some((hash) => !SHA256.test(hash)) ||
    !SHA256.test(evidence.evidenceHash)
  )
    forbidden(
      "Planning settlement evidence does not match its original Billing operation",
    );
}

export function createPlanningBillingAdapter(
  dependencies: PlanningBillingAdapterDependencies,
): PlanningBillingConsumer {
  async function readOriginalOperation(
    tx: Transaction,
    operationId: string,
  ): Promise<OriginalCreditOperation> {
    const [row] = rows<OriginalCreditOperation>(
      await tx.execute(sql`
        SELECT o.id AS "operationId",o.account_id AS "accountId",
               o.workspace_id AS "workspaceId",o.actor_id AS "actorId",
               o.action,o.units::text AS units,o.state,
               o.quote_id AS "quoteId",q.input_hash AS "quoteInputHash",
               q.catalog_version AS "catalogVersion"
          FROM billing_operations o
          JOIN billing_quotes q ON q.id=o.quote_id
         WHERE o.id=${operationId} AND o.action='planning.relay'
      `),
    );
    if (!row) unavailable("Original Planning Billing operation is unavailable");
    return row;
  }

  return {
    async reserveInTransaction(tx, principal, input) {
      if ("authority" in principal)
        forbidden("Settlement authority cannot authorize a new reservation");
      assertServiceCapability(principal.service, "planning.jobs.run");
      assertReservationRequest(principal, input);
      if (!dependencies.verifyPlanningEvidence)
        unavailable("Planning receipt verification is not configured");
      const context = await dependencies.resolveServiceContext(tx, principal);
      if (
        context.workspaceId !== input.workspaceId ||
        context.actorId !== input.initiatorUserId
      )
        forbidden(
          "Planning reservation is outside the current service membership",
        );

      const billingScope =
        await dependencies.authorization.lockAuthorizedBillingScope(
          tx,
          context,
        );
      await dependencies.authorization.authorizeOperation(
        tx,
        context,
        billingScope.accountId,
      );
      await tx.execute(
        sql`SELECT id FROM billing_accounts WHERE id=${billingScope.accountId} FOR UPDATE`,
      );
      const payloadHash = hash(
        canonicalizeConfiguredBillingInput(input.quoteInputs),
      );
      const [existing] = rows<{
        operationId: string;
        workspaceId: string;
        actorId: string;
        state: string;
        units: string;
        quoteId: string;
        inputHash: string;
        catalogVersion: string;
      }>(
        await tx.execute(sql`
          SELECT o.id AS "operationId",o.workspace_id AS "workspaceId",
                 o.actor_id AS "actorId",o.state,o.units::text AS units,
                 q.id AS "quoteId",q.input_hash AS "inputHash",
                 q.catalog_version AS "catalogVersion"
            FROM billing_operations o
            JOIN billing_quotes q ON q.id=o.quote_id
           WHERE o.account_id=${billingScope.accountId}
             AND o.workspace_id=${input.workspaceId}
             AND o.actor_id=${input.initiatorUserId}
             AND o.action='planning.relay'
             AND o.idempotency_key=${input.idempotencyKey}
           FOR UPDATE OF o
        `),
      );
      if (existing) {
        if (
          existing.state !== "reserved" ||
          existing.inputHash !== payloadHash ||
          !UUID.test(existing.operationId) ||
          !UUID.test(existing.quoteId) ||
          !SHA256.test(existing.inputHash) ||
          !INTEGER.test(existing.units) ||
          !existing.catalogVersion
        )
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Planning request attempt is already bound to another Billing operation",
          );
        return {
          operationId: existing.operationId,
          workspaceId: input.workspaceId,
          requestId: input.requestId,
          attemptId: input.attemptId,
          action: "planning.relay",
          catalogVersion: existing.catalogVersion,
          quoteId: existing.quoteId,
          inputHash: existing.inputHash,
          units: existing.units,
          state: "reserved",
        };
      }

      const quote = await dependencies.issueQuote(
        tx,
        context,
        input.quoteInputs,
      );
      if (
        quote.action !== "planning.relay" ||
        !UUID.test(quote.quoteId) ||
        !SHA256.test(quote.inputHash) ||
        !INTEGER.test(quote.units) ||
        !quote.catalogVersion ||
        !Number.isFinite(Date.parse(quote.expiresAt))
      )
        unavailable("Approved Planning quote is incomplete");

      const reserved = await dependencies.reserveCredits(tx, context, {
        action: "planning.relay",
        quoteId: quote.quoteId,
        canonicalPayload: quote.canonicalPayload,
        idempotencyKey: input.idempotencyKey,
        cost: BigInt(quote.units),
      });
      if (
        reserved.state !== "reserved" ||
        reserved.units !== quote.units ||
        !UUID.test(reserved.operationId)
      )
        unavailable("Planning credit reservation could not be verified");

      return {
        operationId: reserved.operationId,
        workspaceId: input.workspaceId,
        requestId: input.requestId,
        attemptId: input.attemptId,
        action: "planning.relay",
        catalogVersion: quote.catalogVersion,
        quoteId: quote.quoteId,
        inputHash: quote.inputHash,
        units: quote.units,
        state: "reserved",
      };
    },

    async settleInTransaction(tx, principal, input) {
      const { locator } = input;
      if (
        !UUID.test(locator.workspaceId) ||
        locator.workspaceId !== principal.workspaceId ||
        !UUID.test(locator.requestId) ||
        !UUID.test(locator.attemptId) ||
        !validFence(locator.attemptFence) ||
        !UUID.test(locator.outboxId) ||
        !validFence(locator.outboxFence) ||
        !UUID.test(locator.outboxLeaseToken) ||
        !UUID.test(locator.reservationId) ||
        input.operationId !== locator.reservationId
      )
        invalid("Planning settlement locator is invalid");
      if (!dependencies.verifyPlanningEvidence)
        unavailable("Planning receipt verification is not configured");

      const identityLocator: PlanningSettlementServiceLocator = {
        workspaceId: locator.workspaceId,
        initiatorUserId: principal.initiatorUserId,
        operationId: input.operationId,
        requestId: locator.requestId,
        attemptId: locator.attemptId,
        outboxId: locator.outboxId,
      };
      assertServiceWorkspaceSettlementContext(tx, principal, identityLocator);
      const scope = await dependencies.lockSettlementScope(
        tx,
        input.operationId,
        {
          workspaceId: locator.workspaceId,
          actorId: principal.initiatorUserId,
        },
      );
      if (
        scope.action !== "planning.relay" ||
        !UUID.test(scope.actorId) ||
        !INTEGER.test(scope.units)
      )
        forbidden("Original reservation is not a Planning Relay operation");
      const operation = await readOriginalOperation(tx, input.operationId);
      if (
        operation.accountId !== scope.accountId ||
        operation.workspaceId !== scope.workspaceId ||
        operation.actorId !== scope.actorId ||
        operation.action !== scope.action ||
        operation.units !== scope.units ||
        !UUID.test(operation.quoteId) ||
        !SHA256.test(operation.quoteInputHash) ||
        !operation.catalogVersion
      )
        forbidden("Original Planning quote binding is invalid");

      const evidence = await dependencies.verifyPlanningEvidence(
        tx,
        locator,
        principal,
      );
      assertEvidenceMatches(evidence, input, principal, operation);
      assertServiceWorkspaceSettlementContext(tx, principal, identityLocator);
      if (evidence.outcome === "delivered") {
        await dependencies.settleCredits(
          tx,
          "captured",
          input.operationId,
          { evidenceId: evidence.evidenceHash, authority: evidence.authority },
          scope,
        );
        return {
          state: "captured",
          operationId: input.operationId,
          receiptId: evidence.evidenceHash,
        };
      }
      if (
        evidence.outcome === "verified_not_dispatched" ||
        evidence.outcome === "verified_terminal_no_delivery"
      ) {
        await dependencies.settleCredits(
          tx,
          "released",
          input.operationId,
          { evidenceId: evidence.evidenceHash, authority: evidence.authority },
          scope,
        );
        return {
          state: "released",
          operationId: input.operationId,
          receiptId: evidence.evidenceHash,
        };
      }
      return {
        state: "retained",
        operationId: input.operationId,
        receiptId: null,
        reason: "unknown",
      };
    },

    async verifyExistingInTransaction(tx, principal, input) {
      if (!dependencies.verifyPlanningReconciliationEvidence)
        unavailable("Planning reconciliation verification is not configured");
      if (
        !UUID.test(input.workspaceId) ||
        input.workspaceId !== principal.workspaceId ||
        !UUID.test(input.requestId) ||
        input.requestId !== principal.requestId ||
        !UUID.test(input.attemptId) ||
        input.attemptId !== principal.attemptId ||
        !validFence(input.attemptFence) ||
        !UUID.test(input.operationId) ||
        input.operationId !== principal.operationId ||
        typeof input.providerOperationId !== "string" ||
        !input.providerOperationId.trim() ||
        input.providerOperationId.length > 200 ||
        input.providerOperationId !== principal.providerOperationId
      )
        invalid("Planning reconciliation locator is invalid");

      const identityLocator: PlanningReconciliationLocator = {
        workspaceId: input.workspaceId,
        initiatorUserId: principal.initiatorUserId,
        operationId: input.operationId,
        requestId: input.requestId,
        attemptId: input.attemptId,
        providerOperationId: input.providerOperationId,
      };
      assertServiceWorkspaceReconciliationContext(
        tx,
        principal,
        identityLocator,
      );
      const scope = await dependencies.lockSettlementScope(
        tx,
        input.operationId,
        {
          workspaceId: input.workspaceId,
          actorId: principal.initiatorUserId,
        },
      );
      if (
        scope.state !== "reserved" ||
        scope.action !== "planning.relay" ||
        !UUID.test(scope.actorId) ||
        !INTEGER.test(scope.units)
      )
        unavailable(
          "Only an existing reserved Planning Relay operation can be reconciled",
        );
      const operation = await readOriginalOperation(tx, input.operationId);
      if (
        operation.state !== "reserved" ||
        operation.accountId !== scope.accountId ||
        operation.workspaceId !== scope.workspaceId ||
        operation.actorId !== scope.actorId ||
        operation.action !== scope.action ||
        operation.units !== scope.units ||
        !UUID.test(operation.quoteId) ||
        !SHA256.test(operation.quoteInputHash) ||
        !operation.catalogVersion
      )
        unavailable(
          "Original Planning Billing hold is unavailable for reconciliation",
        );

      const evidence = await dependencies.verifyPlanningReconciliationEvidence(
        tx,
        input,
        principal,
      );
      assertReconciliationEvidenceMatches(
        evidence,
        input,
        principal,
        operation,
      );
      assertServiceWorkspaceReconciliationContext(
        tx,
        principal,
        identityLocator,
      );
      return Object.freeze({ ...evidence });
    },
  };
}
