import "server-only";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import {
  encodePublishingCalendarCursor,
  type PublishingCalendarQuery,
  projectPublishingCalendarItem,
} from "./application/calendar";
import {
  type DraftEditIntent,
  editUnscheduledDraft,
} from "./application/draft-edit";
import {
  type DraftListQuery,
  makeDraftListPage,
} from "./application/draft-list";
import { createOAuthConnectionService } from "./application/oauth-connections";
import type { BillingPort } from "./application/ports";
import type {
  AccountSummary,
  Capability,
  DraftDetail,
  DraftEditRequest,
  DraftEditResult,
  PublishingCalendarPage,
  PublishingMode,
} from "./contracts";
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

const billingCapacity: BillingPort | null = null;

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
): Capability[] {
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

export async function listAccounts(
  workspaceId: string,
): Promise<AccountSummary[]> {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const accounts = await repository.listAccounts();
    return accounts.map((account) => ({
      id: account.id,
      provider: account.provider as AccountSummary["provider"],
      displayName: account.displayName,
      handle: account.handle,
      status: account.status as AccountSummary["status"],
      grantedScopes: account.grantedScopes,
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

export function projectAccountCapabilities(
  account: Awaited<ReturnType<PublishingRepository["listAccounts"]>>[number],
) {
  return capabilities(
    account.provider,
    account.status,
    account.grantedScopes,
    account.modeCapabilities as Record<string, unknown>,
    {
      keyId: account.credentialKeyId,
      expiresAt: account.credentialExpiresAt,
      revokedAt: account.credentialRevokedAt,
    },
  );
}

export async function listPlanningOrganicAccountsInTransaction(
  tx: AppTx,
  actor: Awaited<ReturnType<typeof requireActor>>,
  workspaceId: string,
): Promise<{
  available: true;
  items: Array<{
    id: string;
    label: string;
    connected: boolean;
    usable: boolean;
    version: string;
  }>;
}> {
  const context = await requireWorkspaceInTransaction(
    tx,
    actor,
    workspaceId,
    "member",
  );
  const repository = new PublishingRepository(tx, context.workspaceId);
  const rows = await repository.listPlanningAccountOptions();
  return {
    available: true,
    items: rows.map((account) => {
      const accountCapabilities = capabilities(
        account.provider,
        account.status,
        account.grantedScopes,
        account.modeCapabilities as Record<string, unknown>,
        {
          keyId: account.credentialKeyId,
          expiresAt: account.credentialExpiresAt,
          revokedAt: account.credentialRevokedAt,
        },
      );
      const version = createHash("sha256")
        .update(
          stableAccountFingerprint({
            account: {
              id: account.id,
              provider: account.provider,
              displayName: account.displayName,
              handle: account.handle,
              status: account.status,
              grantedScopes: account.grantedScopes,
              modeCapabilities: account.modeCapabilities,
              updatedAt: account.accountUpdatedAt,
              credentialId: account.accountCredentialId,
            },
            credential: {
              id: account.credentialVaultId,
              provider: account.credentialProvider,
              purpose: account.credentialPurpose,
              subjectRef: account.credentialSubjectRef,
              keyId: account.credentialKeyId,
              revision: account.credentialRevision,
              expiresAt: account.credentialExpiresAtExact,
              revokedAt: account.credentialRevokedAtExact,
            },
            providerConfigured: providerConfigured(account.provider),
            credentialExpired:
              account.credentialExpiresAtExact === null ||
              Date.parse(account.credentialExpiresAtExact) <= Date.now(),
            capabilities: accountCapabilities,
          }),
        )
        .digest("hex");
      return {
        id: account.id,
        label: account.displayName,
        connected: account.status === "connected",
        usable: accountCapabilities.some((capability) => capability.available),
        version,
      };
    }),
  };
}

function stableAccountFingerprint(value: unknown): string {
  const canonicalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonicalize);
    if (!item || typeof item !== "object") return item;
    const object = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, canonicalize(object[key])]),
    );
  };
  return JSON.stringify(canonicalize(value));
}

export async function listDrafts(query: DraftListQuery) {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Draft list query is invalid.",
    );
  }
  return repositoryInWorkspace(query.workspaceId, async (repository) => {
    const rows = await repository.listDrafts(query);
    return makeDraftListPage(query, rows);
  })();
}

export async function getDraftDetail(
  workspaceId: string,
  draftId: string,
): Promise<DraftDetail> {
  return repositoryInWorkspace(workspaceId, (repository) =>
    repository.getDraftDetail(draftId),
  )();
}

export async function listPublishingCalendar(
  input: PublishingCalendarQuery,
): Promise<PublishingCalendarPage> {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace<PublishingCalendarPage>(
    input.workspaceId,
    async (repository) => {
      const rows = await repository.listCalendar(input);
      const hasMore = rows.length > input.limit;
      const items = rows
        .slice(0, input.limit)
        .map((row) => projectPublishingCalendarItem(row, input.timeZone));
      const last = items.at(-1);
      return {
        workspaceId: input.workspaceId,
        from: input.from,
        to: input.to,
        displayTimeZone: input.timeZone,
        coverage: {
          dateBasis: "current_snapshot_scheduled_at",
          plannedDrafts: "unavailable",
        },
        items,
        nextCursor:
          hasMore && last ? encodePublishingCalendarCursor(input, last) : null,
      };
    },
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
    const resumeSequence = page.resyncRequired
      ? page.watermark
      : (page.events.at(-1)?.sequence ?? after);
    return {
      ...page,
      watermark: page.watermark.toString(),
      cursor: makeFeedCursor(workspaceId, resumeSequence),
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

export async function editDraft(
  workspaceId: string,
  draftId: string,
  input: DraftEditRequest,
): Promise<DraftEditResult> {
  if (input.creativeVersionId !== null || input.mediaId !== null)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Draft edits cannot include media references.",
    );
  const actor = await requireActor();
  const intent: DraftEditIntent = {
    requestKey: input.requestKey,
    draftId,
    expectedRevision: input.expectedRevision,
    caption: input.caption,
  };
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    editUnscheduledDraft(tx, context, intent),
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
