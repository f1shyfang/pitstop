import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

const META_GRAPH_ROOT = "https://graph.facebook.com";
const META_LOGIN_ROOT = "https://www.facebook.com";
const META_API_VERSION = "v26.0";
const STATE_TTL_MS = 10 * 60 * 1000;
const HTTP_TIMEOUT_MS = 10_000;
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

export type MetaOAuthStartMode =
  | { mode: "connect" }
  | { mode: "reconnect"; connectionId: string; expectedRevision: number };

export type MetaOAuthService = ReturnType<typeof createMetaOAuthService>;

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
  intent: MetaOAuthStartMode;
  deadlineAt: number;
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
    intent: MetaOAuthStartMode;
    provider: "meta";
    redirectKey: string;
    redirectUri: string;
    now: Date;
    deadlineAt: number;
  }): Promise<boolean>;
  markFlowStatus(input: {
    stateHash: string;
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    status: "denied" | "failed";
    intent: MetaOAuthStartMode;
    now: Date;
    deadlineAt: number;
  }): Promise<boolean>;
  /** Enforce global provider-subject uniqueness and workspace no-reassignment. Store only the opaque secret ref. */
  completeConnection(input: {
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    stateHash: string;
    intent: MetaOAuthStartMode;
    subject: string;
    accessToken: string;
    tokenExpiresAt?: Date;
    accounts: Array<MetaDiscoveredAccount & { id: string }>;
    verifiedAt: Date;
    deadlineAt: number;
  }): Promise<{ connectionId: string }>;
  /** Hash-match, session-bound, single-use selection followed by parent/account/access recheck and attach. */
  selectDiscoveredAccount(input: {
    selectionHash: string;
    workspaceId: string;
    actorId: string;
    sessionBindingHash: string;
    now: Date;
    deadlineAt: number;
  }): Promise<{ id: string; name: string; currency: string; timezone: string }>;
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
    }
  | { status: "denied" }
  | { status: "restart_required" };

export function createMetaOAuthService(dependencies: {
  config: MetaOAuthConfig;
  store: MetaOAuthStore;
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

    async start(
      context: TrustedOAuthContext,
      mode: MetaOAuthStartMode = { mode: "connect" },
    ): Promise<MetaOAuthStartResult> {
      if (!configured()) throw new Error("Meta OAuth unavailable");
      const deadlineAt = performance.now() + 60_000;
      if (
        mode.mode === "reconnect" &&
        (!UUID.test(mode.connectionId) ||
          !Number.isSafeInteger(mode.expectedRevision) ||
          mode.expectedRevision < 1)
      )
        throw new Error("Meta reconnect target is invalid");
      const nonce = randomBytes(16).toString("base64url");
      const claims =
        mode.mode === "connect"
          ? { v: 1, mode: "connect", nonce }
          : {
              v: 1,
              mode: "reconnect",
              id: mode.connectionId,
              revision: mode.expectedRevision,
              nonce,
            };
      const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
      const binding = sessionBindingHash(
        dependencies.config.sessionBindingSecret as string,
        context.sessionId,
      );
      const rawState = `v1.${payload}.${stateMac(dependencies.config.sessionBindingSecret as string, payload, context, binding, dependencies.config.redirectKey as string, dependencies.config.redirectUri as string)}`;
      if (rawState.length > 512) throw new Error("Meta OAuth state is invalid");
      const stateHash = sha256(rawState);
      const expiresAt = new Date(now().getTime() + STATE_TTL_MS);
      const redirectUri = dependencies.config.redirectUri as string;
      await dependencies.store.createState({
        workspaceId: context.workspaceId,
        actorId: context.userId,
        initiatingSessionHash: binding,
        provider: "meta",
        stateHash,
        redirectKey: dependencies.config.redirectKey as string,
        redirectUri,
        flowMode: "confidential_code",
        expiresAt,
        intent: mode,
        deadlineAt,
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
      const deadlineAt = performance.now() + 60_000;
      const redirectUri = dependencies.config.redirectUri as string;
      if (!callbackPathMatches(input.requestUrl, redirectUri))
        return { status: "restart_required" };
      const parsedState = parseState(
        input.state,
        dependencies.config.sessionBindingSecret as string,
        input.context,
        dependencies.config.redirectKey as string,
        dependencies.config.redirectUri as string,
      );
      if (!parsedState) return { status: "restart_required" };
      const stateHash = sha256(input.state as string);
      const consumed = await dependencies.store.consumeState({
        stateHash,
        workspaceId: input.context.workspaceId,
        actorId: input.context.userId,
        sessionBindingHash: sessionBindingHash(
          dependencies.config.sessionBindingSecret as string,
          input.context.sessionId,
        ),
        intent: parsedState.intent,
        provider: "meta",
        redirectKey: dependencies.config.redirectKey as string,
        redirectUri,
        now: now(),
        deadlineAt,
      });
      if (!consumed) return { status: "restart_required" };
      if (input.providerError || !input.code || input.code.length > 2048) {
        await dependencies.store.markFlowStatus({
          stateHash,
          workspaceId: input.context.workspaceId,
          actorId: input.context.userId,
          sessionBindingHash: sessionBindingHash(
            dependencies.config.sessionBindingSecret as string,
            input.context.sessionId,
          ),
          status: "denied",
          intent: parsedState.intent,
          now: now(),
          deadlineAt,
        });
        return { status: "denied" };
      }

      let tokenBundle: Awaited<ReturnType<typeof exchangeAuthorizationCode>>;
      let user: { id?: string } | undefined;
      let permissions:
        | { data?: Array<{ permission?: string; status?: string }> }
        | undefined;
      let accounts: MetaDiscoveredAccount[];
      try {
        tokenBundle = await exchangeAuthorizationCode({
          config: dependencies.config,
          transport,
          code: input.code,
          redirectUri,
          deadlineAt,
        });
        if (!tokenBundle) throw new Error("Meta token exchange unavailable");
        user = await graphGet<{ id?: string }>(
          transport,
          dependencies.config,
          tokenBundle.accessToken,
          "me",
          { fields: "id" },
          deadlineAt,
        );
        if (!user || !safeProviderId(user.id))
          throw new Error("Meta account identity could not be verified");
        permissions = await graphGet<{
          data?: Array<{ permission?: string; status?: string }>;
        }>(
          transport,
          dependencies.config,
          tokenBundle.accessToken,
          "me/permissions",
          {},
          deadlineAt,
        );
        const granted = new Set(
          (permissions?.data ?? [])
            .filter((item) => item.status === "granted")
            .map((item) => item.permission),
        );
        if (!SCOPES.every((scope) => granted.has(scope)))
          throw new Error(
            "Required Meta Marketing permissions were not granted",
          );
        accounts = await discoverAccounts(
          transport,
          dependencies.config,
          tokenBundle.accessToken,
          deadlineAt,
        );
      } catch {
        await dependencies.store.markFlowStatus({
          stateHash,
          workspaceId: input.context.workspaceId,
          actorId: input.context.userId,
          sessionBindingHash: sessionBindingHash(
            dependencies.config.sessionBindingSecret as string,
            input.context.sessionId,
          ),
          status: "failed",
          intent: parsedState.intent,
          now: now(),
          deadlineAt,
        });
        throw new Error(
          "Meta connection verification failed; restart the connection.",
        );
      }
      if (!tokenBundle || !user || !safeProviderId(user.id))
        throw new Error(
          "Meta connection verification failed; restart the connection.",
        );
      const selections = accounts.map((account) => {
        const id = randomUUID();
        return { ...account, id };
      });
      const result = await dependencies.store.completeConnection({
        workspaceId: input.context.workspaceId,
        actorId: input.context.userId,
        sessionBindingHash: sessionBindingHash(
          dependencies.config.sessionBindingSecret as string,
          input.context.sessionId,
        ),
        stateHash,
        intent: parsedState.intent,
        subject: user.id,
        accessToken: tokenBundle.accessToken,
        ...(tokenBundle.expiresAt
          ? { tokenExpiresAt: tokenBundle.expiresAt }
          : {}),
        accounts: selections,
        verifiedAt: now(),
        deadlineAt,
      });
      return {
        status: "connected",
        connectionId: result.connectionId,
      };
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
        deadlineAt: performance.now() + 60_000,
      });
    },
  };
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type StateIntent = MetaOAuthStartMode;

function stateMac(
  secret: string,
  payload: string,
  context: TrustedOAuthContext,
  binding: string,
  redirectKey: string,
  redirectUri: string,
): string {
  return createHmac("sha256", secret)
    .update(
      `meta-oauth-state-v1|${payload}|${context.workspaceId}|${context.userId}|${context.clerkUserId}|${binding}|meta|${redirectKey}|${redirectUri}`,
    )
    .digest("base64url");
}

function parseState(
  value: string | undefined,
  secret: string,
  context: TrustedOAuthContext,
  redirectKey: string,
  redirectUri: string,
): { intent: StateIntent } | null {
  if (!value || value.length > 512) return null;
  const pieces = value.split(".");
  if (
    pieces.length !== 3 ||
    pieces[0] !== "v1" ||
    !/^[A-Za-z0-9_-]{1,300}$/.test(pieces[1]) ||
    !/^[A-Za-z0-9_-]{43}$/.test(pieces[2])
  )
    return null;
  const binding = sessionBindingHash(secret, context.sessionId);
  const expected = stateMac(
    secret,
    pieces[1],
    context,
    binding,
    redirectKey,
    redirectUri,
  );
  const actualBytes = Buffer.from(pieces[2]);
  const expectedBytes = Buffer.from(expected);
  if (
    actualBytes.length !== expectedBytes.length ||
    !timingSafeEqual(actualBytes, expectedBytes)
  )
    return null;
  try {
    const raw: unknown = JSON.parse(
      Buffer.from(pieces[1], "base64url").toString("utf8"),
    );
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (
      obj.v !== 1 ||
      typeof obj.nonce !== "string" ||
      !/^[A-Za-z0-9_-]{22}$/.test(obj.nonce)
    )
      return null;
    if (
      obj.mode === "connect" &&
      Object.keys(obj).sort().join(",") === "mode,nonce,v"
    )
      return { intent: { mode: "connect" } };
    if (
      obj.mode === "reconnect" &&
      Object.keys(obj).sort().join(",") === "id,mode,nonce,revision,v" &&
      typeof obj.id === "string" &&
      UUID.test(obj.id) &&
      Number.isSafeInteger(obj.revision) &&
      Number(obj.revision) > 0
    )
      return {
        intent: {
          mode: "reconnect",
          connectionId: obj.id,
          expectedRevision: Number(obj.revision),
        },
      };
    return null;
  } catch {
    return null;
  }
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
      request.protocol === "https:" &&
      !request.username &&
      !request.password &&
      !request.hash &&
      !configured.username &&
      !configured.password &&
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
  deadlineAt: number;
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
      redirect: "error",
      signal: AbortSignal.timeout(requestTimeout(input.deadlineAt)),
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
  deadlineAt: number,
): Promise<MetaDiscoveredAccount[]> {
  const response = await graphGet<{
    paging?: { next?: string };
    data?: Array<{
      id?: string;
      name?: string;
      currency?: string;
      timezone_name?: string;
      account_status?: number;
    }>;
  }>(
    transport,
    config,
    token,
    "me/adaccounts",
    {
      fields: "id,name,currency,timezone_name,account_status",
      limit: String(MAX_ACCOUNTS),
    },
    deadlineAt,
  );
  if (
    !Array.isArray(response?.data) ||
    response.data.length > MAX_ACCOUNTS ||
    response.paging?.next
  )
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
  deadlineAt: number,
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
      redirect: "error",
      signal: AbortSignal.timeout(requestTimeout(deadlineAt)),
    });
  } catch {
    return undefined;
  }
  if (!response.ok) return undefined;
  return jsonObject<T>(response);
}

function requestTimeout(deadlineAt: number): number {
  const remaining = Math.floor(deadlineAt - performance.now());
  if (remaining <= 0) throw new Error("Meta operation deadline exceeded.");
  return Math.min(HTTP_TIMEOUT_MS, remaining);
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
    const reader = response.body?.getReader();
    if (!reader) return undefined;
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as T)
      : undefined;
  } catch {
    return undefined;
  }
}
