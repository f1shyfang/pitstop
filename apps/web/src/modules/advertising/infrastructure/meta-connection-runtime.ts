import "server-only";
import { eq } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { IdentityError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { createMetaConnectionApplication } from "../application/meta-connections";
import { createMetaOAuthCredentialTransactionPort, createConfiguredMetaCredentialKeyring } from "./meta-credentials";
import { createMetaOAuthStore } from "./meta-oauth-store";
import { advertisingOauthStates } from "./schema";
import { createMetaOAuthService, sha256 } from "./meta-oauth";

function configuration() {
  const keyring = createConfiguredMetaCredentialKeyring();
  const config = metaOAuthConfigFromEnvironment(process.env, Boolean(keyring));
  const sessionSecret = config.sessionBindingSecret;
  return { config, keyring, cursorSecret: sessionSecret };
}

export function metaOAuthConfigFromEnvironment(env: NodeJS.ProcessEnv, keyringReady: boolean) {
  return {
    appId: env.META_ADS_APP_ID,
    appSecret: env.META_ADS_APP_SECRET,
    apiVersion: env.META_ADS_API_VERSION,
    redirectUri: env.META_ADS_OAUTH_REDIRECT_URI,
    redirectKey: env.META_ADS_OAUTH_REDIRECT_KEY,
    sessionBindingSecret: env.META_ADS_OAUTH_SESSION_BINDING_SECRET,
    confidentialFlowApproved: env.META_ADS_CONFIDENTIAL_FLOW_APPROVED === "true" && keyringReady,
  };
}

export function createMetaConnectionRuntime(actor: Actor, workspaceId: string) {
  const { config, keyring, cursorSecret } = configuration();
  const credentials = keyring ? createMetaOAuthCredentialTransactionPort({ keyring }) : null;
  const store = credentials && cursorSecret
    ? createMetaOAuthStore({ actor, workspaceId, credentials, cursorSecret })
    : null;
  const oauthStore = store ?? unavailableStore(actor, workspaceId, cursorSecret ?? "unconfigured-cursor-secret");
  const oauth = createMetaOAuthService({
    config,
    store: oauthStore,
  });
  return createMetaConnectionApplication({ oauth, store: store ?? unavailableLifecycleStore(actor, workspaceId) });
}

export async function findMetaCallbackWorkspace(rawState: string): Promise<string | null> {
  if (rawState.length > 512) return null;
  const [row] = await getDb().select({ workspaceId: advertisingOauthStates.workspaceId }).from(advertisingOauthStates).where(eq(advertisingOauthStates.stateHash, sha256(rawState))).limit(1);
  return row?.workspaceId ?? null;
}

function unavailableStore(actor: Actor, workspaceId: string, cursorSecret: string) {
  return createMetaOAuthStore({ actor, workspaceId, cursorSecret, credentials: {
    async store() { throw new Error("Meta credential storage is unavailable."); },
    async revoke() { throw new Error("Meta credential storage is unavailable."); },
    async status() { return { status: "missing", expiresAt: null }; },
  } });
}

function unavailableLifecycleStore(actor: Actor, workspaceId: string) {
  const unavailable = async () => { throw new IdentityError("PROVIDER_UNAVAILABLE", "Meta connection configuration is unavailable.", 503); };
  return { async list() { return unavailable(); }, async pending() { return unavailable(); }, async select() { return unavailable(); }, async disconnect() { return unavailable(); } };
}
