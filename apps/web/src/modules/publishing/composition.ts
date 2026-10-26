import "server-only";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import {
  workspaceId as asWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";
import { createOAuthConnectionService } from "./application/oauth-connections";
import type {
  BillingPort,
  OwnerConnectionCapacityEvidence,
} from "./application/ports";
import type { PublishingMode } from "./contracts";
import { publishingModes } from "./contracts";
import { PublishingError } from "./domain/errors";
import { validateDailyLimit } from "./domain/policy";
import { makeFeedCursor } from "./domain/time";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "./infrastructure/audit";
import { createProviderOAuthProtocol } from "./infrastructure/oauth-protocols";
import { PublishingRepository } from "./infrastructure/repository";
import { publishingOAuthFlows } from "./infrastructure/schema";
import { publishingKeyringFromEnvironment } from "./infrastructure/secrets";
import { createProviderTransport } from "./infrastructure/transport";

type CapacityProofTx = Parameters<
  NonNullable<
    Parameters<
      typeof createBillingConsumerRuntime
    >[0]["verifyAndAuditOwnerSocialConnection"]
  >
>[0];

function asRows<T>(result: unknown): T[] {
  return Array.isArray(result)
    ? (result as T[])
    : ((result as { rows?: T[] }).rows ?? []);
}

async function verifyAndAuditOwnerSocialConnection(
  tx: CapacityProofTx,
  context: Parameters<
    NonNullable<
      Parameters<
        typeof createBillingConsumerRuntime
      >[0]["verifyAndAuditOwnerSocialConnection"]
    >
  >[1],
  evidence: OwnerConnectionCapacityEvidence & {
    action: "attached" | "definite_failure" | "deleted";
  },
) {
  if (
    context.role !== "owner" ||
    context.workspaceId !== evidence.workspaceId ||
    context.actorId !== evidence.initiatorUserId
  )
    throw new Error("Current owner authority does not match OAuth evidence.");
  const [flow] = asRows<{
    actor_user_id: string;
    reservation_key: string;
    reservation_id: string | null;
    provider: string;
    provider_result_id: string | null;
    provider_result_digest: string | null;
    provider_verified_at: Date | null;
    connection_version: number | null;
    selected_account_id: string | null;
    status: string;
  }>(
    await tx.execute(sql`
    select actor_user_id,reservation_key,reservation_id,provider,provider_result_id,
      provider_result_digest,provider_verified_at,connection_version,selected_account_id,status
    from publishing_connections_oauth
    where workspace_id=${evidence.workspaceId} and id=${evidence.oauthOperationId}
      and operation_id=${evidence.operationId} for update`),
  );
  if (
    !flow ||
    flow.actor_user_id !== evidence.initiatorUserId ||
    flow.reservation_key !== evidence.connectionId ||
    flow.reservation_id !== evidence.reservationId ||
    flow.provider !== evidence.provider ||
    flow.provider_result_id !== evidence.providerResultId ||
    (evidence.action !== "deleted" &&
      flow.connection_version !== evidence.connectionVersion) ||
    !flow.provider_result_digest ||
    !flow.provider_verified_at
  )
    throw new Error("Persisted OAuth capacity evidence is incomplete.");

  if (evidence.action === "attached" || evidence.action === "deleted") {
    if (
      flow.selected_account_id !== evidence.connectionId ||
      (evidence.action === "attached" &&
        !["selecting", "complete"].includes(flow.status)) ||
      (evidence.action === "deleted" && flow.status !== "complete")
    )
      throw new Error("OAuth capacity account binding does not match.");
    const [account] = asRows<{
      status: string;
      provider: string;
      credential_id: string | null;
      connection_version: number;
      key_id: string | null;
      expires_at: Date | null;
      revoked_at: Date | null;
    }>(
      await tx.execute(sql`
      select a.status,a.provider,a.credential_id,a.connection_version,
        v.key_id,v.expires_at,v.revoked_at
      from publishing_accounts a
      left join publishing_credential_vault v
        on v.workspace_id=a.workspace_id and v.id=a.credential_id
        and v.provider=a.provider and v.purpose='publishing'
        and v.subject_ref=a.id::text
      where a.workspace_id=${evidence.workspaceId} and a.id=${evidence.connectionId}
      for update of a`),
    );
    const expectedStatus =
      evidence.action === "attached" ? "connected" : "disabled";
    if (
      !account ||
      account.status !== expectedStatus ||
      account.provider !== evidence.provider ||
      account.connection_version !== evidence.connectionVersion ||
      (evidence.action === "attached" &&
        (!account.credential_id ||
          !account.key_id ||
          account.key_id !== process.env.PUBLISHING_KEYRING_ACTIVE_ID ||
          account.revoked_at !== null ||
          !account.expires_at ||
          new Date(account.expires_at).getTime() <= Date.now()))
    )
      throw new Error("OAuth account credential is not in the expected state.");
  } else if (flow.status !== "abandoned" || flow.selected_account_id !== null) {
    throw new Error("OAuth failure is not backed by a terminal flow.");
  }

  const [allocation] = asRows<{
    id: string;
    workspace_id: string;
    account_id: string;
    resource_id: string;
    state: string;
  }>(
    await tx.execute(sql`
      select id,workspace_id,account_id,resource_id,state
      from billing_resource_allocations
      where id=${evidence.reservationId} and domain='publishing'
        and meter='social_connections' for update`),
  );
  if (
    !allocation ||
    allocation.workspace_id !== evidence.workspaceId ||
    allocation.resource_id !== evidence.connectionId ||
    !allocation.account_id
  )
    throw new Error("Billing capacity allocation is not bound to OAuth flow.");

  const targetState =
    evidence.action === "attached"
      ? "connected"
      : evidence.action === "deleted"
        ? "disabled"
        : "reconnect_required";
  await appendPublishingAudit(tx, {
    workspaceId: asWorkspaceId(evidence.workspaceId),
    actorUserId: userId(evidence.initiatorUserId),
    actorKind: "user",
    action: "publishing.connection.changed",
    targetType: "account",
    targetId: evidence.connectionId,
    metadata: { state: targetState },
  });
  const auditId = await appendPublishingAudit(tx, {
    workspaceId: asWorkspaceId(evidence.workspaceId),
    actorUserId: userId(evidence.initiatorUserId),
    actorKind: "user",
    action: "publishing.connection.capacity_settled",
    targetType: "oauth_operation",
    targetId: evidence.oauthOperationId,
    metadata: {
      action: evidence.action,
      provider_result: evidence.providerResultId,
      connection_version: evidence.connectionVersion,
    },
  });
  return {
    ...evidence,
    accountId: allocation.account_id,
    auditId,
  };
}

let billingConsumerRuntime:
  | ReturnType<typeof createBillingConsumerRuntime>
  | undefined;
const consumer = () =>
  (billingConsumerRuntime ??= createBillingConsumerRuntime({
    verifyAndAuditOwnerSocialConnection,
  }));
const billingCapacity: BillingPort = {
  requirePublishingEntitlementInTransaction: (tx, context) =>
    consumer().publishing.requireEntitlement(tx, {
      kind: "identity",
      actor: context.actor,
      workspaceId: context.workspaceId,
    }),
  reserveSocialConnectionInTransaction: (tx, context, input) =>
    consumer()
      .publishing.reserveConnection(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: context.workspaceId,
        },
        input,
      )
      .then((result) => {
        if (result.state !== "pending" && result.state !== "live")
          throw new Error("Unexpected Publishing capacity reservation state.");
        return { ...result, state: result.state };
      }),
  confirmOwnerConnectionInTransaction: (tx, context, evidence) =>
    consumer()
      .publishing.confirmOwnerConnection(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: context.workspaceId,
        },
        evidence,
      )
      .then(() => ({
        allocationId: evidence.reservationId,
        state: "live",
        replay: false,
      })),
  failOwnerConnectionInTransaction: (tx, context, evidence) =>
    consumer()
      .publishing.failOwnerConnection(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: context.workspaceId,
        },
        evidence,
      )
      .then(() => ({
        allocationId: evidence.reservationId,
        state: "released",
        replay: false,
      })),
  releaseOwnerConnectionInTransaction: (tx, context, evidence) =>
    consumer()
      .publishing.releaseOwnerConnection(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: context.workspaceId,
        },
        evidence,
      )
      .then(() => ({
        allocationId: evidence.reservationId,
        state: "released",
        replay: false,
      })),
};

const providerByMode: Readonly<Record<PublishingMode, string>> = {
  tiktok_direct: "tiktok",
  tiktok_inbox: "tiktok",
  instagram_reels: "instagram",
  youtube_shorts: "youtube",
  linkedin_video: "linkedin",
};
const configKeys: Readonly<Record<string, readonly string[]>> = {
  tiktok: [
    "TIKTOK_CLIENT_KEY",
    "TIKTOK_CLIENT_SECRET",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  instagram: [
    "META_APP_ID",
    "META_APP_SECRET",
    "META_GRAPH_VERSION",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  youtube: [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  linkedin: [
    "LINKEDIN_CLIENT_ID",
    "LINKEDIN_CLIENT_SECRET",
    "LINKEDIN_VERSION",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
};

const modeScopeGroups: Readonly<
  Record<PublishingMode, readonly (readonly string[])[]>
> = {
  tiktok_direct: [["video.publish"]],
  tiktok_inbox: [["video.upload"]],
  instagram_reels: [["instagram_basic"], ["instagram_content_publish"]],
  youtube_shorts: [["https://www.googleapis.com/auth/youtube.upload"]],
  linkedin_video: [["w_member_social", "w_organization_social"]],
};

function providerConfigured(provider: string): boolean {
  const keys = configKeys[provider];
  return Boolean(
    keys?.length &&
      keys.every((key) => Boolean(process.env[key])) &&
      publishingKeyringFromEnvironment(),
  );
}

function capabilities(
  provider: string,
  status: string,
  grantedScopes: readonly string[],
  modeCapabilities: Record<string, unknown>,
  credential: {
    keyId: string | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
  },
) {
  const credentialReady = Boolean(
    credential.keyId &&
      credential.revokedAt === null &&
      credential.expiresAt &&
      credential.expiresAt.getTime() > Date.now() &&
      credential.keyId === process.env.PUBLISHING_KEYRING_ACTIVE_ID,
  );
  const modes = Object.entries(providerByMode)
    .filter(([, modeProvider]) => modeProvider === provider)
    .map(([mode]) => mode as PublishingMode);
  return modes.map((mode) => ({
    mode,
    available:
      status === "connected" &&
      credentialReady &&
      providerConfigured(provider) &&
      modeCapabilities[mode] === true &&
      modeScopeGroups[mode].every((group) =>
        group.some((scope) => grantedScopes.includes(scope)),
      ),
    reason:
      status !== "connected"
        ? status === "disabled"
          ? "disabled"
          : "reconnect_required"
        : !credentialReady
          ? "reconnect_required"
          : !providerConfigured(provider)
            ? "provider_unconfigured"
            : modeCapabilities[mode] !== true
              ? "unsupported"
              : !modeScopeGroups[mode].every((group) =>
                    group.some((scope) => grantedScopes.includes(scope)),
                  )
                ? "insufficient_grant"
                : "ready",
  }));
}

function repositoryInWorkspace<T>(
  workspaceId: string,
  run: (
    repository: PublishingRepository,
    actor: Awaited<ReturnType<typeof requireActor>>,
  ) => Promise<T>,
) {
  return async () => {
    const actor = await requireActor();
    return withWorkspaceMutation(
      actor,
      workspaceId,
      "member",
      async (tx, context) =>
        run(new PublishingRepository(tx, context.workspaceId), actor),
    );
  };
}

function oauthConnections() {
  return createOAuthConnectionService({
    withOwner: (actor, workspaceId, run) =>
      withWorkspaceMutation(actor, workspaceId, "owner", run),
    billing: billingCapacity,
    keyring: publishingKeyringFromEnvironment(),
    protocol: (provider) =>
      createProviderOAuthProtocol(provider, createProviderTransport()),
    resolveStateBinding: async (stateHash) => {
      const [flow] = await getDb()
        .select({
          workspaceId: publishingOAuthFlows.workspaceId,
          actorUserId: publishingOAuthFlows.actorUserId,
          provider: publishingOAuthFlows.provider,
        })
        .from(publishingOAuthFlows)
        .where(eq(publishingOAuthFlows.stateHash, stateHash))
        .limit(1);
      return flow ?? null;
    },
    redirectUri: (_workspaceId, provider) => {
      const configured = process.env.APP_ORIGIN;
      if (!configured)
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "Application origin is not configured.",
        );
      const origin = new URL(configured);
      if (origin.protocol !== "https:" && origin.hostname !== "localhost")
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "Application origin is not secure.",
        );
      return new URL(
        `/api/publishing/connections/${provider}/callback`,
        origin,
      ).toString();
    },
  });
}

export async function startOAuthConnection(
  workspaceId: string,
  provider: string,
) {
  ensurePublishingAuditActionsRegistered();
  if (!providerConfigured(provider))
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Provider authorization is not configured.",
    );
  const actor = await requireActor();
  return oauthConnections().start(actor, workspaceId, provider);
}

export async function finishOAuthConnection(
  provider: string,
  input: { state: string; code: string },
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().callback(actor, provider, input);
}

export async function denyOAuthConnection(provider: string, state: string) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().deny(actor, provider, state);
}

export async function selectOAuthConnection(
  workspaceId: string,
  flowId: string,
  providerSubject: string,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().select(actor, workspaceId, flowId, providerSubject);
}

export async function listOAuthCandidates(workspaceId: string, flowId: string) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().candidates(actor, workspaceId, flowId);
}

export async function disconnectOAuthConnection(
  workspaceId: string,
  accountId: string,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().disconnect(actor, workspaceId, accountId);
}

export async function listAccounts(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const accounts = await repository.listAccounts();
    return accounts.map((account) => ({
      ...account,
      capabilities: capabilities(
        account.provider,
        account.status,
        account.grantedScopes,
        account.modeCapabilities as Record<string, unknown>,
        {
          keyId: account.credentialKeyId,
          expiresAt: account.credentialExpiresAt,
          revokedAt: account.credentialRevokedAt,
        },
      ),
    }));
  })();
}

export async function listPlacements(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) =>
    repository.listPlacements(),
  )();
}

export async function listPublishingFeed(
  workspaceId: string,
  after: bigint,
  limit: number,
) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const page = await repository.listFeed({ after, limit });
    return {
      ...page,
      watermark: page.watermark.toString(),
      cursor: makeFeedCursor(workspaceId, page.watermark),
      events: page.events.map((event) => ({
        ...event,
        sequence: event.sequence.toString(),
      })),
    };
  })();
}

export async function listPolicies(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) =>
    repository.listPolicies(),
  )();
}

export async function savePolicy(
  workspaceId: string,
  actorInput: {
    accountId: string;
    mode: PublishingMode;
    automationEnabled: boolean;
    dailyLimit: number;
    timeZone: string;
  },
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  const limit = validateDailyLimit(actorInput.dailyLimit);
  try {
    new Intl.DateTimeFormat("en", { timeZone: actorInput.timeZone });
  } catch {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Enter a valid IANA timezone.",
    );
  }
  if (!publishingModes.includes(actorInput.mode))
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Publishing mode is invalid.",
    );
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "owner",
    async (tx, context) => {
      const repository = new PublishingRepository(tx, context.workspaceId);
      let result: Awaited<ReturnType<PublishingRepository["savePolicy"]>>;
      try {
        result = await repository.savePolicy({
          ...actorInput,
          dailyLimit: limit,
        });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes("Account not found")
        )
          throw new PublishingError("NOT_FOUND", "Account not found.");
        throw error;
      }
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.policy.changed",
        targetType: "policy",
        targetId: `${actorInput.accountId}:${actorInput.mode}`,
        metadata: { enabled: actorInput.automationEnabled },
      });
      return { ...actorInput, dailyLimit: limit, revision: result.revision };
    },
  );
}

export async function createDraft(
  workspaceId: string,
  input: {
    requestKey: string;
    caption: string;
    creativeVersionId: string | null;
    mediaId: string | null;
  },
) {
  ensurePublishingAuditActionsRegistered();
  if (input.mediaId || input.creativeVersionId)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Creative media ownership validation is unavailable; save an unlinked draft and try again after Creative is integrated.",
    );
  const actor = await requireActor();
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, context) => {
      const draftPayload = {
        caption: input.caption,
        creativeVersionId: input.creativeVersionId,
        mediaId: input.mediaId,
      };
      const requestDigest = createHash("sha256")
        .update(JSON.stringify(draftPayload))
        .digest("hex");
      const repository = new PublishingRepository(tx, context.workspaceId);
      let placement: Awaited<ReturnType<PublishingRepository["createDraft"]>>;
      try {
        placement = await repository.createDraft({
          requestKey: input.requestKey,
          requestDigest,
          draftPayload,
          actorUserId: actor.userId,
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes("Idempotency key"))
          throw new PublishingError("CONFLICT", error.message);
        throw error;
      }
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.placement.changed",
        targetType: "placement",
        targetId: placement.id,
        metadata: { state: "draft" },
      });
      return {
        id: placement.id,
        state: placement.state,
        revision: placement.currentRevision,
      };
    },
  );
}

export async function createPlatformRequest(
  workspaceId: string,
  input: {
    platform: "tiktok" | "instagram" | "youtube" | "linkedin" | "other";
    details: string;
  },
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, context) => {
      const result = await new PublishingRepository(
        tx,
        context.workspaceId,
      ).createPlatformRequest({
        actorUserId: actor.userId,
        ...input,
      });
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.platform.requested",
        targetType: "platform_request",
        targetId: result.id,
        metadata: { platform: input.platform },
      });
      return { saved: true, id: result.id };
    },
  );
}
