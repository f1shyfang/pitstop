import "server-only";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import {
  type ConfiguredActionQuoteInput,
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
  createBillingOccupancyMediaStorageAdapter,
  createMediaQuota,
  type MediaQuotaEntitlementPort,
  type MediaQuotaEvidencePort,
  type MediaQuotaReservation,
  type MediaQuotaReserveCommand,
  type MediaQuotaStorageAdapter,
  type VerifiedUploadFacts,
} from "../application/media-quota";
import {
  createPublishingCapacity,
  type PublishingCapacityAuthorization,
  type PublishingCapacityDecision,
  type SocialConnectionEvidence,
} from "../application/publishing-capacity";
import { resolveStorageCapForAuthorizedScope } from "../application/queries";
import type { WorkspaceContext } from "../domain/contracts";
import {
  type BillingIdentityConsumerBoundary,
  createBillingIdentityRuntime,
} from "./identity-runtime";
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

export type BillingConsumerRuntimeOptions = {
  identityServices?: Services;
  identity?: BillingIdentityConsumerBoundary;
  /** Entitlements read the current approved catalog within the supplied transaction. */
  /** Optional test override; production defaults to Billing's approved-catalog resolver. */
  mediaQuotaEntitlements?: MediaQuotaEntitlementPort;
  /** Must read the persisted operation/provider/lease and append terminal audit on this tx. */
  verifyAndAuditTerminalUpload: MediaQuotaEvidencePort["verifyAndAuditTerminalUpload"];
  /** Must read the persisted Publishing operation/connection/lease and append audit on this tx. */
  verifyAndAuditTerminalSocialConnection: PublishingCapacityAuthorization["verifyAndAuditTerminalSocialConnection"];
  /** Intelligence-owned persisted job/provider/lease verifier; mandatory. */
  resolveResearchBillingEvidence: ResearchEvidenceResolver<ConsumerTx>;
  mediaStorage?: MediaQuotaStorageAdapter;
};

function unopenedDatabase(): BillingDatabase {
  return {
    transaction: async () => {
      throw new Error("Billing consumer ports require the caller-owned AppTx");
    },
  } as unknown as BillingDatabase;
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
  const mediaQuotaEntitlements: MediaQuotaEntitlementPort =
    options.mediaQuotaEntitlements ?? {
      resolveStorageCap: (tx, scope) =>
        resolveStorageCapForAuthorizedScope(tx, scope),
    };
  const mediaQuota = createMediaQuota(
    unopenedDatabase(),
    authorization,
    mediaQuotaEntitlements,
    { verifyAndAuditTerminalUpload: options.verifyAndAuditTerminalUpload },
    options.mediaStorage ?? createBillingOccupancyMediaStorageAdapter(),
  );
  const publishing = createPublishingCapacity({
    ...authorization,
    verifyAndAuditTerminalSocialConnection:
      options.verifyAndAuditTerminalSocialConnection,
  });
  const research = createResearchBillingAdapter<ConsumerTx>({
    authorization,
    currentContext: (tx, input) => identity.resolveAuthorizedContext(tx, input),
    resolveResearchBillingEvidence: options.resolveResearchBillingEvidence,
  });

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

  return {
    resolveContext,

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
      reserve: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        command: Omit<MediaQuotaReserveCommand, "workspaceId" | "actorId">,
      ): Promise<{ id: string }> => {
        const context = await resolveContext(tx, principal);
        return mediaQuota.reserveInTransaction(tx, context, command);
      },
      commit: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationId: string,
        actualBytes: bigint | number | string,
      ): Promise<void> =>
        mediaQuota.commitInTransaction(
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
        mediaQuota.releaseInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationId,
        ),
      lookup: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        reservationId: string,
      ): Promise<MediaQuotaReservation | null> =>
        mediaQuota.lookupInTransaction(
          tx,
          await resolveContext(tx, principal),
          reservationId,
        ),
      reconcileVerifiedUpload: (
        tx: ConsumerTx,
        facts: VerifiedUploadFacts,
      ): Promise<void> =>
        mediaQuota.reconcileVerifiedUploadInTransaction(tx, facts),
    },

    publishing: {
      requireEntitlement: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
      ): Promise<PublishingCapacityDecision> =>
        publishing.requirePublishingEntitlementInTransaction(
          tx,
          await resolveContext(tx, principal),
        ),
      reserveConnection: async (
        tx: ConsumerTx,
        principal: BillingConsumerPrincipal,
        input: { connectionId: string; reservationKey: string },
      ) =>
        publishing.reserveSocialConnectionInTransaction(
          tx,
          await resolveContext(tx, principal),
          input,
        ),
      confirmConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing.confirmSocialConnectionInTransaction(tx, evidence),
      failConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing.definitiveSocialConnectionFailureInTransaction(tx, evidence),
      releaseConnection: (
        tx: ConsumerTx,
        evidence: SocialConnectionEvidence,
      ): Promise<void> =>
        publishing.releaseSocialConnectionInTransaction(tx, evidence),
    },

    research,
    researchForService: (serviceContext: ServiceWorkspaceContext) =>
      createServiceResearchBillingAdapter<ConsumerTx>({
        authorization,
        serviceContext,
        resolveServiceContext: (tx, context) =>
          identity.resolveServiceContext(tx, context),
        resolveResearchBillingEvidence: options.resolveResearchBillingEvidence,
      }),
  };
}
