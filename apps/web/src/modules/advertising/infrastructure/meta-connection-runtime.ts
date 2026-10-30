import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { createMetaConnectionApplication } from "../application/meta-connections";
import {
  createConfiguredMetaCredentialKeyring,
  createMetaOAuthCredentialTransactionPort,
} from "./meta-credentials";
import { createMetaOAuthService, sha256 } from "./meta-oauth";
import { createMetaOAuthStore } from "./meta-oauth-store";
import { advertisingOauthStates } from "./schema";

const FALLBACK_CURSOR_SECRET = randomBytes(32).toString("hex");

function configuration() {
  const keyring = createConfiguredMetaCredentialKeyring();
  const config = metaOAuthConfigFromEnvironment(
    {
      META_ADS_APP_ID: process.env.META_ADS_APP_ID,
      META_ADS_APP_SECRET: process.env.META_ADS_APP_SECRET,
      META_ADS_API_VERSION: process.env.META_ADS_API_VERSION,
      META_ADS_OAUTH_REDIRECT_URI: process.env.META_ADS_OAUTH_REDIRECT_URI,
      META_ADS_OAUTH_REDIRECT_KEY: process.env.META_ADS_OAUTH_REDIRECT_KEY,
      META_ADS_OAUTH_SESSION_BINDING_SECRET:
        process.env.META_ADS_OAUTH_SESSION_BINDING_SECRET,
      META_ADS_CONFIDENTIAL_FLOW_APPROVED:
        process.env.META_ADS_CONFIDENTIAL_FLOW_APPROVED,
    },
    Boolean(keyring),
  );
  const sessionSecret = config.sessionBindingSecret;
  return { config, keyring, cursorSecret: sessionSecret };
}

export type MetaOAuthEnvironment = Readonly<{
  META_ADS_APP_ID?: string;
  META_ADS_APP_SECRET?: string;
  META_ADS_API_VERSION?: string;
  META_ADS_OAUTH_REDIRECT_URI?: string;
  META_ADS_OAUTH_REDIRECT_KEY?: string;
  META_ADS_OAUTH_SESSION_BINDING_SECRET?: string;
  META_ADS_CONFIDENTIAL_FLOW_APPROVED?: string;
}>;

export function metaOAuthConfigFromEnvironment(
  env: MetaOAuthEnvironment,
  keyringReady: boolean,
) {
  return {
    appId: env.META_ADS_APP_ID,
    appSecret: env.META_ADS_APP_SECRET,
    apiVersion: env.META_ADS_API_VERSION,
    redirectUri: env.META_ADS_OAUTH_REDIRECT_URI,
    redirectKey: env.META_ADS_OAUTH_REDIRECT_KEY,
    sessionBindingSecret: env.META_ADS_OAUTH_SESSION_BINDING_SECRET,
    confidentialFlowApproved:
      env.META_ADS_CONFIDENTIAL_FLOW_APPROVED === "true" && keyringReady,
  };
}

export function createMetaConnectionRuntime(actor: Actor, workspaceId: string) {
  const { config, keyring, cursorSecret } = configuration();
  const credentials = createMetaOAuthCredentialTransactionPort({ keyring });
  const store = createMetaOAuthStore({
    actor,
    workspaceId,
    credentials,
    cursorSecret: cursorSecret ?? FALLBACK_CURSOR_SECRET,
  });
  const oauthStore = store;
  const oauth = createMetaOAuthService({
    config,
    store: oauthStore,
  });
  return createMetaConnectionApplication({ oauth, store });
}

export async function findMetaCallbackWorkspace(
  rawState: string,
): Promise<string | null> {
  if (rawState.length > 512) return null;
  const [row] = await getDb()
    .select({ workspaceId: advertisingOauthStates.workspaceId })
    .from(advertisingOauthStates)
    .where(eq(advertisingOauthStates.stateHash, sha256(rawState)))
    .limit(1);
  return row?.workspaceId ?? null;
}
