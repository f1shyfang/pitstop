import { describe, expect, it, vi } from "vitest";
import type {
  MetaOAuthStore,
  ProviderSecretStore,
  TrustedOAuthContext,
} from "./meta-oauth";
import { callbackPathMatches, createMetaOAuthService } from "./meta-oauth";

const context: TrustedOAuthContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  clerkUserId: "user_clerk_123",
  sessionId: "sess_clerk_456",
};
const config = {
  appId: "meta-app-id",
  appSecret: "server-only-app-secret",
  redirectUri:
    "https://app.example.com/api/advertising/connections/meta/callback",
  redirectKey: "meta-callback-v1",
  apiVersion: "v26.0",
  confidentialFlowApproved: true,
  sessionBindingSecret: "server-only-session-binding-secret-32-bytes-minimum",
};

function store(overrides: Partial<MetaOAuthStore> = {}): MetaOAuthStore {
  return {
    async createState() {},
    async consumeState() {
      return true;
    },
    async completeConnection({ accounts }) {
      return {
        connectionId: "00000000-0000-4000-8000-000000000010",
        accounts: accounts.map(
          ({ selectionHash, name, currency, timezone }) => ({
            selectionHash,
            name,
            currency,
            timezone,
          }),
        ),
      };
    },
    async selectDiscoveredAccount() {
      return {
        id: "account-row",
        name: "Shop",
        currency: "USD",
        timezone: "UTC",
      };
    },
    ...overrides,
  };
}
function secrets(
  overrides: Partial<ProviderSecretStore> = {},
): ProviderSecretStore {
  return {
    async storeMetaUserToken() {
      return "vault://opaque-ref";
    },
    async deleteSecret() {},
    ...overrides,
  };
}

describe("Meta confidential-server OAuth", () => {
  it("requires explicit app, redirect and confidential-flow configuration", () => {
    expect(
      createMetaOAuthService({
        config: { ...config, confidentialFlowApproved: false },
        store: store(),
        secrets: secrets(),
      }).availability(),
    ).toMatchObject({ available: false });
    expect(
      createMetaOAuthService({
        config: {
          ...config,
          redirectUri:
            "https://app.example.com/callback?next=https://evil.test",
        },
        store: store(),
        secrets: secrets(),
      }).availability(),
    ).toMatchObject({ available: false });
  });

  it("persists a hashed session-bound state and never places credentials or PKCE fields in the URL", async () => {
    const createState = vi.fn();
    const oauth = createMetaOAuthService({
      config,
      store: store({ createState }),
      secrets: secrets(),
      now: () => new Date("2026-10-24T00:00:00Z"),
    });
    const result = await oauth.start(context);
    const url = new URL(result.redirectUrl);
    const state = url.searchParams.get("state")!;
    expect(state).toHaveLength(43);
    expect(url.origin).toBe("https://www.facebook.com");
    expect(url.pathname).toBe("/v26.0/dialog/oauth");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    expect(url.searchParams.get("scope")).toBe("ads_read,ads_management");
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(url.searchParams.has("code_challenge")).toBe(false);
    expect(url.searchParams.has("code_verifier")).toBe(false);
    expect(createState).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: context.workspaceId,
        actorId: context.userId,
        initiatingSessionHash: expect.any(String),
        stateHash: expect.not.stringContaining(state),
        flowMode: "confidential_code",
        redirectUri: config.redirectUri,
        expiresAt: new Date("2026-10-24T00:10:00Z"),
      }),
    );
    expect(result).not.toHaveProperty("state");
    expect(result.redirectUrl).not.toContain(config.appSecret!);
  });

  it("validates exact callback path and origin but allows a missing Origin header", () => {
    expect(
      callbackPathMatches(
        "https://app.example.com/api/advertising/connections/meta/callback?code=x&state=y",
        config.redirectUri,
      ),
    ).toBe(true);
    expect(
      callbackPathMatches(
        "http://app.example.com/api/advertising/connections/meta/callback?state=y",
        config.redirectUri,
      ),
    ).toBe(false);
    expect(
      callbackPathMatches(
        "https://app.example.com/api/advertising/connections/meta/callback-extra?state=y",
        config.redirectUri,
      ),
    ).toBe(false);
    expect(
      callbackPathMatches(
        "https://evil.example.com/api/advertising/connections/meta/callback?state=y",
        config.redirectUri,
      ),
    ).toBe(false);
  });

  it("consumes state bound to actor, workspace and initiating session before handling denied consent", async () => {
    const consumeState = vi.fn(async () => true);
    const oauth = createMetaOAuthService({
      config,
      store: store({ consumeState }),
      secrets: secrets(),
    });
    const result = await oauth.callback({
      context,
      requestUrl: `${config.redirectUri}?error=access_denied&state=${"s".repeat(43)}`,
      state: "s".repeat(43),
      providerError: "access_denied",
    });
    expect(result).toEqual({ status: "denied" });
    expect(consumeState).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: context.workspaceId,
        actorId: context.userId,
        sessionBindingHash: expect.any(String),
        redirectUri: config.redirectUri,
        provider: "meta",
      }),
    );
  });

  it("restarts when the atomic state consumer rejects a wrong session, replay or expired state", async () => {
    const oauth = createMetaOAuthService({
      config,
      store: store({ consumeState: async () => false }),
      secrets: secrets(),
    });
    const result = await oauth.callback({
      context,
      requestUrl: `${config.redirectUri}?state=${"s".repeat(43)}`,
      state: "s".repeat(43),
      code: "code",
    });
    expect(result).toEqual({ status: "restart_required" });
  });

  it("verifies permissions, discovers accounts server-side and returns opaque account selections", async () => {
    const urls: URL[] = [];
    const transport = vi.fn(async (url: URL) => {
      urls.push(url);
      if (url.pathname.endsWith("/oauth/access_token"))
        return Response.json({
          access_token: "private-access-token",
          expires_in: 3600,
        });
      if (url.pathname.endsWith("/me/permissions"))
        return Response.json({
          data: [
            { permission: "ads_read", status: "granted" },
            { permission: "ads_management", status: "granted" },
          ],
        });
      if (url.pathname.endsWith("/me/adaccounts"))
        return Response.json({
          data: [
            {
              id: "act_123",
              name: "Shop Ads",
              currency: "USD",
              timezone_name: "America/New_York",
              account_status: 1,
            },
          ],
        });
      if (url.pathname.endsWith("/me")) return Response.json({ id: "1001" });
      return new Response("{}", { status: 404 });
    });
    const storeCalls: { connection?: unknown; select?: unknown } = {};
    const oauth = createMetaOAuthService({
      config,
      transport,
      store: store({
        async completeConnection(input) {
          storeCalls.connection = input;
          return {
            connectionId: "connection",
            accounts: input.accounts.map(
              ({ selectionHash, name, currency, timezone }) => ({
                selectionHash,
                name,
                currency,
                timezone,
              }),
            ),
          };
        },
        async selectDiscoveredAccount(input) {
          storeCalls.select = input;
          return {
            id: "account",
            name: "Shop Ads",
            currency: "USD",
            timezone: "America/New_York",
          };
        },
      }),
      secrets: secrets({
        async storeMetaUserToken(input) {
          expect(input.token).toBe("private-access-token");
          return "vault://opaque-ref";
        },
      }),
    });
    const state = "s".repeat(43);
    const callback = await oauth.callback({
      context,
      requestUrl: `${config.redirectUri}?code=secret-code&state=${state}`,
      state,
      code: "secret-code",
    });
    expect(callback.status).toBe("connected");
    if (callback.status !== "connected") return;
    expect(callback.accounts).toHaveLength(1);
    expect(callback.accounts[0]?.selectionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(callback.accounts[0]?.selectionId).not.toBe("act_123");
    expect(JSON.stringify(callback)).not.toContain("private-access-token");
    expect(JSON.stringify(storeCalls.connection)).not.toContain(
      "private-access-token",
    );
    expect(urls[0]?.toString()).toContain(
      "client_secret=server-only-app-secret",
    );
    expect(urls[0]?.toString()).toContain("code=secret-code");
    expect(
      (await oauth.selectAccount(context, callback.accounts[0]!.selectionId))
        .id,
    ).toBe("account");
  });

  it("does not disclose raw callback codes in provider errors", async () => {
    const oauth = createMetaOAuthService({
      config,
      transport: async () => new Response("{}", { status: 500 }),
      store: store(),
      secrets: secrets(),
    });
    await expect(
      oauth.callback({
        context,
        requestUrl: `${config.redirectUri}?state=${"s".repeat(43)}&code=very-secret-code`,
        state: "s".repeat(43),
        code: "very-secret-code",
      }),
    ).rejects.not.toThrow("very-secret-code");
  });
});
