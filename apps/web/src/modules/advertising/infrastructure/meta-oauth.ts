import { createHash, createHmac, randomBytes } from "node:crypto";

const META_GRAPH_ROOT = "https://graph.facebook.com";
const META_LOGIN_ROOT = "https://www.facebook.com";
const META_API_VERSION = "v26.0";
const STATE_TTL_MS = 10 * 60 * 1000;
const HTTP_TIMEOUT_MS = 20_000;
const MAX_ACCOUNTS = 100;
const SCOPES = ["ads_read", "ads_management"] as const;

export type TrustedOAuthContext = {
  workspaceId: string;
  userId: string;
  clerkUserId: string;
  sessionId: string;
};

export type MetaOAuthConfig = {
  appId?: string;
  appSecret?: string;
  redirectUri?: string;
  redirectKey?: string;
  apiVersion?: string;
  confidentialFlowApproved?: boolean;
  sessionBindingSecret?: string;
};

export type OAuthStateRecord = {
  workspaceId: string;
  actorId: string;
  initiatingSessionHash: string;
  provider: "meta";
  stateHash: string;
  redirectKey: string;
  redirectUri: string;
  flowMode: "confidential_code";
  expiresAt: Date;
};

export type MetaDiscoveredAccount = {
  externalAccountId: string;
  name: string;
  currency: string;
  timezone: string;
  accountStatus: number;
};

export interface MetaOAuthStore {
  createState(record: OAuthStateRecord): Promise<void>;
  /** Must lock and atomically mark consumed; check all identity bindings in the same transaction. */
  consumeState(input: {
    stateHash: string;
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    provider: "meta";
    redirectKey: string;
    redirectUri: string;
    now: Date;
  }): Promise<boolean>;
  /** Enforce global provider-subject uniqueness and workspace no-reassignment. Store only the opaque secret ref. */
  completeConnection(input: {
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    subject: string;
    secretRef: string;
    accounts: Array<
      MetaDiscoveredAccount & { selectionHash: string; selectionToken: string }
    >;
    verifiedAt: Date;
  }): Promise<{
    connectionId: string;
    accounts: Array<{
      selectionHash: string;
      name: string;
      currency: string;
      timezone: string;
    }>;
  }>;
  /** Hash-match, session-bound, single-use selection followed by parent/account/access recheck and attach. */
  selectDiscoveredAccount(input: {
    selectionHash: string;
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    now: Date;
  }): Promise<{ id: string; name: string; currency: string; timezone: string }>;
}

export interface ProviderSecretStore {
  storeMetaUserToken(input: {
    workspaceId: string;
    actorId: string;
    token: string;
    expiresAt?: Date;
  }): Promise<string>;
  deleteSecret(ref: string): Promise<void>;
}

export type MetaOAuthTransport = (
  url: URL,
  init: RequestInit,
) => Promise<Response>;

export type MetaOAuthStartResult = { redirectUrl: string; expiresAt: Date };
export type MetaOAuthCallbackResult =
  | {
      status: "connected";
      connectionId: string;
      accounts: Array<{
        selectionId: string;
        name: string;
        currency: string;
        timezone: string;
      }>;
    }
  | { status: "denied" }
  | { status: "restart_required" };

export function createMetaOAuthService(dependencies: {
  config: MetaOAuthConfig;
  store: MetaOAuthStore;
  secrets: ProviderSecretStore;
  transport?: MetaOAuthTransport;
  now?: () => Date;
}) {
  const transport = dependencies.transport ?? fetch;
  const now = dependencies.now ?? (() => new Date());
  const configured = () =>
    Boolean(
      dependencies.config.confidentialFlowApproved === true &&
        Boolean(
          dependencies.config.sessionBindingSecret &&
            dependencies.config.sessionBindingSecret.length >= 32,
        ) &&
        dependencies.config.appId &&
        dependencies.config.appSecret &&
        dependencies.config.redirectKey &&
        validRedirectUri(dependencies.config.redirectUri) &&
        dependencies.config.apiVersion === META_API_VERSION,
    );

  return {
    availability(): { available: boolean; reason?: string } {
      return configured()
        ? { available: true }
        : {
            available: false,
            reason:
              "Meta confidential OAuth, app credentials, exact redirect URI, or approved API version is not configured.",
          };
    },

    async start(context: TrustedOAuthContext): Promise<MetaOAuthStartResult> {
      if (!configured()) throw new Error("Meta OAuth unavailable");
      const rawState = randomBytes(32).toString("base64url");
      const stateHash = sha256(rawState);
      const expiresAt = new Date(now().getTime() + STATE_TTL_MS);
      const redirectUri = dependencies.config.redirectUri as string;
      await dependencies.store.createState({
        workspaceId: context.workspaceId,
        actorId: context.userId,
        initiatingSessionHash: sessionBindingHash(
          dependencies.config.sessionBindingSecret as string,
          context.sessionId,
        ),
        provider: "meta",
        stateHash,
        redirectKey: dependencies.config.redirectKey as string,
        redirectUri,
        flowMode: "confidential_code",
        expiresAt,
      });
      const authorize = new URL(
        `${META_LOGIN_ROOT}/${META_API_VERSION}/dialog/oauth`,
      );
      authorize.searchParams.set(
        "client_id",
        dependencies.config.appId as string,
      );
      authorize.searchParams.set("redirect_uri", redirectUri);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("scope", SCOPES.join(","));
      authorize.searchParams.set("state", rawState);
      return { redirectUrl: authorize.toString(), expiresAt };
    },

    async callback(input: {
      context: TrustedOAuthContext;
      requestUrl: string;
      state?: string;
      code?: string;
      providerError?: string;
    }): Promise<MetaOAuthCallbackResult> {
      if (!configured()) throw new Error("Meta OAuth unavailable");
      const redirectUri = dependencies.config.redirectUri as string;
      if (!callbackPathMatches(input.requestUrl, redirectUri))
        return { status: "restart_required" };
      if (!input.state || input.state.length < 32 || input.state.length > 512)
        return { status: "restart_required" };
      const stateHash = sha256(input.state);
      const consumed = await dependencies.store.consumeState({
        stateHash,
        workspaceId: input.context.workspaceId,
        actorId: input.context.userId,
        sessionBindingHash: sessionBindingHash(
          dependencies.config.sessionBindingSecret as string,
          input.context.sessionId,
        ),
        provider: "meta",
        redirectKey: dependencies.config.redirectKey as string,
        redirectUri,
        now: now(),
      });
      if (!consumed) return { status: "restart_required" };
      if (input.providerError || !input.code || input.code.length > 2048)
        return { status: "denied" };

      const tokenBundle = await exchangeAuthorizationCode({
        config: dependencies.config,
        transport,
        code: input.code,
        redirectUri,
      });
      if (!tokenBundle) throw new Error("Meta token exchange unavailable");
      const user = await graphGet<{ id?: string }>(
        transport,
        dependencies.config,
        tokenBundle.accessToken,
        "me",
        { fields: "id" },
      );
      if (!user || !safeProviderId(user.id))
        throw new Error("Meta account identity could not be verified");
      const permissions = await graphGet<{
        data?: Array<{ permission?: string; status?: string }>;
      }>(
        transport,
        dependencies.config,
        tokenBundle.accessToken,
        "me/permissions",
        {},
      );
      const granted = new Set(
        (permissions?.data ?? [])
          .filter((item) => item.status === "granted")
          .map((item) => item.permission),
      );
      if (!SCOPES.every((scope) => granted.has(scope)))
        throw new Error("Required Meta Marketing permissions were not granted");
      const accounts = await discoverAccounts(
        transport,
        dependencies.config,
        tokenBundle.accessToken,
      );
      const selections = accounts.map((account) => {
        const selectionToken = randomBytes(32).toString("base64url");
        return {
          ...account,
          selectionToken,
          selectionHash: sha256(selectionToken),
        };
      });
      const secretRef = await dependencies.secrets.storeMetaUserToken({
        workspaceId: input.context.workspaceId,
        actorId: input.context.userId,
        token: tokenBundle.accessToken,
        ...(tokenBundle.expiresAt ? { expiresAt: tokenBundle.expiresAt } : {}),
      });
      try {
        const result = await dependencies.store.completeConnection({
          workspaceId: input.context.workspaceId,
          actorId: input.context.userId,
          sessionBindingHash: sessionBindingHash(
            dependencies.config.sessionBindingSecret as string,
            input.context.sessionId,
          ),
          subject: user.id,
          secretRef,
          accounts: selections,
          verifiedAt: now(),
        });
        const tokenByHash = new Map(
          selections.map((item) => [item.selectionHash, item.selectionToken]),
        );
        return {
          status: "connected",
          connectionId: result.connectionId,
          accounts: result.accounts.map(({ selectionHash, ...account }) => ({
            selectionId: tokenByHash.get(selectionHash) ?? "",
            ...account,
          })),
        };
      } catch (error) {
        await dependencies.secrets
          .deleteSecret(secretRef)
          .catch(() => undefined);
        throw error;
      }
    },

    async selectAccount(
      context: TrustedOAuthContext,
      selectionId: string,
    ): Promise<{
      id: string;
      name: string;
      currency: string;
      timezone: string;
    }> {
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(selectionId))
        throw new Error("Account selection is invalid");
      return dependencies.store.selectDiscoveredAccount({
        selectionHash: sha256(selectionId),
        workspaceId: context.workspaceId,
        actorId: context.userId,
        sessionBindingHash: sessionBindingHash(
          dependencies.config.sessionBindingSecret as string,
          context.sessionId,
        ),
        now: now(),
      });
    },
  };
}

export function callbackPathMatches(
  requestUrl: string,
  redirectUri: string,
): boolean {
  try {
    const request = new URL(requestUrl);
    const configured = new URL(redirectUri);
    return (
      configured.protocol === "https:" &&
      request.origin === configured.origin &&
      request.pathname === configured.pathname &&
      !configured.search &&
      !configured.hash
    );
  } catch {
    return false;
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sessionBindingHash(secret: string, sessionId: string): string {
  if (secret.length < 32 || !sessionId || sessionId.length > 255)
    throw new Error("Session binding is unavailable");
  return createHmac("sha256", secret).update(sessionId, "utf8").digest("hex");
}

async function exchangeAuthorizationCode(input: {
  config: MetaOAuthConfig;
  transport: MetaOAuthTransport;
  code: string;
  redirectUri: string;
}): Promise<{ accessToken: string; expiresAt?: Date } | undefined> {
  const url = new URL(
    `${META_GRAPH_ROOT}/${META_API_VERSION}/oauth/access_token`,
  );
  url.searchParams.set("client_id", input.config.appId as string);
  url.searchParams.set("client_secret", input.config.appSecret as string);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("code", input.code);
  let response: Response;
  try {
    response = await input.transport(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    return undefined;
  }
  if (!response.ok) return undefined;
  const payload = await jsonObject<{
    access_token?: string;
    expires_in?: number;
  }>(response);
  if (!payload?.access_token || payload.access_token.length > 8192)
    return undefined;
  return {
    accessToken: payload.access_token,
    ...(Number.isInteger(payload.expires_in) && payload.expires_in! > 0
      ? { expiresAt: new Date(Date.now() + payload.expires_in! * 1000) }
      : {}),
  };
}

async function discoverAccounts(
  transport: MetaOAuthTransport,
  config: MetaOAuthConfig,
  token: string,
): Promise<MetaDiscoveredAccount[]> {
  const response = await graphGet<{
    data?: Array<{
      id?: string;
      name?: string;
      currency?: string;
      timezone_name?: string;
      account_status?: number;
    }>;
  }>(transport, config, token, "me/adaccounts", {
    fields: "id,name,currency,timezone_name,account_status",
    limit: String(MAX_ACCOUNTS),
  });
  if (!Array.isArray(response?.data) || response.data.length > MAX_ACCOUNTS)
    throw new Error("Meta account discovery response is invalid");
  return response.data.map((item) => {
    if (
      !safeAccountId(item.id) ||
      !item.name ||
      item.name.length > 255 ||
      !/^[A-Z]{3}$/.test(item.currency ?? "") ||
      !validTimezone(item.timezone_name) ||
      !Number.isInteger(item.account_status)
    )
      throw new Error(
        "Meta returned account metadata that could not be verified",
      );
    return {
      externalAccountId: item.id!,
      name: item.name,
      currency: item.currency!,
      timezone: item.timezone_name!,
      accountStatus: item.account_status!,
    };
  });
}

async function graphGet<T>(
  transport: MetaOAuthTransport,
  config: MetaOAuthConfig,
  token: string,
  path: string,
  params: Record<string, string>,
): Promise<T | undefined> {
  const url = new URL(`${META_GRAPH_ROOT}/${META_API_VERSION}/${path}`);
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  url.searchParams.set(
    "appsecret_proof",
    createHmac("sha256", config.appSecret as string)
      .update(token)
      .digest("hex"),
  );
  let response: Response;
  try {
    response = await transport(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    return undefined;
  }
  if (!response.ok) return undefined;
  return jsonObject<T>(response);
}

function validRedirectUri(value?: string): boolean {
  if (!value || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.length > 0 &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
function safeProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,64}$/.test(value);
}
function safeAccountId(value: unknown): value is string {
  return typeof value === "string" && /^(?:act_)?[0-9]{1,64}$/.test(value);
}
function validTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
async function jsonObject<T>(response: Response): Promise<T | undefined> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as T)
      : undefined;
  } catch {
    return undefined;
  }
}
