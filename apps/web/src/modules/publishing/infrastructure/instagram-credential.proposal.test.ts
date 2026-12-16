import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProviderOAuthProtocol } from "@/modules/publishing/infrastructure/oauth-protocols";
import { createCredentialVault } from "@/modules/publishing/infrastructure/secrets";
import type { ProviderTransport } from "@/modules/publishing/infrastructure/transport";
import {
  assertGenericCredentialPayload,
  instagramPublicationPrerequisite,
  legacyCredentialProjection,
  parseCredentialPayload,
} from "./instagram-credential-codec";

vi.hoisted(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("proposal_external_http_denied");
  });
});
const scopes = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "ads_read",
];
const legacy = (expiresAt = new Date(Date.now() + 3600000).toISOString()) => ({
  accessToken: "page-token",
  refreshToken: null,
  scopes: [...scopes],
  expiresAt,
});
const rich = () => {
  const base = legacy();
  return {
    ...base,
    instagramFacebookLogin: {
      protocol: "instagram_facebook_login_v1" as const,
      appId: "123456",
      graphVersion: "v27.0",
      userAccessToken: "actual-user-token",
      facebookUserId: "987654321",
      userExpiresAt: base.expiresAt,
      pageId: "123456789",
      pageTasks: ["ANALYZE", "CREATE_CONTENT"],
      professionalAccountId: "17840000000000001",
      observedAt: new Date().toISOString(),
    },
  };
};
const binding = {
  workspaceId: "c8e37767-d0d2-4686-96ea-f677980a777f",
  provider: "instagram",
  keyId: "controlled-key",
  subjectRef: "account",
  purpose: "publishing",
};
function controlled(
  options: {
    page?: Record<string, unknown>;
    onAccounts?: () => void;
    permissions?: Array<{ permission: string; status: string }>;
  } = {},
) {
  const calls: Array<{ url: string; token?: string }> = [];
  const transport: ProviderTransport = {
    request: async (_provider, input) => {
      calls.push({ url: input.url, token: input.token });
      const url = new URL(input.url);
      if (url.origin !== "https://graph.facebook.com")
        throw new Error("unexpected_origin");
      if (url.pathname.endsWith("/oauth/access_token"))
        return Response.json({
          access_token: "actual-user-token",
          expires_in: 3600,
        });
      if (url.pathname.endsWith("/me"))
        return Response.json({ id: "987654321" });
      if (url.pathname.endsWith("/me/permissions"))
        return Response.json({
          data:
            options.permissions ??
            scopes.map((permission) => ({ permission, status: "granted" })),
        });
      if (url.pathname.endsWith("/me/accounts")) {
        options.onAccounts?.();
        return Response.json({
          data: [
            {
              id: "123456789",
              name: "Actual selected Page",
              access_token: "page-token",
              tasks: ["ANALYZE", "CREATE_CONTENT"],
              instagram_business_account: {
                id: "17840000000000001",
                username: "owned",
              },
              ...options.page,
            },
          ],
        });
      }
      throw new Error("unexpected_controlled_url");
    },
  };
  return { transport, calls };
}
beforeEach(() => {
  vi.stubEnv("META_APP_ID", "123456");
  vi.stubEnv("META_APP_SECRET", "controlled");
  vi.stubEnv("META_GRAPH_VERSION", "v27.0");
});
afterEach(() => vi.unstubAllEnvs());
describe("PROPOSAL closed Facebook Login credential variant", () => {
  it("retains the actual User exchange separately from the Page token and copies only actual grants/tasks/subjects", async () => {
    const c = controlled({
      permissions: [
        ...scopes.map((permission) => ({ permission, status: "granted" })),
        { permission: "ads_management", status: "declined" },
      ],
    });
    const p = createProviderOAuthProtocol("instagram", c.transport),
      token = await p.exchangeCode({
        code: "actual-code",
        redirectUri: "https://app.example.test/callback",
      });
    const [candidate] = await p.discoverAccounts(token);
    expect(candidate.credential.accessToken).toBe("page-token");
    expect(candidate.credential.scopes).toEqual(scopes);
    expect(candidate.credential).toMatchObject({
      instagramFacebookLogin: {
        protocol: "instagram_facebook_login_v1",
        userAccessToken: "actual-user-token",
        appId: "123456",
        graphVersion: "v27.0",
        pageId: "123456789",
        pageTasks: ["ANALYZE", "CREATE_CONTENT"],
        professionalAccountId: candidate.providerSubject,
      },
    });
    const enumeration = c.calls.find((v) => v.url.includes("/me/accounts"))!;
    expect(new URL(enumeration.url).searchParams.get("fields")).toContain(
      "tasks",
    );
    expect(
      c.calls
        .filter((v) => !v.url.includes("oauth/access_token"))
        .every((v) => v.token === "actual-user-token"),
    ).toBe(true);
    expect(candidate.credential.scopes).not.toContain("ads_management");
  });
  it("rejects supplied Page credentials instead of relabelling them as a User exchange", async () => {
    const c = controlled(),
      p = createProviderOAuthProtocol("instagram", c.transport);
    await expect(p.discoverAccounts(legacy())).rejects.toThrow(
      /original Facebook User exchange/,
    );
    expect(c.calls).toHaveLength(0);
  });
  it("rejects a cloned or changed exchange object before discovery HTTP", async () => {
    const c = controlled(),
      p = createProviderOAuthProtocol("instagram", c.transport),
      v = await p.exchangeCode({
        code: "code",
        redirectUri: "https://app.example.test/callback",
      });
    await expect(p.discoverAccounts({ ...v })).rejects.toThrow(
      /original Facebook User exchange/,
    );
    v.accessToken = "replacement-page-token";
    await expect(p.discoverAccounts(v)).rejects.toThrow(
      /original Facebook User exchange/,
    );
    expect(c.calls).toHaveLength(1);
  });
  it.each(["META_APP_ID", "META_GRAPH_VERSION"])(
    "rejects %s changes during actual discovery",
    async (name) => {
      const c = controlled({
          onAccounts: () =>
            vi.stubEnv(
              name,
              name === "META_APP_ID" ? "different-app" : "v28.0",
            ),
        }),
        p = createProviderOAuthProtocol("instagram", c.transport),
        v = await p.exchangeCode({
          code: "code",
          redirectUri: "https://app.example.test/callback",
        });
      await expect(p.discoverAccounts(v)).rejects.toThrow(
        /configuration changed/,
      );
    },
  );
  it.each([
    { id: undefined },
    { tasks: undefined },
    { id: "wrong-page-id" },
    { tasks: ["CREATE_CONTENT", "CREATE_CONTENT"] },
  ])("does not invent missing/malformed Page evidence %j", async (page) => {
    const c = controlled({ page }),
      p = createProviderOAuthProtocol("instagram", c.transport),
      v = await p.exchangeCode({
        code: "code",
        redirectUri: "https://app.example.test/callback",
      });
    await expect(p.discoverAccounts(v)).rejects.toThrow();
  });
  it("does not expand existing requested scopes or infer a declined content grant", async () => {
    const c = controlled({
        permissions: scopes.map((permission) => ({
          permission,
          status:
            permission === "instagram_content_publish" ? "declined" : "granted",
        })),
      }),
      p = createProviderOAuthProtocol("instagram", c.transport);
    const requested = [
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement",
    ];
    expect(
      p
        .buildAuthorizationUrl({
          state: "state",
          redirectUri: "https://app.example.test/callback",
          scopes: requested,
        })
        .searchParams.get("scope"),
    ).toBe(requested.join(" "));
    const [candidate] = await p.discoverAccounts(
      await p.exchangeCode({
        code: "code",
        redirectUri: "https://app.example.test/callback",
      }),
    );
    expect(candidate.capabilities.instagram_reels).toBe(false);
    expect(candidate.credential.scopes).not.toContain(
      "instagram_content_publish",
    );
  });
  it("opens and reseals the unversioned Page payload without fabricating a User variant", async () => {
    const key = randomBytes(32),
      vault = createCredentialVault({ getKey: async () => key }),
      payload = legacy();
    const sealed = await vault.seal(binding, payload),
      opened = await vault.open(binding, sealed);
    expect(opened).toEqual(payload);
    expect(opened.instagramFacebookLogin).toBeUndefined();
    expect(
      (await vault.open(binding, await vault.seal(binding, opened)))
        .accessToken,
    ).toBe("page-token");
    expect(
      instagramPublicationPrerequisite(opened, {
        professionalAccountId: "17840000000000001",
        appId: "123456",
        graphVersion: "v27.0",
        now: new Date(),
      }),
    ).toEqual({
      state: "unavailable",
      reason: "facebook_user_reconnect_required",
    });
  });
  it("encrypts the new variant with the original AAD and leaves generic read accessToken as Page", async () => {
    const key = randomBytes(32),
      vault = createCredentialVault({ getKey: async () => key }),
      payload = rich(),
      sealed = await vault.seal(binding, payload);
    const opened = await vault.open(binding, sealed);
    expect(opened).toEqual(payload);
    expect(opened.accessToken).toBe("page-token");
    expect(opened.instagramFacebookLogin?.userAccessToken).toBe(
      "actual-user-token",
    );
    await expect(
      vault.open({ ...binding, subjectRef: "foreign-account" }, sealed),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      vault.seal({ ...binding, provider: "youtube" }, payload),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
  });
  it.each([
    { protocol: "instagram_facebook_login_v2" },
    { userAccessToken: "user\r\nheader" },
    { unexpected: "claim" },
    { pageTasks: ["CREATE_CONTENT", "CREATE_CONTENT"] },
  ])("rejects unknown variants and invalid inner fields %j", (change) => {
    const payload = rich();
    expect(
      parseCredentialPayload(
        {
          ...payload,
          instagramFacebookLogin: {
            ...payload.instagramFacebookLogin,
            ...change,
          },
        },
        "instagram",
      ),
    ).toBeNull();
  });
  it("keeps the generic legacy readonly projection free of nested User material and rejects generic enriched writes", () => {
    const payload = rich();
    expect(legacyCredentialProjection(payload)).toEqual(
      legacy(payload.expiresAt),
    );
    expect(legacyCredentialProjection(payload)).not.toHaveProperty(
      "instagramFacebookLogin",
    );
    expect(JSON.stringify(legacyCredentialProjection(payload))).not.toContain(
      "actual-user-token",
    );
    expect(() => assertGenericCredentialPayload(payload)).toThrow(
      /private producer/,
    );
    expect(() => assertGenericCredentialPayload(legacy())).not.toThrow();
  });
  it("retains BM uncertainty unless actual preexisting ads permission is present and never guesses tasks", () => {
    const payload = rich(),
      expected = {
        professionalAccountId: "17840000000000001",
        appId: "123456",
        graphVersion: "v27.0",
        now: new Date(),
      };
    expect(instagramPublicationPrerequisite(payload, expected).state).toBe(
      "retained_credential",
    );
    expect(
      instagramPublicationPrerequisite(
        { ...payload, scopes: payload.scopes.filter((s) => s !== "ads_read") },
        expected,
      ),
    ).toEqual({
      state: "unavailable",
      reason: "conditional_page_role_unverified",
    });
    expect(
      instagramPublicationPrerequisite(
        {
          ...payload,
          instagramFacebookLogin: {
            ...payload.instagramFacebookLogin,
            pageTasks: ["ANALYZE"],
          },
        },
        expected,
      ),
    ).toEqual({
      state: "unavailable",
      reason: "facebook_publication_permission_missing",
    });
    expect(
      instagramPublicationPrerequisite(payload, {
        ...expected,
        professionalAccountId: "17849999999999999",
      }),
    ).toEqual({
      state: "unavailable",
      reason: "facebook_login_binding_changed",
    });
  });
});
