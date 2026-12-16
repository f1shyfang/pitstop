import "server-only";
import { eq } from "drizzle-orm";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingCommandDigest,
  derivePilotPublishingDisconnectDigest,
  derivePilotPublishingSessionBinding,
} from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import { createPilotOAuthConnectionService } from "../application/pilot-oauth-connections";
import { PublishingError } from "../domain/errors";
import { ensurePublishingAuditActionsRegistered } from "./audit";
import { createProviderOAuthProtocol } from "./oauth-protocols";
import { publishingOAuthFlows } from "./schema";
import { publishingKeyringFromEnvironment } from "./secrets";
import { createProviderTransport, type ProviderName } from "./transport";

const configuration: Record<ProviderName, readonly string[]> = {
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
  instagram: ["META_APP_ID", "META_APP_SECRET", "META_GRAPH_VERSION"],
  youtube: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  linkedin: [
    "LINKEDIN_CLIENT_ID",
    "LINKEDIN_CLIENT_SECRET",
    "LINKEDIN_VERSION",
  ],
};
export function pilotOAuthProviderConfigured(provider: ProviderName) {
  return Boolean(
    process.env.APP_ORIGIN &&
      publishingKeyringFromEnvironment() &&
      configuration[provider].every((name) => Boolean(process.env[name])),
  );
}
export function createDefaultPilotOAuthConnections() {
  ensurePublishingAuditActionsRegistered();
  return createPilotOAuthConnectionService({
    withOwner: (actor, wid, run) =>
      withWorkspaceMutation(actor, wid, "owner", run),
    withTerminal: (run) => {
      const capability = serviceCapabilityForCli("publishing.jobs.run");
      return getDb().transaction((tx) => run(tx, capability));
    },
    factory: createPilotPublishingConnectionFactory(),
    keyring: publishingKeyringFromEnvironment(),
    sessionBinding: derivePilotPublishingSessionBinding,
    commandDigest: derivePilotPublishingCommandDigest,
    disconnectDigest: derivePilotPublishingDisconnectDigest,
    configured: pilotOAuthProviderConfigured,
    protocol: (provider, budget) =>
      createProviderOAuthProtocol(
        provider,
        createProviderTransport(fetch, budget),
      ),
    resolveStateBinding: async (hash) => {
      const [flow] = await getDb()
        .select({
          workspaceId: publishingOAuthFlows.workspaceId,
          actorUserId: publishingOAuthFlows.actorUserId,
          provider: publishingOAuthFlows.provider,
          flowId: publishingOAuthFlows.id,
        })
        .from(publishingOAuthFlows)
        .where(eq(publishingOAuthFlows.stateHash, hash))
        .limit(1);
      return flow ?? null;
    },
    redirectUri: (_wid, provider) => {
      const value = process.env.APP_ORIGIN;
      if (!value)
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "Application origin is not configured.",
        );
      const origin = new URL(value);
      if (
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash ||
        (origin.protocol !== "https:" &&
          !(origin.protocol === "http:" && origin.hostname === "localhost"))
      )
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
