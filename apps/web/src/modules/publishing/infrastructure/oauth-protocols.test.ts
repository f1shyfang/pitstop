import { afterEach, describe, expect, it } from "vitest";
import {
  createProviderOAuthProtocol,
  OAuthExchangeError,
} from "./oauth-protocols";
import type { ProviderTransport } from "./transport";

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("provider OAuth protocol adapters", () => {
  it("builds TikTok consent navigation and validates the exchanged grant envelope", async () => {
    process.env.TIKTOK_CLIENT_KEY = "client-key";
    process.env.TIKTOK_CLIENT_SECRET = "client-secret";
    const calls: { url: string; body?: BodyInit; method?: string }[] = [];
    const transport: ProviderTransport = {
      request: async (_provider, input) => {
        calls.push(input);
        return Response.json({
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 3600,
          scope: "user.info.basic,video.upload",
        });
      },
    };
    const protocol = createProviderOAuthProtocol("tiktok", transport);
    const authUrl = protocol.buildAuthorizationUrl({
      state: "random-state",
      redirectUri: "https://app.example.test/api/publishing/oauth/callback",
      scopes: ["user.info.basic", "video.upload"],
    });
    expect(authUrl.origin).toBe("https://www.tiktok.com");
    expect(authUrl.searchParams.get("state")).toBe("random-state");
    expect(authUrl.searchParams.get("client_key")).toBe("client-key");
    expect(authUrl.searchParams.has("client_id")).toBe(false);
    expect(authUrl.searchParams.get("scope")).toBe(
      "user.info.basic,video.upload",
    );
    const grant = await protocol.exchangeCode({
      code: "one-time-code",
      redirectUri: "https://app.example.test/api/publishing/oauth/callback",
    });
    expect(grant).toMatchObject({
      accessToken: "access",
      refreshToken: "refresh",
      scopes: ["user.info.basic", "video.upload"],
    });
    const form = new URLSearchParams(String(calls[0]?.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("one-time-code");
    expect(calls[0]?.url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
  });

  it.each([false, true])(
    "requests TikTok username only with an actual profile grant: %s",
    async (profile) => {
      const scopes = [
        "user.info.basic",
        "video.publish",
        ...(profile ? ["user.info.profile"] : []),
      ];
      const protocol = createProviderOAuthProtocol("tiktok", {
        request: async (_provider, input) => {
          expect(new URL(input.url).searchParams.get("fields")).toBe(
            profile ? "open_id,display_name,username" : "open_id,display_name",
          );
          return Response.json({
            error: { code: "ok" },
            data: {
              user: {
                open_id: "actual-open-id",
                display_name: "Actual creator",
                ...(profile ? { username: "actual_username" } : {}),
              },
            },
          });
        },
      });
      const accounts = await protocol.discoverAccounts({
        accessToken: "controlled",
        refreshToken: null,
        scopes,
        expiresAt: null,
      });
      expect(accounts).toHaveLength(1);
      expect(accounts[0]?.handle).toBe(profile ? "actual_username" : null);
      expect(accounts[0]?.providerSubject).toBe("actual-open-id");
    },
  );
  it("discovers YouTube channels and carries the actual granted scope and refresh token", async () => {
    process.env.GOOGLE_CLIENT_ID = "client";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    const transport: ProviderTransport = {
      request: async (_provider, input) => {
        if (input.url.includes("/token"))
          return Response.json({
            access_token: "access",
            refresh_token: "refresh",
            expires_in: 3600,
            scope:
              "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
          });
        expect(input.token).toBe("access");
        return Response.json({
          items: [
            {
              id: "channel-1",
              snippet: { title: "Channel", customUrl: "@channel" },
            },
          ],
        });
      },
    };
    const protocol = createProviderOAuthProtocol("youtube", transport);
    const credential = await protocol.exchangeCode({
      code: "code",
      redirectUri: "https://app.example.test/callback",
    });
    const candidates = await protocol.discoverAccounts(credential);
    expect(candidates[0]).toMatchObject({
      providerSubject: "channel-1",
      displayName: "Channel",
      capabilities: { youtube_shorts: true },
      credential: { refreshToken: "refresh", scopes: credential.scopes },
    });
  });

  it("uses Meta permission evidence for Instagram capability instead of requested scopes", async () => {
    process.env.META_APP_ID = "meta-client";
    process.env.META_APP_SECRET = "meta-secret";
    process.env.META_GRAPH_VERSION = "v99.0";
    const transport: ProviderTransport = {
      request: async (_provider, input) => {
        if (input.url.includes("oauth/access_token"))
          return Response.json({
            access_token: "user-token",
            expires_in: 3000,
          });
        if (new URL(input.url).pathname.endsWith("/me"))
          return Response.json({ id: "987654321" });
        if (input.url.includes("/permissions"))
          return Response.json({
            data: [
              { permission: "instagram_basic", status: "granted" },
              { permission: "instagram_content_publish", status: "declined" },
            ],
          });
        return Response.json({
          data: [
            {
              id: "123456789",
              name: "Page",
              access_token: "page-token",
              tasks: ["CREATE_CONTENT"],
              instagram_business_account: {
                id: "17840000000000001",
                username: "studio",
              },
            },
          ],
        });
      },
    };
    const protocol = createProviderOAuthProtocol("instagram", transport);
    const credential = await protocol.exchangeCode({
      code: "code",
      redirectUri: "https://app.example.test/callback",
    });
    expect(credential.scopes).toEqual([]);
    const [candidate] = await protocol.discoverAccounts(credential);
    expect(candidate).toMatchObject({
      providerSubject: "17840000000000001",
      credential: { accessToken: "page-token", scopes: ["instagram_basic"] },
      capabilities: { instagram_reels: false },
    });
  });

  it("marks an interrupted authorization-code exchange ambiguous without exposing errors", async () => {
    process.env.GOOGLE_CLIENT_ID = "client";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    const transport: ProviderTransport = {
      request: async () => {
        throw new Error("sensitive-code-sentinel");
      },
    };
    const protocol = createProviderOAuthProtocol("youtube", transport);
    let error: unknown;
    try {
      await protocol.exchangeCode({
        code: "one-time-code",
        redirectUri: "https://app.example.test/callback",
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(OAuthExchangeError);
    expect(error).toMatchObject({ effect: "ambiguous" });
    expect(String(error)).not.toContain("sentinel");
    expect(error).not.toHaveProperty("cause");
  });

  it("does not report YouTube revocation success for a rejected provider response", async () => {
    process.env.GOOGLE_CLIENT_ID = "client";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    const protocol = createProviderOAuthProtocol("youtube", {
      request: async () =>
        Response.json({ error: "invalid_token" }, { status: 400 }),
    });
    await expect(protocol.revoke({ token: "expired-token" })).rejects.toThrow(
      /rejected/,
    );
  });
});
