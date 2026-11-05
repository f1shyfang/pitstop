import "server-only";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { assertServiceCapability } from "@/lib/jobs/service";
import {
  type ConfiguredActionQuoteInput,
  type ConfiguredBillingAction,
  canonicalizeConfiguredBillingInput,
  type GenerationReservationLookup,
  issueConfiguredActionQuoteInTransaction,
  lookupGenerationReservationInTransaction,
  resolveAnalyticsEntitlementInTransaction,
  type WorkspaceOperationLookupAuthorization,
} from "../application/consumer-contracts";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
  BillingTransaction,
} from "../application/credit-ledger";
import {
  createCreditLedger,
  lockSettlementScopeInTransaction,
} from "../application/credit-ledger";
import type {
  GeneratedOutputClaim,
  GeneratedOutputTerminalProof,
} from "../application/generated-output-terminal";
import {
  createBillingOccupancyMediaStorageAdapter,
  createMediaQuota,
  type MediaQuotaEntitlementPort,
  type MediaQuotaEvidencePort,
  type MediaQuotaReservation,
  type MediaQuotaReserveCommand,
  type MediaQuotaStorageAdapter,
  type VerifiedUploadFacts,
} from "../application/media-quota";
import type {
  PlanningBillingConsumer,
  PlanningReconciliationVerifier,
  PlanningSettlementVerifier,
} from "../application/planning-consumer-contract";
import {
  createPublishingCapacity,
  type OwnerSocialConnectionEvidence,
  type PublishingCapacityAuthorization,
  type PublishingCapacityDecision,
  type SocialConnectionEvidence,
} from "../application/publishing-capacity";
import {
  type PurchaseBinding,
  type PurchaseOrderAuthority,
  reservePurchaseIntentOnAppTx,
} from "../application/purchase-payments";
import { resolveStorageCapForAuthorizedScope } from "../application/queries";
import { BillingError, type WorkspaceContext } from "../domain/contracts";
import {
  type BillingIdentityConsumerBoundary,
  createBillingIdentityRuntime,
} from "./identity-runtime";
import { createPlanningBillingAdapter } from "./planning-billing-adapter";
import {
  createResearchBillingAdapter,
  createServiceResearchBillingAdapter,
  type ResearchEvidenceResolver,
} from "./research-billing-adapter";

type Services = Parameters<typeof createBillingIdentityRuntime>[0];
type IdentityPrincipal = {
  kind: "identity";
  actor: Actor;
  workspaceId: string;
};
type ServicePrincipal = {
  kind: "service";
  context: ServiceWorkspaceContext;
};
export type BillingConsumerPrincipal = IdentityPrincipal | ServicePrincipal;
type ConsumerTx = AppTx & BillingTransaction;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CreativeBillingTerminalEvidence = GeneratedOutputTerminalProof & {
  action: "creative.static" | "creative.video";
  /** Exact reserved credit units confirmed billable by the persisted terminal job. */
  units: string;
  outcome: "captured" | "released";
};

export type MediaRecoveryQuotaClaim = {
  workspaceId: string;
  actorId: string;
  uploadId: string;
  reservationKey: string;
  reservationId: string | null;
  leaseToken: string;
  fence: number;
};
export type BillingConsumerRuntimeOptions = {
  verifyMediaRecoveryScope?: (
    tx: AppTx,
    capability: ServiceWorkspaceContext["service"],
    claim: MediaRecoveryQuotaClaim,
  ) => Promise<{ declaredBytes: string }>;

  identityServices?: Services;
  identity?: BillingIdentityConsumerBoundary;
  /** Entitlements read the current approved catalog within the supplied transaction. */
  /** Optional test override; production defaults to Billing's approved-catalog resolver. */
  mediaQuotaEntitlements?: MediaQuotaEntitlementPort;
  /** Must read the persisted operation/provider/lease and append terminal audit on this tx. */
  verifyAndAuditTerminalUpload?: MediaQuotaEvidencePort["verifyAndAuditTerminalUpload"];
  /** Must read the persisted Publishing operation/connection/lease and append audit on this tx. */
  verifyAndAuditTerminalSocialConnection?: PublishingCapacityAuthorization["verifyAndAuditTerminalSocialConnection"];
  verifyAndAuditOwnerSocialConnection?: NonNullable<
    PublishingCapacityAuthorization["verifyAndAuditOwnerSocialConnection"]
  >;
  /** Intelligence-owned persisted job/provider/lease verifier; mandatory. */
  resolveResearchBillingEvidence?: ResearchEvidenceResolver<ConsumerTx>;
  /** Creative must reload its persisted terminal job/provider/lease proof on this exact AppTx. */
  resolveCreativeBillingEvidence?: (
    tx: ConsumerTx,
    input: {
      operationId: string;
      jobId: string;
      workspaceId: string;
      initiatorUserId: string;
      outcome: "captured" | "released";
    },
    capability: ServiceWorkspaceContext["service"],
  ) => Promise<CreativeBillingTerminalEvidence | null>;
  /** Runner settlement resolver reloads fenced Creative receipts on the supplied AppTx. */
  resolveCreativeBillingTerminalEvidence?: (
    tx: ConsumerTx,
    input: {
      operationId: string;
      claim: GeneratedOutputClaim;
      outcome: "captured" | "released";
    },
    capability: ServiceWorkspaceContext["service"],
  ) => Promise<CreativeBillingTerminalEvidence | null>;
  /** Planning-owned persisted receipt verifier. It runs after Billing locks, on the same AppTx. */
  planningSettlementVerifier?: PlanningSettlementVerifier;
  /** Planning-owned persisted known-operation verifier for read-only GET reconciliation. */
  planningReconciliationVerifier?: PlanningReconciliationVerifier;
  mediaStorage?: MediaQuotaStorageAdapter;
};

function unopenedDatabase(): BillingDatabase {
  return {
    transaction: async () => {
      throw new Error("Billing consumer ports require the caller-owned AppTx");
    },
  } as unknown as BillingDatabase;
}

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

/**
 * Server composition for domain-owned Billing consumers. Every method takes the caller's AppTx,
 * resolves user or service identity on that same transaction, and calls the existing application
 * transaction methods. No method opens a transaction or accepts caller-authored billing proof.
 */
export function createBillingConsumerRuntime(
  options: BillingConsumerRuntimeOptions,
) {
  const identity =
    options.identity ??
    createBillingIdentityRuntime(options.identityServices).consumer;
  const authorization: BillingAuthorizationPort = identity.authorization;
  const creditLedger = createCreditLedger(unopenedDatabase(), authorization);
  const mediaQuotaEntitlements: MediaQuotaEntitlementPort =
    options.mediaQuotaEntitlements ?? {
      resolveStorageCap: (tx, scope) =>
        resolveStorageCapForAuthorizedScope(tx, scope),
    };
  const missingVerifier = (purpose: string): never => {
    throw new BillingError(
      "CONFIGURATION_UNAVAILABLE",
      `${purpose} verification is not configured`,
      true,
    );
  };
  let mediaQuotaInstance: ReturnType<typeof createMediaQuota> | undefined;
  const mediaQuota = () =>
    (mediaQuotaInstance ??= createMediaQuota(
      unopenedDatabase(),
      authorization,
      mediaQuotaEntitlements,
      {
        verifyAndAuditTerminalUpload: (...args) =>
          options.verifyAndAuditTerminalUpload
            ? options.verifyAndAuditTerminalUpload(...args)
            : missingVerifier("Creative upload terminal"),
      },
      options.mediaStorage ?? createBillingOccupancyMediaStorageAdapter(),
    ));
  let publishingInstance:
    | ReturnType<typeof createPublishingCapacity>
    | undefined;
  const publishing = () =>
    (publishingInstance ??= createPublishingCapacity({
      ...authorization,
      verifyAndAuditTerminalSocialConnection: (...args) =>
        options.verifyAndAuditTerminalSocialConnection
          ? options.verifyAndAuditTerminalSocialConnection(...args)
          : missingVerifier("Publishing terminal"),
      verifyAndAuditOwnerSocialConnection: (...args) =>
        options.verifyAndAuditOwnerSocialConnection
          ? options.verifyAndAuditOwnerSocialConnection(...args)
          : missingVerifier("Publishing OAuth"),
    }));
  let researchInstance:
    | ReturnType<typeof createResearchBillingAdapter<ConsumerTx>>
    | undefined;
  const research = () => {
    if (!options.resolveResearchBillingEvidence)
      return missingVerifier("Research usage");
    if (researchInstance) return researchInstance;
    researchInstance = createResearchBillingAdapter<ConsumerTx>({
      authorization,
      currentContext: (tx, input) =>
        identity.resolveAuthorizedContext(tx, input),
      resolveResearchBillingEvidence: options.resolveResearchBillingEvidence,
    });
    return researchInstance;
  };
  let planningInstance: PlanningBillingConsumer | undefined;
  const planning = () =>
    (planningInstance ??= createPlanningBillingAdapter({
      authorization,
      resolveServiceContext: (tx, principal) =>
        identity.resolveServiceContext(tx, principal),
      issueQuote: (tx, context, inputs) =>
        issueConfiguredActionQuoteInTransaction(tx, authorization, context, {
          action: "planning.relay",
          inputs,
        }),
      reserveCredits: (tx, context, command) =>
        creditLedger.reserveInTransaction(tx, context, command),
      lockSettlementScope: (tx, operationId, expected) =>
        lockSettlementScopeInTransaction(tx, operationId, expected),
      settleCredits: (tx, outcome, operationId, evidence, scope) =>
        outcome === "captured"
          ? creditLedger.captureInTransaction(tx, operationId, evidence, scope)
          : creditLedger.releaseInTransaction(tx, operationId, evidence, scope),
      verifyPlanningEvidence: options.planningSettlementVerifier,
      verifyPlanningReconciliationEvidence:
        options.planningReconciliationVerifier,
    }));

  async function resolveContext(
    tx: ConsumerTx,
    principal: BillingConsumerPrincipal,
  ): Promise<WorkspaceContext> {
    if (principal.kind === "identity")
      return identity.resolveAuthorizedContext(tx, {
        workspaceId: principal.workspaceId,
        actorId: principal.actor.userId,
      });
    return identity.resolveServiceContext(tx, principal.context);
  }

  async function settleCreative(
    tx: ConsumerTx,
    principal: ServicePrincipal,
    input: { operationId: string; jobId: string },
    outcome: "captured" | "released",
  ) {
    if (!UUID.test(input.operationId) || !UUID.test(input.jobId))
      throw new BillingError(
        "INVALID_INPUT",
        "Creative settlement identifiers are invalid",
      );
    assertServiceCapability(principal.context.service, "creative.jobs.run");
    if (!options.resolveCreativeBillingEvidence)
      return missingVerifier("Creative generation terminal");
    const locked = await lockSettlementScopeInTransaction(
      tx,
      input.operationId,
      {
        workspaceId: principal.context.workspaceId,
        actorId: principal.context.initiatorUserId,
      },
    );
    if (
      !["creative.static", "creative.video"].includes(locked.action) ||
      !/^(0|[1-9]\d{0,15})$/.test(locked.units)
    )
      throw new BillingError(
        "FORBIDDEN",
        "Creative reservation binding is unavailable",
      );
    const evidence = await options.resolveCreativeBillingEvidence(
      tx,
      {
        operationId: input.operationId,
        jobId: input.jobId,
        workspaceId: principal.context.workspaceId,
        initiatorUserId: principal.context.initiatorUserId,
        outcome,
      },
      principal.context.service,
    );
    if (
      !evidence ||
      evidence.billingOperationId !== input.operationId ||
      evidence.intent.jobId !== input.jobId ||
      evidence.intent.workspaceId !== principal.context.workspaceId ||
      evidence.intent.actorId !== principal.context.initiatorUserId ||
      evidence.action !== locked.action ||
      evidence.units !== locked.units ||
      evidence.outcome !== outcome ||
      evidence.authority !== "creative_generated_output_receipt_v1" ||
      !UUID.test(evidence.receiptId) ||
      !/^[0-9a-f]{64}$/.test(evidence.receiptHash) ||
      !evidence.claim.leaseToken ||
      evidence.claim.workspaceId !== principal.context.workspaceId ||
      evidence.claim.jobId !== input.jobId ||
      !Number.isSafeInteger(evidence.claim.fence) ||
      evidence.claim.fence < 1 ||
      evidence.receiptFence > evidence.claim.fence ||
      evidence.receiptFence < 1 ||
      !Number.isSafeInteger(evidence.receiptFence) ||
      (outcome === "captured" && evidence.kind !== "captured_output") ||
      (outcome === "released" && evidence.kind === "captured_output")
    )
      throw new BillingError(
        "FORBIDDEN",
        "Creative terminal proof does not match its persisted job and service scope",
      );
    const verifiedScope = {
      accountId: locked.accountId,
      workspaceId: locked.workspaceId,
      actorId: locked.actorId,
      action: locked.action,
      units: locked.units,
    };
    return outcome === "captured"
      ? creditLedger.captureInTransaction(
          tx,
          input.operationId,
          { evidenceId: evidence.receiptId, authority: evidence.authority },
          verifiedScope,
        )
      : creditLedger.releaseInTransaction(
          tx,
          input.operationId,
          { evidenceId: evidence.receiptId, authority: evidence.authority },
          verifiedScope,
        );
  }

  async function settleCreativeTerminal(
    tx: ConsumerTx,
    principal: ServicePrincipal,
    input: { operationId: string; claim: GeneratedOutputClaim },
    outcome: "captured" | "released",
  ) {
    if (
      !UUID.test(input.operationId) ||
      !UUID.test(input.claim.jobId) ||
      input.claim.workspaceId !== principal.context.workspaceId ||
      !input.claim.leaseToken ||
      !Number.isSafeInteger(input.claim.fence) ||
      input.claim.fence < 1
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Creative settlement claim is invalid",
      );
    assertServiceCapability(principal.context.service, "creative.jobs.run");
    if (!options.resolveCreativeBillingTerminalEvidence)
      return missingVerifier("Creative generation terminal");
    const locked = await lockSettlementScopeInTransaction(
      tx,
      input.operationId,
      {
        workspaceId: principal.context.workspaceId,
        actorId: principal.context.initiatorUserId,
      },
    );
    if (
      !["creative.static", "creative.video"].includes(locked.action) ||
      !/^(0|[1-9]\d{0,15})$/.test(locked.units)
    )
      throw new BillingError(
        "FORBIDDEN",
        "Creative reservation binding is unavailable",
      );
    const evidence = await options.resolveCreativeBillingTerminalEvidence(
      tx,
      { operationId: input.operationId, claim: input.claim, outcome },
      principal.context.service,
    );
    if (
      !evidence ||
      evidence.billingOperationId !== input.operationId ||
      evidence.claim.workspaceId !== input.claim.workspaceId ||
      evidence.claim.jobId !== input.claim.jobId ||
      evidence.claim.leaseToken !== input.claim.leaseToken ||
      evidence.claim.fence !== input.claim.fence ||
      evidence.intent.workspaceId !== principal.context.workspaceId ||
      evidence.intent.actorId !== principal.context.initiatorUserId ||
      evidence.action !== locked.action ||
      evidence.units !== locked.units ||
      evidence.outcome !== outcome ||
      evidence.authority !== "creative_generated_output_receipt_v1" ||
      evidence.receiptFence > input.claim.fence ||
      evidence.receiptFence < 1 ||
      !Number.isSafeInteger(evidence.receiptFence) ||
      (outcome === "captured" && evidence.kind !== "captured_output") ||
      (outcome === "released" && evidence.kind === "captured_output")
    )
      throw new BillingError(
        "FORBIDDEN",
        "Creative terminal proof does not match its claim",
      );
    const verifiedScope = {
      accountId: locked.accountId,
      workspaceId: locked.workspaceId,
      actorId: locked.actorId,
      action: locked.action,
      units: locked.units,
    };
    return outcome === "captured"
      ? creditLedger.captureInTransaction(
          tx,
          input.operationId,
          { evidenceId: evidence.receiptId, authority: evidence.authority },
          verifiedScope,
        )
      : creditLedger.releaseInTransaction(
          tx,
          input.operationId,
          { evidenceId: evidence.receiptId, authority: evidence.authority },
          verifiedScope,
        );
  }

  return {
    resolveContext,
    planning: planning(),

    quote: async (
      tx: ConsumerTx,
      principal: BillingConsumerPrincipal,
      input: ConfiguredActionQuoteInput,
    ) =>
      issueConfiguredActionQuoteInTransaction(
        tx,
        authorization,
        await resolveContext(tx, principal),
        input,
      ),

    /** Transaction-aware Creative generation facade. Its operation ID is Billing's persisted
     * reservation ID; every method uses the same AppTx supplied by Creative. */
    generation: {
      quote: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        input: ConfiguredActionQuoteInput,
      ) =>
        issueConfiguredActionQuoteInTransaction(
          tx,
          authorization,
          await resolveContext(tx, principal),
          input,
        ),
      reserve: async (
        tx: ConsumerTx,
        principal: IdentityPrincipal,
        input: {
          action: Extract<
            ConfiguredBillingAction,
            "creative.static" | "creative.video"
          >;
          quoteId: string;
          inputs: Record<string, unknown>;
          idempotencyKey: string;
        },
      ) => {
        const context = await resolveContext(tx, principal);
        if (!UUID.test(input.quoteId))
          throw new BillingError(
            "INVALID_INPUT",
            "Generation quote identifier is invalid",
          );
        if (!/^[a-zA-Z0-9:_-]{16,128}$/.test(input.idempotencyKey))
          throw new BillingError(
            "INVALID_INPUT",
            "Generation idempotency key is invalid",
          );
        const quote = rows<{ action: string; units: string }>(
          await tx.execute(sql`
            select action,units::text from billing_quotes where id=${input.quoteId}
          `),
        )[0];
        if (!quote || quote.action !== input.action)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Generation quote is unavailable",
          );
        return creditLedger.reserveInTransaction(tx, context, {
          action: input.action,
          quoteId: input.quoteId,
          canonicalPayload: canonicalizeConfiguredBillingInput(input.inputs),
          idempotencyKey: input.idempotencyKey,
          cost: BigInt(quote.units),
        });
      },
      lookup: async (
        tx: ConsumerTx,
        principal: IdentityPrincipal,
        operationId: string,
      ): Promise<GenerationReservationLookup | null> => {
        const context = await identity.resolveLookupContext(tx, {
          workspaceId: principal.workspaceId,
          actorId: principal.actor.userId,
        });
        return lookupGenerationReservationInTransaction(
          tx,
          identity.operationLookupAuthorization as WorkspaceOperationLookupAuthorization,
          context,
          operationId,
        );
      },
      capture: (
        tx: ConsumerTx,
        principal: ServicePrincipal,
        input: { operationId: string; jobId: string },
      ) => settleCreative(tx, principal, input, "captured"),
      release: (
        tx: ConsumerTx,
        principal: ServicePrincipal,
        input: { operationId: string; jobId: string },
      ) => settleCreative(tx, principal, input, "released"),
      captureTerminal: (
        tx: ConsumerTx,
        principal: ServicePrincipal,
        input: { operationId: string; claim: GeneratedOutputClaim },
      ) => settleCreativeTerminal(tx, principal, input, "captured"),
      releaseTerminal: (
        tx: ConsumerTx,
        principal: ServicePrincipal,
        input: { operationId: string; claim: GeneratedOutputClaim },
      ) => settleCreativeTerminal(tx, principal, input, "released"),
    },

    lookupGenerationReservation: async (
      tx: ConsumerTx,
      principal: IdentityPrincipal,
      operationId: string,
    ): Promise<GenerationReservationLookup | null> => {
      const context = await identity.resolveLookupContext(tx, {
        workspaceId: principal.workspaceId,
        actorId: principal.actor.userId,
      });
      return lookupGenerationReservationInTransaction(
        tx,
        identity.operationLookupAuthorization as WorkspaceOperationLookupAuthorization,
        context,
        operationId,
      );
    },

    /**
     * Provisioning calls this inside its current owner/order AppTx. Identity rechecks the current
     * membership and role on that same transaction; the persisted-order verifier must read and
     * bind the actual order there. This inserts Billing intent + outbox only, with no provider IO.
     */
    reservePurchaseIntentOnAppTx: (
      tx: ConsumerTx,
      principal: IdentityPrincipal,
      binding: PurchaseBinding,
      orderAuthority: PurchaseOrderAuthority,
    ) =>
      reservePurchaseIntentOnAppTx({
        tx,
        identity,
        actor: principal.actor,
        workspaceId: principal.workspaceId,
        binding,
        orderAuthority,
      }),

    analyticsEntitlement: async (
      tx: ConsumerTx,
      principal: BillingConsumerPrincipal,
    ) =>
      resolveAnalyticsEntitlementInTransaction(
        tx,
        authorization,
        await resolveContext(tx, principal),
      ),

    mediaQuota: {
      /** Cleanup lookup retains authority after membership revocation, but only under
       * Creative's exact persisted row lease. It cannot reserve, commit or release. */
      lookupVerifiedRecovery: async (
        tx: ConsumerTx,
        capability: ServiceWorkspaceContext["service"],
        claim: MediaRecoveryQuotaClaim,
      ): Promise<MediaQuotaReservation | null> => {
        assertServiceCapability(capability, "creative.jobs.run");
        if (
          !UUID.test(claim.workspaceId) ||
          !UUID.test(claim.actorId) ||
          !UUID.test(claim.uploadId) ||
          !UUID.test(claim.leaseToken) ||
          !Number.isSafeInteger(claim.fence) ||
          claim.fence < 1 ||
          (claim.reservationId !== null && !UUID.test(claim.reservationId))
        )
          throw new BillingError(
            "INVALID_INPUT",
            "Media recovery scope is invalid",
          );
        if (!options.verifyMediaRecoveryScope)
          return missingVerifier("Creative media recovery");
        const verified = await options.verifyMediaRecoveryScope(
          tx,
          capability,
          claim,
        );
        if (
          !verified ||
          claim.reservationKey !== `creative:upload:${claim.uploadId}`
        )
          throw new BillingError(
            "FORBIDDEN",
            "Media recovery binding is invalid",
          );
        const [reservation] = rows<MediaQuotaReservation>(
          await tx.execute(sql`
          select r.id,r.workspace_id as "workspaceId",r.actor_id as "actorId",r.upload_id as "uploadId",r.reservation_key as "reservationKey",
            r.requested_bytes::text as "requestedBytes",r.actual_bytes::text as "actualBytes",d.deleted_bytes::text as "deletedBytes",
            case when d.reservation_id is not null then 'deleted' else r.state end as state
          from billing_media_quota_reservations r left join billing_media_quota_deletions d on d.workspace_id=r.workspace_id and d.reservation_id=r.id
          where r.workspace_id=${claim.workspaceId} and r.reservation_key=${claim.reservationKey}
        `),
        );
        if (!reservation) {
          if (claim.reservationId)
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Persisted media reservation is unavailable",
              true,
            );
          return null;
        }
        if (
          reservation.actorId !== claim.actorId ||
          reservation.uploadId !== claim.reservationKey ||
          reservation.requestedBytes !== verified.declaredBytes ||
          (claim.reservationId && claim.reservationId !== reservation.id)
        )
          throw new BillingError(
            "FORBIDDEN",
            "Media recovery reservation does not match its upload",
          );
        assertServiceCapability(capability, "creative.jobs.run");
        return reservation;
      },
      lookupByReservationKey: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationKey: string,
      ): Promise<MediaQuotaReservation | null> =>
        mediaQuota().lookupByReservationKeyInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationKey,
        ),
      reserve: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        command: Omit<MediaQuotaReserveCommand, "workspaceId" | "actorId">,
      ): Promise<{ id: string }> => {
        const context = await resolveContext(tx, principal);
        return mediaQuota().reserveInTransaction(tx, context, command);
      },
      commit: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationId: string,
        actualBytes: bigint | number | string,
      ): Promise<void> =>
        mediaQuota().commitInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationId,
          actualBytes,
        ),
      release: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationId: string,
      ): Promise<void> =>
        mediaQuota().releaseInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationId,
        ),
      lookup: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationId: string,
      ): Promise<MediaQuotaReservation | null> =>
        mediaQuota().lookupInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationId,
        ),
      reconcileVerifiedUpload: (
        tx: ConsumerTx,
        facts: VerifiedUploadFacts,
      ): Promise<void> =>
        mediaQuota().reconcileVerifiedUploadInTransaction(tx, facts),
    },

    publishing: {
      requireEntitlement: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
      ): Promise<PublishingCapacityDecision> =>
        publishing().requirePublishingEntitlementInTransaction(
          tx,
          await resolveContext(tx, principal),
        ),
      reserveConnection: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        input: { connectionId: string; reservationKey: string },
      ) =>
        publishing().reserveSocialConnectionInTransaction(
          tx,
          await resolveContext(tx, principal),
          input,
        ),
      confirmConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing().confirmSocialConnectionInTransaction(tx, evidence),
      failConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing().definitiveSocialConnectionFailureInTransaction(
          tx,
          evidence,
        ),
      releaseConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing().releaseSocialConnectionInTransaction(tx, evidence),
      confirmOwnerConnection: async (
        tx: ConsumerTx,
        principal: IdentityPrincipal,
        evidence: OwnerSocialConnectionEvidence,
      ): Promise<void> =>
        publishing().confirmOwnerSocialConnectionInTransaction(
          tx,
          await resolveContext(tx, principal),
          evidence,
        ),
      failOwnerConnection: async (
        tx: ConsumerTx,
        principal: IdentityPrincipal,
        evidence: OwnerSocialConnectionEvidence,
      ): Promise<void> =>
        publishing().failOwnerSocialConnectionInTransaction(
          tx,
          await resolveContext(tx, principal),
          evidence,
        ),
      releaseOwnerConnection: async (
        tx: ConsumerTx,
        principal: IdentityPrincipal,
        evidence: OwnerSocialConnectionEvidence,
      ): Promise<void> =>
        publishing().releaseOwnerSocialConnectionInTransaction(
          tx,
          await resolveContext(tx, principal),
          evidence,
        ),
    },

    get research() {
      return research();
    },
    researchForService: (serviceContext: ServiceWorkspaceContext) =>
      createServiceResearchBillingAdapter<ConsumerTx>({
        authorization,
        serviceContext,
        resolveServiceContext: (tx, context) =>
          identity.resolveServiceContext(tx, context),
        resolveResearchBillingEvidence: (...args) =>
          options.resolveResearchBillingEvidence
            ? options.resolveResearchBillingEvidence(...args)
            : missingVerifier("Research usage"),
      }),
  };
}
