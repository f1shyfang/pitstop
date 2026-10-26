import { createHash, randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PublishingError } from "../domain/errors";
import { appendPublishingAudit } from "../infrastructure/audit";
import { PublishingRepository } from "../infrastructure/repository";
import { createDurableCredentialVault } from "../infrastructure/secrets";
import type { ProviderName } from "../infrastructure/transport";
import {
  type CandidateMetadata,
  oauthCandidateMetadataSchema,
} from "./oauth-candidates";
import { newOAuthState } from "./oauth-maintenance";
import type {
  BillingPort,
  ConnectionProtocolPort,
  KeyringPort,
  OwnerConnectionCapacityEvidence,
} from "./ports";

const requestedScopes: Readonly<Record<ProviderName, readonly string[]>> = {
  tiktok: ["user.info.basic", "video.publish", "video.upload"],
  instagram: [
    "instagram_basic",
    "instagram_content_publish",
    "pages_show_list",
    "pages_read_engagement",
  ],
  youtube: ["https://www.googleapis.com/auth/youtube.upload"],
  linkedin: ["openid", "profile", "w_member_social", "w_organization_social"],
};

type WithOwner = <T>(
  actor: Actor,
  workspaceId: string,
  run: (tx: AppTx, context: WorkspaceContext) => Promise<T>,
) => Promise<T>;

export type OAuthConnectionDependencies = Readonly<{
  withOwner: WithOwner;
  billing: BillingPort | null;
  keyring: KeyringPort | null;
  protocol(provider: ProviderName): ConnectionProtocolPort;
  redirectUri(workspaceId: string, provider: ProviderName): string;
  resolveStateBinding(stateHash: string): Promise<{
    workspaceId: string;
    actorUserId: string;
    provider: string;
  } | null>;
  now?: () => Date;
}>;

function requireProvider(provider: string): ProviderName {
  if (
    provider === "tiktok" ||
    provider === "instagram" ||
    provider === "youtube" ||
    provider === "linkedin"
  )
    return provider;
  throw new PublishingError("VALIDATION_ERROR", "Provider is invalid.");
}

function requiredPorts(dependencies: OAuthConnectionDependencies) {
  if (!dependencies.billing)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Publishing connection capacity is unavailable.",
    );
  if (!dependencies.keyring)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Credential encryption is unavailable.",
    );
  return {
    billing: dependencies.billing,
    vault: createDurableCredentialVault(dependencies.keyring, {
      ...(dependencies.now ? { now: dependencies.now } : {}),
    }),
  };
}

function ownerCapacityEvidence(
  flow: {
    id: string;
    operationId: string | null;
    reservationId: string | null;
    provider: string;
    providerResultId: string | null;
    connectionVersion: number | null;
  },
  workspaceId: string,
  initiatorUserId: string,
  connectionId: string,
  connectionVersion = flow.connectionVersion,
): OwnerConnectionCapacityEvidence {
  if (
    !flow.operationId ||
    !flow.reservationId ||
    !flow.providerResultId ||
    !flow.connectionVersion ||
    !connectionVersion
  )
    throw new PublishingError(
      "CONFLICT",
      "OAuth capacity evidence requires owner reconciliation.",
    );
  return {
    operationId: flow.operationId,
    oauthOperationId: flow.id,
    workspaceId,
    initiatorUserId,
    connectionId,
    reservationId: flow.reservationId,
    provider: flow.provider,
    providerResultId: flow.providerResultId,
    connectionVersion,
  };
}

export function createOAuthConnectionService(
  dependencies: OAuthConnectionDependencies,
) {
  const now = dependencies.now ?? (() => new Date());

  async function start(actor: Actor, workspaceId: string, rawProvider: string) {
    const provider = requireProvider(rawProvider);
    const { billing } = requiredPorts(dependencies);
    const flowId = randomUUID();
    const connectionId = randomUUID();
    const state = newOAuthState();
    const redirectUri = dependencies.redirectUri(workspaceId, provider);
    const authorizationUrl = dependencies
      .protocol(provider)
      .buildAuthorizationUrl({
        state: state.value,
        redirectUri,
        scopes: requestedScopes[provider],
      });
    const expiresAt = new Date(now().getTime() + 10 * 60_000);
    await dependencies.withOwner(actor, workspaceId, async (tx, context) => {
      await billing.requirePublishingEntitlementInTransaction(tx, context);
      const reservation = await billing.reserveSocialConnectionInTransaction(
        tx,
        context,
        { connectionId, reservationKey: connectionId },
      );
      if (
        reservation.connectionId !== connectionId ||
        reservation.state === "live"
      )
        throw new PublishingError(
          "CONFLICT",
          "Connection capacity reservation is inconsistent.",
        );
      await new PublishingRepository(tx, context.workspaceId).createOAuthFlow({
        id: flowId,
        operationId: randomUUID(),
        reservationId: reservation.allocationId,
        actorUserId: actor.userId,
        provider,
        stateHash: state.hash,
        reservationKey: connectionId,
        expiresAt,
      });
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.connection.changed",
        targetType: "account",
        targetId: connectionId,
        metadata: { state: "reconnect_required" },
      });
    });
    return {
      authorizationUrl: authorizationUrl.toString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  async function finishCandidateDiscovery(
    actor: Actor,
    workspaceId: string,
    flow: {
      id: string;
      reservationKey: string;
      operationId: string | null;
      reservationId: string | null;
      providerResultId: string | null;
      connectionVersion: number | null;
    },
    provider: ProviderName,
    accounts: Awaited<ReturnType<ConnectionProtocolPort["discoverAccounts"]>>,
  ) {
    const { billing, vault } = requiredPorts(dependencies);
    return dependencies.withOwner(actor, workspaceId, async (tx, context) => {
      const repository = new PublishingRepository(tx, context.workspaceId);
      const current = await repository.getOAuthFlow(flow.id);
      if (current?.status !== "exchanging")
        throw new PublishingError(
          "CONFLICT",
          "OAuth callback is no longer active.",
        );
      if (accounts.length === 0) {
        const providerResult = {
          id: randomUUID(),
          digest: createHash("sha256").update("[]").digest("hex"),
          verifiedAt: now(),
        };
        if (
          !(await repository.transitionOAuthFlow({
            flowId: flow.id,
            expectedStatus: "exchanging",
            status: "abandoned",
            providerResult,
          }))
        )
          throw new PublishingError(
            "CONFLICT",
            "OAuth callback is no longer active.",
          );
        const currentFlow = await repository.getOAuthFlow(flow.id);
        if (!currentFlow)
          throw new PublishingError(
            "CONFLICT",
            "OAuth result was not persisted.",
          );
        await billing.failOwnerConnectionInTransaction(
          tx,
          context,
          ownerCapacityEvidence(
            currentFlow,
            context.workspaceId,
            actor.userId,
            flow.reservationKey,
          ),
        );
        return { status: "no_accounts" as const, candidates: [] };
      }
      const metadata: CandidateMetadata[] = [];
      for (const candidate of accounts) {
        const credentialSubjectRef = `${flow.id}:${createHash("sha256")
          .update(candidate.providerSubject)
          .digest("hex")
          .slice(0, 32)}`;
        const credential = await vault.store(
          tx,
          {
            workspaceId: context.workspaceId,
            provider,
            purpose: "publishing",
            subjectRef: credentialSubjectRef,
          },
          candidate.credential,
          { actorUserId: actor.userId, actorKind: "user" },
        );
        metadata.push({
          providerSubject: candidate.providerSubject,
          displayName: candidate.displayName,
          handle: candidate.handle,
          capabilities: candidate.capabilities,
          credentialRef: credential.credentialRef,
          credentialSubjectRef,
        });
      }
      const providerResult = {
        id: randomUUID(),
        digest: createHash("sha256")
          .update(
            JSON.stringify(
              accounts.map((candidate) => ({
                providerSubject: candidate.providerSubject,
                displayName: candidate.displayName,
                handle: candidate.handle,
                scopes: candidate.credential.scopes,
                capabilities: candidate.capabilities,
              })),
            ),
          )
          .digest("hex"),
        verifiedAt: now(),
      };
      if (
        !(await repository.transitionOAuthFlow({
          flowId: flow.id,
          expectedStatus: "exchanging",
          status: "selecting",
          leaseUntil: null,
          candidateMetadata: metadata,
          providerResult,
        }))
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth callback is no longer active.",
        );
      return {
        status: "selecting" as const,
        flowId: flow.id,
        candidates: metadata.map(
          ({ providerSubject, displayName, handle, capabilities }) => ({
            providerSubject,
            displayName,
            handle,
            capabilities,
          }),
        ),
      };
    });
  }

  async function callback(
    actor: Actor,
    rawProvider: string,
    input: { state: string; code: string },
  ) {
    const provider = requireProvider(rawProvider);
    const { billing } = requiredPorts(dependencies);
    if (
      input.state.length < 20 ||
      input.state.length > 256 ||
      input.code.length < 1 ||
      input.code.length > 4096
    )
      throw new PublishingError(
        "VALIDATION_ERROR",
        "OAuth callback is invalid.",
      );
    const stateHash = createHash("sha256").update(input.state).digest("hex");
    const binding = await dependencies.resolveStateBinding(stateHash);
    if (
      !binding ||
      binding.actorUserId !== actor.userId ||
      binding.provider !== provider
    )
      throw new PublishingError("NOT_FOUND", "OAuth request was not found.");
    const workspaceId = binding.workspaceId;
    const claim = await dependencies.withOwner(
      actor,
      workspaceId,
      async (tx, context) => {
        const repository = new PublishingRepository(tx, context.workspaceId);
        const [flow] = await (async () => {
          const row = await repository.findOAuthFlow(stateHash);
          return row ? [row] : [];
        })();
        if (
          !flow ||
          flow.actorUserId !== actor.userId ||
          flow.provider !== provider
        )
          throw new PublishingError(
            "NOT_FOUND",
            "OAuth request was not found.",
          );
        const current = now();
        const claimed = await repository.claimOAuthFlow({
          stateHash,
          actorUserId: actor.userId,
          provider,
          now: current,
          leaseUntil: new Date(current.getTime() + 30_000),
        });
        if (!claimed)
          throw new PublishingError(
            "CONFLICT",
            "OAuth callback was already used or expired.",
          );
        return claimed;
      },
    );
    let candidates: Awaited<
      ReturnType<ConnectionProtocolPort["discoverAccounts"]>
    >;
    try {
      const protocol = dependencies.protocol(provider);
      const grant = await protocol.exchangeCode({
        code: input.code,
        redirectUri: dependencies.redirectUri(workspaceId, provider),
      });
      candidates = await protocol.discoverAccounts(grant);
    } catch (error) {
      const status =
        error instanceof Error &&
        "effect" in error &&
        error.effect === "definite_no_effect"
          ? "abandoned"
          : "exchange_unknown";
      await dependencies.withOwner(actor, workspaceId, async (tx, context) => {
        const repository = new PublishingRepository(tx, context.workspaceId);
        const updated = await repository.transitionOAuthFlow({
          flowId: claim.id,
          expectedStatus: "exchanging",
          status,
          leaseUntil: null,
        });
        if (updated && status === "abandoned") {
          const failureResult = {
            id: randomUUID(),
            digest: createHash("sha256")
              .update("provider-definite-no-effect")
              .digest("hex"),
            verifiedAt: now(),
          };
          if (
            !(await repository.transitionOAuthFlow({
              flowId: claim.id,
              expectedStatus: "abandoned",
              status: "abandoned",
              providerResult: failureResult,
            }))
          )
            throw new PublishingError(
              "CONFLICT",
              "OAuth failure result changed.",
            );
          const failed = await repository.getOAuthFlow(claim.id);
          if (!failed)
            throw new PublishingError(
              "CONFLICT",
              "OAuth failure was not persisted.",
            );
          await billing.failOwnerConnectionInTransaction(
            tx,
            context,
            ownerCapacityEvidence(
              failed,
              context.workspaceId,
              actor.userId,
              claim.reservationKey,
            ),
          );
        }
      });
      if (status === "abandoned")
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "Provider authorization was rejected; reconnect to try again.",
        );
      throw new PublishingError(
        "CONFLICT",
        "Provider authorization outcome is unknown; do not retry this code.",
      );
    }
    return finishCandidateDiscovery(
      actor,
      workspaceId,
      claim,
      provider,
      candidates,
    );
  }

  async function deny(actor: Actor, rawProvider: string, state: string) {
    const provider = requireProvider(rawProvider);
    const { billing } = requiredPorts(dependencies);
    if (state.length < 20 || state.length > 256)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "OAuth callback is invalid.",
      );
    const stateHash = createHash("sha256").update(state).digest("hex");
    const binding = await dependencies.resolveStateBinding(stateHash);
    if (
      !binding ||
      binding.actorUserId !== actor.userId ||
      binding.provider !== provider
    )
      throw new PublishingError("NOT_FOUND", "OAuth request was not found.");
    const workspaceId = binding.workspaceId;
    return dependencies.withOwner(actor, workspaceId, async (tx, context) => {
      const repository = new PublishingRepository(tx, context.workspaceId);
      const flow = await repository.findOAuthFlow(stateHash);
      if (
        !flow ||
        flow.actorUserId !== actor.userId ||
        flow.provider !== provider
      )
        throw new PublishingError("NOT_FOUND", "OAuth request was not found.");
      if (
        flow.status !== "pending" ||
        flow.expiresAt.getTime() <= now().getTime()
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth request is no longer active.",
        );
      if (
        !(await repository.transitionOAuthFlow({
          flowId: flow.id,
          expectedStatus: "pending",
          status: "abandoned",
        }))
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth request is no longer active.",
        );
      const denialResult = {
        id: randomUUID(),
        digest: createHash("sha256").update("user-denied-oauth").digest("hex"),
        verifiedAt: now(),
      };
      if (
        !(await repository.transitionOAuthFlow({
          flowId: flow.id,
          expectedStatus: "abandoned",
          status: "abandoned",
          providerResult: denialResult,
        }))
      )
        throw new PublishingError("CONFLICT", "OAuth denial result changed.");
      const denied = await repository.getOAuthFlow(flow.id);
      if (!denied)
        throw new PublishingError(
          "CONFLICT",
          "OAuth denial was not persisted.",
        );
      await billing.failOwnerConnectionInTransaction(
        tx,
        context,
        ownerCapacityEvidence(
          denied,
          context.workspaceId,
          actor.userId,
          flow.reservationKey,
        ),
      );
      return { status: "denied" as const };
    });
  }

  async function select(
    actor: Actor,
    workspaceId: string,
    flowId: string,
    providerSubject: string,
  ) {
    const { billing, vault } = requiredPorts(dependencies);
    return dependencies.withOwner(actor, workspaceId, async (tx, context) => {
      const repository = new PublishingRepository(tx, context.workspaceId);
      const flow = await repository.getOAuthFlow(flowId);
      if (!flow || flow.actorUserId !== actor.userId)
        throw new PublishingError(
          "NOT_FOUND",
          "OAuth selection was not found.",
        );
      const parsedMetadata = oauthCandidateMetadataSchema.safeParse(
        flow.candidateMetadata,
      );
      const metadata = parsedMetadata.success ? parsedMetadata.data : [];
      const chosen = metadata.find(
        (candidate) => candidate.providerSubject === providerSubject,
      );
      if (!chosen)
        throw new PublishingError(
          "NOT_FOUND",
          "Account candidate was not found.",
        );
      if (
        flow.status === "complete" &&
        (await repository.findAccount(flow.reservationKey))
      )
        return { accountId: flow.reservationKey, replay: true };
      if (
        flow.status !== "selecting" ||
        flow.expiresAt.getTime() <= now().getTime()
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth selection is no longer available.",
        );
      const provider = requireProvider(flow.provider);
      const stored = await vault.load(
        tx,
        {
          workspaceId: context.workspaceId,
          provider,
          purpose: "publishing",
          subjectRef: chosen.credentialSubjectRef,
        },
        chosen.credentialRef,
        { actorUserId: actor.userId, actorKind: "user" },
      );
      if (!stored)
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "Selected provider credential is unavailable.",
        );
      const accountCredential = await vault.store(
        tx,
        {
          workspaceId: context.workspaceId,
          provider,
          purpose: "publishing",
          subjectRef: flow.reservationKey,
        },
        stored.payload,
        { actorUserId: actor.userId, actorKind: "user" },
      );
      await repository.createConnectedAccount({
        id: flow.reservationKey,
        provider,
        providerSubject: chosen.providerSubject,
        displayName: chosen.displayName,
        handle: chosen.handle,
        grantedScopes: stored.payload.scopes as string[],
        modeCapabilities: { ...chosen.capabilities },
        credentialId: accountCredential.credentialRef,
      });
      if (
        !(await repository.transitionOAuthFlow({
          flowId,
          expectedStatus: "selecting",
          status: "selecting",
          selectedAccountId: flow.reservationKey,
        }))
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth selection is no longer available.",
        );
      await billing.confirmOwnerConnectionInTransaction(
        tx,
        context,
        ownerCapacityEvidence(
          flow,
          context.workspaceId,
          actor.userId,
          flow.reservationKey,
        ),
      );
      for (const candidate of metadata) {
        await vault.revoke(
          tx,
          {
            workspaceId: context.workspaceId,
            provider,
            purpose: "publishing",
            subjectRef: candidate.credentialSubjectRef,
          },
          candidate.credentialRef,
          { actorUserId: actor.userId, actorKind: "user" },
        );
      }
      if (
        !(await repository.transitionOAuthFlow({
          flowId,
          expectedStatus: "selecting",
          status: "complete",
        }))
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth selection is no longer available.",
        );
      return { accountId: flow.reservationKey, replay: false };
    });
  }

  async function candidates(actor: Actor, workspaceId: string, flowId: string) {
    return dependencies.withOwner(actor, workspaceId, async (tx, context) => {
      const flow = await new PublishingRepository(
        tx,
        context.workspaceId,
      ).getOAuthFlow(flowId);
      if (!flow || flow.actorUserId !== actor.userId)
        throw new PublishingError(
          "NOT_FOUND",
          "OAuth selection was not found.",
        );
      if (
        flow.status !== "selecting" ||
        flow.expiresAt.getTime() <= now().getTime()
      )
        throw new PublishingError(
          "CONFLICT",
          "OAuth selection is no longer available.",
        );
      const parsed = oauthCandidateMetadataSchema.safeParse(
        flow.candidateMetadata,
      );
      if (!parsed.success)
        throw new PublishingError(
          "CONFLICT",
          "OAuth candidates are unavailable.",
        );
      return {
        flowId: flow.id,
        provider: flow.provider,
        expiresAt: flow.expiresAt.toISOString(),
        candidates: parsed.data.map(
          ({ providerSubject, displayName, handle, capabilities }) => ({
            providerSubject,
            displayName,
            handle,
            capabilities,
          }),
        ),
      };
    });
  }

  async function disconnect(
    actor: Actor,
    workspaceId: string,
    accountId: string,
  ) {
    const { billing, vault } = requiredPorts(dependencies);
    const disconnected = await dependencies.withOwner(
      actor,
      workspaceId,
      async (tx, context) => {
        const repository = new PublishingRepository(tx, context.workspaceId);
        const account = await repository.findAccount(accountId);
        if (!account)
          throw new PublishingError(
            "NOT_FOUND",
            "Connected account was not found.",
          );
        if (account.status !== "connected")
          throw new PublishingError(
            "CONFLICT",
            "Connected account is no longer active.",
          );
        const provider = requireProvider(account.provider);
        const sourceFlow = await repository.getOAuthFlowForAccount(account.id);
        if (!sourceFlow)
          throw new PublishingError(
            "CONFLICT",
            "Connection capacity proof is unavailable for owner reconciliation.",
          );
        let credential: Awaited<ReturnType<typeof vault.load>> = null;
        if (account.credentialId) {
          credential = await vault.load(
            tx,
            {
              workspaceId: context.workspaceId,
              provider,
              purpose: "publishing",
              subjectRef: account.id,
            },
            account.credentialId,
            { actorUserId: actor.userId, actorKind: "user" },
          );
          await vault.revoke(
            tx,
            {
              workspaceId: context.workspaceId,
              provider,
              purpose: "publishing",
              subjectRef: account.id,
            },
            account.credentialId,
            { actorUserId: actor.userId, actorKind: "user" },
          );
        }
        const updatedAccount = await repository.updateAccountStatus(
          account.id,
          "disabled",
          account.connectionVersion,
        );
        if (!updatedAccount)
          throw new PublishingError(
            "CONFLICT",
            "Connected account changed during disconnect.",
          );
        await billing.releaseOwnerConnectionInTransaction(
          tx,
          context,
          ownerCapacityEvidence(
            sourceFlow,
            context.workspaceId,
            actor.userId,
            account.id,
            updatedAccount.connectionVersion,
          ),
        );
        return { provider, token: credential?.payload.accessToken ?? null };
      },
    );
    let revoke: "confirmed" | "unknown" | "not_available" = "not_available";
    if (disconnected.token) {
      try {
        await dependencies
          .protocol(disconnected.provider)
          .revoke({ token: disconnected.token });
        revoke = "confirmed";
      } catch {
        revoke = "unknown";
      }
    }
    return { disconnected: true, providerRevocation: revoke };
  }

  return { start, callback, deny, candidates, select, disconnect };
}
