import { describe, expect, it, vi } from "vitest";
import type { MetaOAuthStore, TrustedOAuthContext } from "./meta-oauth";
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
  redirectUri: "https://app.example.com/api/advertising/oauth/meta/callback",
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
    async markFlowStatus() {
      return true;
    },
    async completeConnection() {
      return { connectionId: "00000000-0000-4000-8000-000000000010" };
    },
    async selectDiscoveredAccount() {
      return { id: "account", name: "Shop", currency: "USD", timezone: "UTC" };
    },
    ...overrides,
  };
}

function stateFrom(url: string) {
  return new URL(url).searchParams.get("state")!;
}

describe("Meta confidential-server OAuth", () => {
  it("fails closed without explicit configuration and rejects unsafe redirects", () => {
    expect(
      createMetaOAuthService({
        config: { ...config, confidentialFlowApproved: false },
        store: store(),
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
      }).availability(),
    ).toMatchObject({ available: false });
  });

  it("signs a bounded state containing the closed connect intent and never exposes secrets", async () => {
    const createState = vi.fn();
    const oauth = createMetaOAuthService({
      config,
      store: store({ createState }),
      now: () => new Date("2026-10-24T00:00:00Z"),
    });
    const result = await oauth.start(context, { mode: "connect" });
    const url = new URL(result.redirectUrl);
    const state = stateFrom(result.redirectUrl);
    expect(state.length).toBeLessThanOrEqual(512);
    expect(state).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(url.origin).toBe("https://www.facebook.com");
    expect(url.pathname).toBe("/v26.0/dialog/oauth");
    expect(url.searchParams.get("scope")).toBe("ads_read,ads_management");
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(createState).toHaveBeenCalledWith(
      expect.objectContaining({
        stateHash: expect.not.stringContaining(state),
        intent: { mode: "connect" },
        flowMode: "confidential_code",
      }),
    );
    expect(result.redirectUrl).not.toContain(config.appSecret!);
  });

  it("binds reconnect target and revision to the state MAC and rejects tampering before consume", async () => {
    const consumeState = vi.fn(async () => true);
    const oauth = createMetaOAuthService({
      config,
      store: store({ consumeState }),
    });
    const result = await oauth.start(context, {
      mode: "reconnect",
      connectionId: "00000000-0000-4000-8000-000000000010",
      expectedRevision: 4,
    });
    const state = stateFrom(result.redirectUrl);
    expect(
      JSON.parse(
        Buffer.from(state.split(".")[1]!, "base64url").toString("utf8"),
      ),
    ).toMatchObject({
      v: 1,
      mode: "reconnect",
      id: "00000000-0000-4000-8000-000000000010",
      revision: 4,
    });
    const altered = `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`;
    await expect(
      oauth.callback({
        context,
        requestUrl: `${config.redirectUri}?state=${altered}`,
        state: altered,
        code: "x",
      }),
    ).resolves.toEqual({ status: "restart_required" });
    expect(consumeState).not.toHaveBeenCalled();
  });

  it("validates the exact callback origin and path", () => {
    expect(
      callbackPathMatches(
        `${config.redirectUri}?code=x&state=y`,
        config.redirectUri,
      ),
    ).toBe(true);
    expect(
      callbackPathMatches(
        `http://app.example.com/api/advertising/oauth/meta/callback?state=y`,
        config.redirectUri,
      ),
    ).toBe(false);
    expect(
      callbackPathMatches(
        `https://app.example.com/api/advertising/oauth/meta/callback-extra?state=y`,
        config.redirectUri,
      ),
    ).toBe(false);
    expect(
      callbackPathMatches(
        `https://evil.example.com/api/advertising/oauth/meta/callback?state=y`,
        config.redirectUri,
      ),
    ).toBe(false);
  });

  it("consumes valid provider denial and records only a closed denied status", async () => {
    const consumeState = vi.fn(async () => true);
    const markFlowStatus = vi.fn(async () => true);
    const oauth = createMetaOAuthService({
      config,
      store: store({ consumeState, markFlowStatus }),
    });
    const state = stateFrom((await oauth.start(context)).redirectUrl);
    await expect(
      oauth.callback({
        context,
        requestUrl: `${config.redirectUri}?error=access_denied&state=${state}`,
        state,
        providerError: "access_denied",
      }),
    ).resolves.toEqual({ status: "denied" });
    expect(consumeState).toHaveBeenCalledTimes(1);
    expect(markFlowStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "denied",
        stateHash: expect.any(String),
      }),
    );
  });

  it("bounds Meta responses, disables redirects, and never returns token or callback parameters", async () => {
    const calls: Array<{ url: URL; init: RequestInit }> = [];
    const transport = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url, init });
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
    const completeConnection = vi.fn(
      async (_input: Parameters<MetaOAuthStore["completeConnection"]>[0]) => ({
        connectionId: "connection",
      }),
    );
    const oauth = createMetaOAuthService({
      config,
      transport,
      store: store({ completeConnection }),
    });
    const state = stateFrom((await oauth.start(context)).redirectUrl);
    const result = await oauth.callback({
      context,
      requestUrl: `${config.redirectUri}?code=secret-code&state=${state}`,
      state,
      code: "secret-code",
    });
    expect(result).toEqual({ status: "connected", connectionId: "connection" });
    expect(JSON.stringify(result)).not.toContain("private-access-token");
    expect(JSON.stringify(completeConnection.mock.calls[0]?.[0])).not.toContain(
      "secret-code",
    );
    expect(calls).toHaveLength(4);
    expect(calls.every(({ init }) => init.redirect === "error")).toBe(true);
    expect(calls.every(({ init }) => init.signal instanceof AbortSignal)).toBe(
      true,
    );
  });

  it("refuses a truncated account page and closes only the exact current flow as failed", async () => {
    const markFlowStatus = vi.fn(async () => true);
    const completeConnection = vi.fn(async () => ({
      connectionId: "must-not-commit",
    }));
    const transport = async (url: URL, _init: RequestInit) => {
      if (url.pathname.endsWith("/oauth/access_token"))
        return Response.json({ access_token: "synthetic-token" });
      if (url.pathname.endsWith("/me/permissions"))
        return Response.json({
          data: [
            { permission: "ads_read", status: "granted" },
            { permission: "ads_management", status: "granted" },
          ],
        });
      if (url.pathname.endsWith("/me/adaccounts"))
        return Response.json({
          data: [],
          paging: { next: "https://graph.facebook.com/unknown" },
        });
      if (url.pathname.endsWith("/me")) return Response.json({ id: "1001" });
      return new Response("{}", { status: 404 });
    };
    const oauth = createMetaOAuthService({
      config,
      transport,
      store: store({ markFlowStatus, completeConnection }),
    });
    const state = stateFrom((await oauth.start(context)).redirectUrl);
    await expect(
      oauth.callback({
        context,
        requestUrl: `${config.redirectUri}?code=provider-code&state=${state}`,
        state,
        code: "provider-code",
      }),
    ).rejects.toThrow("Meta connection verification failed");
    expect(markFlowStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        stateHash: expect.any(String),
        status: "failed",
      }),
    );
    expect(completeConnection).not.toHaveBeenCalled();
  });
});
