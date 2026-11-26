import type { LegacyCredentialPayload } from "../application/credential-payload";
import {
  hasYouTubePublicationGrant,
  hasYouTubeReadGrant,
} from "../domain/youtube-scopes";
import "server-only";
import { z } from "zod";
import type { ConnectionProtocolPort } from "../application/ports";
import {
  captureLegacyCredentialPayload,
  instagramFacebookLoginCredentialSchema,
} from "./instagram-credential-codec";
import type { ProviderName, ProviderTransport } from "./transport";
import {
  assertSuccess,
  ProviderRequestNotStartedError,
  responseJson,
} from "./transport";

export class OAuthExchangeError extends Error {
  constructor(readonly effect: "definite_no_effect" | "ambiguous") {
    super("Provider authorization could not be completed.");
    this.name = "OAuthExchangeError";
  }
}

type OAuthAccount = Awaited<
  ReturnType<ConnectionProtocolPort["discoverAccounts"]>
>[number];

const tokenReply = z.object({
  access_token: z.string().min(1).max(16_384),
  refresh_token: z.string().max(16_384).nullable().optional(),
  expires_in: z.number().int().positive().max(31_536_000).optional(),
  scope: z.string().max(4096).optional(),
});

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.length > 2048)
    throw new Error("Provider authorization is not configured.");
  return value;
}

function scopeList(value: string | undefined) {
  return value ? [...new Set(value.split(/[ ,]+/).filter(Boolean))] : [];
}

function tokenData(value: unknown) {
  const parsed = tokenReply.safeParse(value);
  if (!parsed.success) throw new OAuthExchangeError("ambiguous");
  const expiresAt = parsed.data.expires_in
    ? new Date(Date.now() + parsed.data.expires_in * 1000).toISOString()
    : null;
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? null,
    scopes: scopeList(parsed.data.scope),
    expiresAt,
  };
}

function authorizeUrl(
  provider: ProviderName,
  input: { state: string; redirectUri: string; scopes: readonly string[] },
): URL {
  const clientId =
    provider === "tiktok"
      ? requiredEnv("TIKTOK_CLIENT_KEY")
      : provider === "instagram"
        ? requiredEnv("META_APP_ID")
        : provider === "youtube"
          ? requiredEnv("GOOGLE_CLIENT_ID")
          : requiredEnv("LINKEDIN_CLIENT_ID");
  const url =
    provider === "tiktok"
      ? new URL("https://www.tiktok.com/v2/auth/authorize/")
      : provider === "instagram"
        ? new URL(
            `https://www.facebook.com/${requiredEnv("META_GRAPH_VERSION")}/dialog/oauth`,
          )
        : provider === "youtube"
          ? new URL("https://accounts.google.com/o/oauth2/v2/auth")
          : new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.searchParams.set(
    provider === "tiktok" ? "client_key" : "client_id",
    clientId,
  );
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set(
    "scope",
    input.scopes.join(provider === "tiktok" ? "," : " "),
  );
  if (provider === "youtube") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("prompt", "consent");
  }
  if (provider === "instagram") url.searchParams.set("auth_type", "rerequest");
  return url;
}

async function postForm(
  transport: ProviderTransport,
  provider: ProviderName,
  url: string,
  fields: Record<string, string>,
) {
  let response: Response;
  try {
    response = await transport.request(provider, {
      url,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
      timeoutMs: 10_000,
    });
  } catch (error) {
    if (error instanceof ProviderRequestNotStartedError) throw error;
    throw new OAuthExchangeError("ambiguous");
  }
  if (response.status >= 400 && response.status < 500)
    throw new OAuthExchangeError("definite_no_effect");
  if (response.status >= 500) throw new OAuthExchangeError("ambiguous");
  await assertSuccess(response);
  return responseJson(response);
}

async function exchange(
  transport: ProviderTransport,
  provider: ProviderName,
  code: string,
  redirectUri: string,
) {
  let values: Record<string, string>;
  let url: string;
  if (provider === "tiktok") {
    url = "https://open.tiktokapis.com/v2/oauth/token/";
    values = {
      client_key: requiredEnv("TIKTOK_CLIENT_KEY"),
      client_secret: requiredEnv("TIKTOK_CLIENT_SECRET"),
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    };
  } else if (provider === "instagram") {
    const metaVersion = requiredEnv("META_GRAPH_VERSION");
    const tokenUrl = new URL(
      `https://graph.facebook.com/${metaVersion}/oauth/access_token`,
    );
    tokenUrl.searchParams.set("client_id", requiredEnv("META_APP_ID"));
    tokenUrl.searchParams.set("client_secret", requiredEnv("META_APP_SECRET"));
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("code", code);
    let response: Response;
    try {
      response = await transport.request("instagram", {
        url: tokenUrl.toString(),
        timeoutMs: 10_000,
      });
    } catch (error) {
      if (error instanceof ProviderRequestNotStartedError) throw error;
      throw new OAuthExchangeError("ambiguous");
    }
    if (response.status >= 400 && response.status < 500)
      throw new OAuthExchangeError("definite_no_effect");
    if (response.status >= 500) throw new OAuthExchangeError("ambiguous");
    await assertSuccess(response);
    return tokenData(await responseJson(response));
  } else if (provider === "youtube") {
    url = "https://oauth2.googleapis.com/token";
    values = {
      client_id: requiredEnv("GOOGLE_CLIENT_ID"),
      client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"),
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    };
  } else {
    url = "https://www.linkedin.com/oauth/v2/accessToken";
    values = {
      client_id: requiredEnv("LINKEDIN_CLIENT_ID"),
      client_secret: requiredEnv("LINKEDIN_CLIENT_SECRET"),
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    };
  }
  return tokenData(await postForm(transport, provider, url, values));
}

function capabilities(
  provider: ProviderName,
  scopes: readonly string[],
): Readonly<Record<string, boolean>> {
  const has = (scope: string) => scopes.includes(scope);
  switch (provider) {
    case "tiktok":
      return {
        tiktok_direct: has("video.publish"),
        tiktok_inbox: has("video.upload"),
      };
    case "instagram":
      return {
        instagram_reels:
          has("instagram_basic") && has("instagram_content_publish"),
      };
    case "youtube":
      return {
        youtube_shorts: hasYouTubePublicationGrant(scopes),
      };
    case "linkedin":
      return {
        linkedin_video: has("w_member_social") || has("w_organization_social"),
      };
  }
}

export function createProviderOAuthProtocol(
  provider: ProviderName,
  transport: ProviderTransport,
): ConnectionProtocolPort {
  const facebookExchanges = new WeakMap<
    object,
    Readonly<{
      appId: string;
      graphVersion: string;
      credential: LegacyCredentialPayload;
    }>
  >();
  return {
    buildAuthorizationUrl: (input) => authorizeUrl(provider, input),
    exchangeCode: async (input) => {
      const meta =
        provider === "instagram"
          ? {
              appId: requiredEnv("META_APP_ID"),
              graphVersion: requiredEnv("META_GRAPH_VERSION"),
            }
          : null;
      const credential = await exchange(
        transport,
        provider,
        input.code,
        input.redirectUri,
      );
      if (meta)
        facebookExchanges.set(
          credential,
          Object.freeze({
            ...meta,
            credential: captureLegacyCredentialPayload(credential),
          }),
        );
      return credential;
    },
    discoverAccounts: async (credential): Promise<OAuthAccount[]> => {
      const issued =
        provider === "instagram"
          ? facebookExchanges.get(credential)
          : undefined;
      let accessToken: string;
      if (provider === "instagram") {
        if (!issued)
          throw new Error(
            "A current original Facebook User exchange is required.",
          );
        const supplied = captureLegacyCredentialPayload(credential);
        if (JSON.stringify(supplied) !== JSON.stringify(issued.credential))
          throw new Error(
            "A current original Facebook User exchange is required.",
          );
        accessToken = issued.credential.accessToken;
      } else accessToken = credential.accessToken;
      if (provider === "tiktok") {
        const url = new URL("https://open.tiktokapis.com/v2/user/info/");
        url.searchParams.set(
          "fields",
          credential.scopes.includes("user.info.profile")
            ? "open_id,display_name,username"
            : "open_id,display_name",
        );
        const response = await transport.request(provider, {
          url: url.toString(),
          token: accessToken,
          timeoutMs: 10_000,
        });
        await assertSuccess(response);
        const parsed = z
          .object({
            data: z.object({
              user: z.object({
                open_id: z.string().min(1).max(256),
                display_name: z.string().min(1).max(200),
                username: z.string().max(200).optional(),
              }),
            }),
            error: z.object({ code: z.string() }),
          })
          .safeParse(await responseJson(response));
        if (!parsed.success || parsed.data.error.code !== "ok")
          throw new Error("TikTok account identity could not be verified.");
        return [
          {
            providerSubject: parsed.data.data.user.open_id,
            displayName: parsed.data.data.user.display_name,
            handle: parsed.data.data.user.username ?? null,
            capabilities: capabilities(provider, credential.scopes),
            credential: {
              accessToken,
              refreshToken: credential.refreshToken,
              scopes: credential.scopes,
              expiresAt: credential.expiresAt,
            },
          },
        ];
      }
      if (provider === "youtube") {
        if (!hasYouTubeReadGrant(credential.scopes))
          throw new Error(
            "YouTube account discovery requires an actual read grant.",
          );
        const url = new URL("https://www.googleapis.com/youtube/v3/channels");
        url.searchParams.set("part", "id,snippet");
        url.searchParams.set("mine", "true");
        const response = await transport.request(provider, {
          url: url.toString(),
          token: accessToken,
          timeoutMs: 10_000,
        });
        await assertSuccess(response);
        const parsed = z
          .object({
            items: z.array(
              z.object({
                id: z.string().min(1).max(256),
                snippet: z.object({
                  title: z.string().min(1).max(200),
                  customUrl: z.string().max(200).optional(),
                }),
              }),
            ),
          })
          .safeParse(await responseJson(response));
        if (!parsed.success)
          throw new Error("Google did not return an authorized channel.");
        return parsed.data.items.map((item) => ({
          providerSubject: item.id,
          displayName: item.snippet.title,
          handle: item.snippet.customUrl ?? null,
          capabilities: capabilities(provider, credential.scopes),
          credential: {
            accessToken,
            refreshToken: credential.refreshToken,
            scopes: credential.scopes,
            expiresAt: credential.expiresAt,
          },
        }));
      }
      if (provider === "instagram") {
        const source = issued;
        const sameExchange = () =>
          source &&
          source.appId === requiredEnv("META_APP_ID") &&
          source.graphVersion === requiredEnv("META_GRAPH_VERSION");
        if (!sameExchange() || !source)
          throw new Error(
            "A current original Facebook User exchange is required.",
          );
        const version = source.graphVersion;
        const identityUrl = new URL(`https://graph.facebook.com/${version}/me`);
        identityUrl.searchParams.set("fields", "id");
        const identityResponse = await transport.request(provider, {
          url: identityUrl.toString(),
          token: accessToken,
          timeoutMs: 10_000,
        });
        await assertSuccess(identityResponse);
        const identity = z
          .object({ id: z.string().regex(/^[1-9][0-9]{0,63}$/u) })
          .safeParse(await responseJson(identityResponse));
        if (!identity.success || !sameExchange())
          throw new Error(
            "Original Facebook User identity could not be verified.",
          );
        const permissionsUrl = new URL(
          `https://graph.facebook.com/${version}/me/permissions`,
        );
        const permissionsResponse = await transport.request(provider, {
          url: permissionsUrl.toString(),
          token: accessToken,
          timeoutMs: 10_000,
        });
        await assertSuccess(permissionsResponse);
        const permissions = z
          .object({
            data: z.array(
              z.object({
                permission: z.string().min(1).max(128),
                status: z.enum(["granted", "declined", "expired"]),
              }),
            ),
          })
          .safeParse(await responseJson(permissionsResponse));
        if (!permissions.success)
          throw new Error("Meta permissions could not be verified.");
        const actualScopes = permissions.data.data
          .filter((item) => item.status === "granted")
          .map((item) => item.permission);
        const url = new URL(
          `https://graph.facebook.com/${version}/me/accounts`,
        );
        url.searchParams.set(
          "fields",
          "id,name,access_token,tasks,instagram_business_account{id,username}",
        );
        const response = await transport.request(provider, {
          url: url.toString(),
          token: accessToken,
          timeoutMs: 10_000,
        });
        await assertSuccess(response);
        const parsed = z
          .object({
            data: z.array(
              z.object({
                id: z.string().regex(/^[1-9][0-9]{0,63}$/u),
                name: z.string().min(1).max(200),
                access_token: z.string().min(1).max(16_384),
                tasks: z
                  .array(
                    z
                      .string()
                      .min(1)
                      .max(64)
                      .regex(/^[A-Z][A-Z_]*$/u),
                  )
                  .max(64),
                instagram_business_account: z
                  .object({
                    id: z.string().min(1).max(256),
                    username: z.string().max(200).optional(),
                  })
                  .optional(),
              }),
            ),
          })
          .safeParse(await responseJson(response));
        if (!parsed.success)
          throw new Error("Meta did not return verified Instagram accounts.");
        if (!sameExchange())
          throw new Error(
            "Facebook Login configuration changed during discovery.",
          );
        return parsed.data.data.flatMap((page) =>
          page.instagram_business_account
            ? [
                {
                  providerSubject: page.instagram_business_account.id,
                  displayName: page.name,
                  handle: page.instagram_business_account.username ?? null,
                  capabilities: capabilities(provider, actualScopes),
                  credential: {
                    accessToken: page.access_token,
                    refreshToken: null,
                    scopes: actualScopes,
                    expiresAt: source.credential.expiresAt,
                    instagramFacebookLogin:
                      instagramFacebookLoginCredentialSchema.parse({
                        protocol: "instagram_facebook_login_v1",
                        appId: source.appId,
                        graphVersion: source.graphVersion,
                        userAccessToken: accessToken,
                        facebookUserId: identity.data.id,
                        userExpiresAt: source.credential.expiresAt,
                        pageId: page.id,
                        pageTasks: page.tasks,
                        professionalAccountId:
                          page.instagram_business_account.id,
                        observedAt: new Date().toISOString(),
                      }),
                  },
                },
              ]
            : [],
        );
      }
      const userInfoResponse = await transport.request(provider, {
        url: "https://api.linkedin.com/v2/userinfo",
        token: accessToken,
        headers: { "X-Restli-Protocol-Version": "2.0.0" },
        timeoutMs: 10_000,
      });
      await assertSuccess(userInfoResponse);
      const user = z
        .object({
          sub: z.string().min(1).max(256),
          name: z.string().min(1).max(200),
        })
        .safeParse(await responseJson(userInfoResponse));
      if (!user.success)
        throw new Error("LinkedIn member identity could not be verified.");
      const accounts: OAuthAccount[] = [
        {
          providerSubject: `urn:li:person:${user.data.sub}`,
          displayName: user.data.name,
          handle: null,
          capabilities: {
            linkedin_video: credential.scopes.includes("w_member_social"),
          },
          credential: {
            accessToken,
            refreshToken: credential.refreshToken,
            scopes: credential.scopes,
            expiresAt: credential.expiresAt,
          },
        },
      ];
      if (credential.scopes.includes("w_organization_social")) {
        const apiVersion = requiredEnv("LINKEDIN_VERSION");
        if (!/^20\d{4}$/.test(apiVersion))
          throw new Error("LinkedIn API version is not configured correctly.");
        const aclsUrl = new URL(
          "https://api.linkedin.com/rest/organizationalEntityAcls",
        );
        aclsUrl.searchParams.set("q", "roleAssignee");
        aclsUrl.searchParams.set("role", "ADMINISTRATOR");
        aclsUrl.searchParams.set(
          "projection",
          "(elements*(organizationalTarget))",
        );
        const aclsResponse = await transport.request(provider, {
          url: aclsUrl.toString(),
          token: accessToken,
          headers: {
            "Linkedin-Version": apiVersion,
            "X-Restli-Protocol-Version": "2.0.0",
          },
          timeoutMs: 10_000,
        });
        await assertSuccess(aclsResponse);
        const acls = z
          .object({
            elements: z.array(
              z.object({ organizationalTarget: z.string().max(256) }),
            ),
          })
          .safeParse(await responseJson(aclsResponse));
        if (!acls.success)
          throw new Error(
            "LinkedIn organization authority could not be verified.",
          );
        for (const acl of acls.data.elements) {
          if (!/^urn:li:organization:[0-9]+$/.test(acl.organizationalTarget))
            continue;
          const organizationId = acl.organizationalTarget.slice(
            "urn:li:organization:".length,
          );
          const organizationResponse = await transport.request(provider, {
            url: `https://api.linkedin.com/rest/organizations/${organizationId}`,
            token: accessToken,
            headers: {
              "Linkedin-Version": apiVersion,
              "X-Restli-Protocol-Version": "2.0.0",
            },
            timeoutMs: 10_000,
          });
          await assertSuccess(organizationResponse);
          const organization = z
            .object({
              id: z.string().min(1).max(256),
              localizedName: z.string().min(1).max(200),
            })
            .safeParse(await responseJson(organizationResponse));
          if (!organization.success || organization.data.id !== organizationId)
            continue;
          accounts.push({
            providerSubject: acl.organizationalTarget,
            displayName: organization.data.localizedName,
            handle: null,
            capabilities: { linkedin_video: true },
            credential: {
              accessToken,
              refreshToken: credential.refreshToken,
              scopes: credential.scopes,
              expiresAt: credential.expiresAt,
            },
          });
        }
      }
      return accounts;
    },
    revoke: async ({ token }) => {
      const url =
        provider === "tiktok"
          ? "https://open.tiktokapis.com/v2/oauth/revoke/"
          : provider === "youtube"
            ? `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`
            : provider === "linkedin"
              ? "https://www.linkedin.com/oauth/v2/revoke"
              : `https://graph.facebook.com/${requiredEnv("META_GRAPH_VERSION")}/me/permissions`;
      if (provider === "tiktok") {
        await postForm(transport, provider, url, {
          client_key: requiredEnv("TIKTOK_CLIENT_KEY"),
          client_secret: requiredEnv("TIKTOK_CLIENT_SECRET"),
          token,
        });
      } else if (provider === "linkedin") {
        await postForm(transport, provider, url, {
          client_id: requiredEnv("LINKEDIN_CLIENT_ID"),
          client_secret: requiredEnv("LINKEDIN_CLIENT_SECRET"),
          token,
        });
      } else if (provider === "youtube") {
        const response = await transport.request(provider, {
          url,
          method: "POST",
          timeoutMs: 10_000,
        });
        await assertSuccess(response);
      } else {
        const revokeUrl = new URL(url);
        revokeUrl.searchParams.set("access_token", token);
        const response = await transport.request(provider, {
          url: revokeUrl.toString(),
          method: "DELETE",
          timeoutMs: 10_000,
        });
        await assertSuccess(response);
      }
    },
  };
}
