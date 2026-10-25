import "server-only";
import { createHash } from "node:crypto";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { PublishingMode } from "./contracts";
import { publishingModes } from "./contracts";
import { PublishingError } from "./domain/errors";
import { validateDailyLimit } from "./domain/policy";
import { makeFeedCursor } from "./domain/time";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "./infrastructure/audit";
import { PublishingRepository } from "./infrastructure/repository";
import { publishingKeyringFromEnvironment } from "./infrastructure/secrets";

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
