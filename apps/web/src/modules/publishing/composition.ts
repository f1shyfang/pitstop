import "server-only";
import { createHash } from "node:crypto";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { PublishingRepository } from "./infrastructure/repository";
import { appendPublishingAudit, ensurePublishingAuditActionsRegistered } from "./infrastructure/audit";
import { PublishingError } from "./domain/errors";
import type { PublishingMode } from "./contracts";

const providerByMode: Readonly<Record<PublishingMode, string>> = {
  tiktok_direct: "tiktok",
  tiktok_inbox: "tiktok",
  instagram_reels: "instagram",
  youtube_shorts: "youtube",
  linkedin_video: "linkedin",
};
const configKeys: Readonly<Record<string, readonly string[]>> = {
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
  instagram: ["META_APP_ID", "META_APP_SECRET", "META_GRAPH_VERSION"],
  youtube: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "LINKEDIN_VERSION"],
};

function providerConfigured(provider: string): boolean {
  return (configKeys[provider] ?? []).every((key) => Boolean(process.env[key]));
}

function capabilities(provider: string, status: string) {
  const modes = Object.entries(providerByMode).filter(([, modeProvider]) => modeProvider === provider).map(([mode]) => mode as PublishingMode);
  return modes.map((mode) => ({
    mode,
    available: status === "connected" && providerConfigured(provider),
    reason: status !== "connected" ? (status === "disabled" ? "disabled" : "reconnect_required") : providerConfigured(provider) ? "ready" : "provider_unconfigured",
  }));
}

function repositoryInWorkspace<T>(workspaceId: string, run: (repository: PublishingRepository, actor: Awaited<ReturnType<typeof requireActor>>) => Promise<T>) {
  return async () => {
    const actor = await requireActor();
    return withWorkspaceMutation(actor, workspaceId, "member", async (tx, context) =>
      run(new PublishingRepository(tx, context.workspaceId), actor),
    );
  };
}

export async function listAccounts(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const accounts = await repository.listAccounts();
    return accounts.map((account) => ({ ...account, capabilities: capabilities(account.provider, account.status) }));
  })();
}

export async function listPlacements(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => repository.listPlacements())();
}

export async function createDraft(workspaceId: string, input: {
  requestKey: string;
  caption: string;
  creativeVersionId: string | null;
  mediaId: string | null;
}) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", async (tx, context) => {
    const draftPayload = {
      caption: input.caption,
      creativeVersionId: input.creativeVersionId,
      mediaId: input.mediaId,
    };
    const requestDigest = createHash("sha256").update(JSON.stringify(draftPayload)).digest("hex");
    const repository = new PublishingRepository(tx, context.workspaceId);
    let placement;
    try {
      placement = await repository.createDraft({
        requestKey: input.requestKey,
        requestDigest,
        draftPayload,
        actorUserId: actor.userId,
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes("Idempotency key")) throw new PublishingError("CONFLICT", error.message);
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
    return { id: placement.id, state: placement.state, revision: placement.currentRevision };
  });
}

export async function createPlatformRequest(workspaceId: string, input: { platform: string; details: string }) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", async (tx, context) => {
    const result = await new PublishingRepository(tx, context.workspaceId).createPlatformRequest({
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
  });
}
