import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const runtime = vi.hoisted(() => {
  const value = {
    db: null as AppDb | null,
    clerkUserId: "",
    sessionId: "",
    transport: null as typeof fetch | null,
  };
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!value.transport)
        throw new Error("external_http_denied_before_fixture");
      return value.transport(input, init);
    },
  );
  return value;
});
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!runtime.db) throw new Error("owned_database_required");
    return runtime.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: runtime.clerkUserId,
    sessionId: runtime.sessionId,
  }),
}));

import { GET as candidatesRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route";
import { POST as selectRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route";
import {
  GET as openingRoute,
  POST as recoveryRoute,
} from "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route";
import { POST as startRoute } from "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route";
import { publishingKeyringFromEnvironment } from "./secrets";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_CONNECTION_TEST_DATABASE_URL_required");
const origin = "http://localhost:3107";
function request(path: string, method = "GET", body?: unknown) {
  return new Request(origin + path, {
    method,
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function data(response: Response) {
  const body = await response.json();
  if (!response.ok)
    throw new Error(`route_${response.status}:${JSON.stringify(body.error)}`);
  return body.data;
}
describe.skipIf(!url)(
  "genuine Instagram credential retention and closed generic boundaries",
  () => {
    let h: ResearchFixture;
    const key = randomBytes(32).toString("base64");
    beforeAll(async () => {
      if (!url) throw new Error("owned_native_database_required");
      h = await openResearchFixture(url);
      runtime.db = h.db;
    }, 120000);
    afterAll(async () => {
      runtime.db = null;
      runtime.transport = null;
      if (h) await h.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    beforeEach(() => {
      runtime.transport = null;
      runtime.clerkUserId = "";
      runtime.sessionId = "owned-instagram-session";
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "controlled-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v1": key }),
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run,performance.jobs.run",
      );
    });
    async function owner() {
      const f = await h.ownerFixture();
      runtime.clerkUserId = f.actor.clerkUserId;
      const actor = await requireActor();
      const opening = await data(
        await openingRoute(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/connection-capacity`,
          ),
        ),
      );
      expect(opening.state).toBe("unavailable");
      expect(
        await data(
          await recoveryRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connection-capacity`,
              "POST",
              {
                operationId: randomUUID(),
                expectedSnapshotSequence: opening.snapshotSequence,
                disclosureVersion: "current-publishing-connections-v1",
              },
            ),
          ),
        ),
      ).toMatchObject({ state: "verified", used: "0", held: "0" });
      return { ...f, actor };
    }
    async function usage(workspaceId: string) {
      const [u] =
        await h.client`SELECT used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.connections'`;
      return u;
    }
    it("PROPOSAL NATIVE genuine Facebook OAuth retains User privately and refreshes the same account/allocation while generic Metrics sees Page only", async () => {
      const f = await owner();
      vi.stubEnv("META_APP_ID", "123456");
      vi.stubEnv("META_APP_SECRET", "controlled-meta-secret");
      vi.stubEnv("META_GRAPH_VERSION", "v27.0");
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run,performance.jobs.run",
      );
      const { GET: igCallback } = await import(
        "@/app/api/publishing/connections/instagram/callback/route"
      );
      const { createCredentialVault: genericVault } = await import(
        "@/modules/publishing/infrastructure/credential-vault"
      );
      const { createDurableCredentialVault } = await import(
        "@/modules/publishing/infrastructure/secrets"
      );
      const { createInstagramPublicationCredential } = await import(
        "@/modules/publishing/infrastructure/instagram-publication-credential"
      );
      const { requireWorkspaceInTransaction } = await import(
        "@/lib/auth/workspace"
      );
      const allScopes = [
        "instagram_basic",
        "instagram_content_publish",
        "pages_show_list",
        "pages_read_engagement",
        "ads_read",
      ];
      let generation = 1;
      const redacted: Array<{ path: string; method: string }> = [];
      runtime.transport = async (input, init) => {
        const u = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        );
        if (u.origin !== "https://graph.facebook.com")
          throw new Error("external_http_denied");
        redacted.push({ path: u.pathname, method: init?.method ?? "GET" });
        if (u.pathname === "/v27.0/oauth/access_token") {
          expect(u.searchParams.get("client_id")).toBe("123456");
          return Response.json({
            access_token: `actual-user-${generation}`,
            expires_in: 3600,
          });
        }
        expect(new Headers(init?.headers).get("authorization")).toBe(
          `Bearer actual-user-${generation}`,
        );
        if (u.pathname === "/v27.0/me") {
          expect(u.searchParams.get("fields")).toBe("id");
          return Response.json({ id: "987654321" });
        }
        if (u.pathname === "/v27.0/me/permissions")
          return Response.json({
            data: allScopes.map((permission) => ({
              permission,
              status: "granted",
            })),
          });
        if (u.pathname === "/v27.0/me/accounts") {
          expect(u.searchParams.get("fields")).toContain("tasks");
          return Response.json({
            data: [
              {
                id: "123456789",
                name: "Actual Page",
                access_token: `actual-page-${generation}`,
                tasks: ["ANALYZE", "CREATE_CONTENT"],
                instagram_business_account: {
                  id: "17840000000000001",
                  username: "owned_instagram",
                },
              },
            ],
          });
        }
        throw new Error("undeclared_meta_http");
      };
      const connect = async (command: unknown) => {
        const begun = await data(
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/instagram`,
              "POST",
              command,
            ),
          ),
        );
        const auth = new URL(begun.authorizationUrl);
        expect(auth.searchParams.get("scope")?.split(" ")).toEqual(
          allScopes.slice(0, 4),
        );
        const response = await igCallback(
          request(
            `/api/publishing/connections/instagram/callback?state=${auth.searchParams.get("state")}&code=controlled-meta-code`,
          ),
        );
        expect(response.status).toBe(303);
        const choices = await data(
          await candidatesRoute(
            request(`/api/publishing/oauth/${f.workspaceId}/${begun.flowId}`),
          ),
        );
        expect(JSON.stringify(choices)).not.toMatch(
          /actual-user|actual-page|userAccessToken|pageTasks|facebookUserId|credentialRef/,
        );
        const selected = await data(
          await selectRoute(
            request(
              `/api/publishing/oauth/${f.workspaceId}/${begun.flowId}/select`,
              "POST",
              {
                providerSubject: "17840000000000001",
                expectedFlowRevision: choices.revision,
              },
            ),
          ),
        );
        return selected;
      };
      const attached = await connect({
          mode: "connect",
          requestKey: randomUUID(),
        }),
        accountId = attached.accountId;
      const allocationBefore =
        await h.client`SELECT id,current_generation::text AS generation FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
      expect(allocationBefore).toHaveLength(1);
      async function inspect() {
        return h.db.transaction(async (tx) => {
          await requireWorkspaceInTransaction(
            tx,
            f.actor,
            f.workspaceId,
            "owner",
          );
          const [account] =
            await h.client`SELECT credential_id,revision::text FROM publishing_accounts WHERE workspace_id=${f.workspaceId} AND id=${accountId}`;
          const keys = publishingKeyringFromEnvironment();
          if (!keys) throw new Error("actual_keys_missing");
          const privateStored = await createDurableCredentialVault(keys).load(
            tx,
            {
              workspaceId: f.workspaceId,
              provider: "instagram",
              purpose: "publishing",
              subjectRef: accountId,
            },
            account.credential_id,
            { actorUserId: f.actor.userId, actorKind: "user" },
          );
          expect(privateStored?.payload).toMatchObject({
            accessToken: `actual-page-${generation}`,
            scopes: allScopes,
            instagramFacebookLogin: {
              protocol: "instagram_facebook_login_v1",
              userAccessToken: `actual-user-${generation}`,
              facebookUserId: "987654321",
              pageId: "123456789",
              pageTasks: ["ANALYZE", "CREATE_CONTENT"],
              professionalAccountId: "17840000000000001",
              appId: "123456",
              graphVersion: "v27.0",
            },
          });
          const metricsCap = serviceCapabilityForCli("performance.jobs.run");
          const metricsContext = await requireServiceWorkspaceInTransaction(
            tx,
            metricsCap,
            { workspaceId: f.workspaceId, initiatorUserId: f.actor.userId },
            "owner",
          );
          const generic = await genericVault(
            keys,
          ).withReadOnlyServiceTransaction(tx, metricsContext, (scope) =>
            scope.vault.load(
              {
                provider: "instagram",
                purpose: "publishing",
                subjectRef: accountId,
              },
              account.credential_id,
            ),
          );
          expect(generic?.payload.accessToken).toBe(
            `actual-page-${generation}`,
          );
          expect(Object.keys(generic!.payload).sort()).toEqual([
            "accessToken",
            "expiresAt",
            "refreshToken",
            "scopes",
          ]);
          expect(JSON.stringify(generic)).not.toContain(
            `actual-user-${generation}`,
          );
          const reader = createInstagramPublicationCredential({
            keyring: keys,
          });
          const metadata = await reader.inspectRetainedForOwner({
            tx,
            actor: f.actor,
            workspaceId: f.workspaceId,
            selector: { accountId },
          });
          expect(metadata).toMatchObject({
            accountId,
            accountRevision: String(generation),
            pageId: "123456789",
            facebookUserId: "987654321",
          });
          expect(JSON.stringify(metadata)).not.toMatch(
            /actual-user|actual-page|userAccessToken/,
          );
          return { account, metadata };
        });
      }
      const first = await inspect();
      generation = 2;
      const refreshed = await connect({
        mode: "refresh",
        requestKey: randomUUID(),
        connectionId: accountId,
        expectedAccountRevision: "1",
      });
      expect(refreshed.accountId).toBe(accountId);
      const second = await inspect();
      expect(second.account.credential_id).not.toBe(
        first.account.credential_id,
      );
      expect(
        await h.client`SELECT revoked_at IS NOT NULL AS revoked FROM publishing_credential_vault WHERE id=${first.account.credential_id}`,
      ).toEqual([{ revoked: true }]);
      expect(
        await h.client`SELECT id,current_generation::text AS generation FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`,
      ).toEqual(allocationBefore);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const keys = publishingKeyringFromEnvironment();
      if (!keys || !second.metadata)
        throw new Error("actual_retained_binding_missing");
      const callback = vi.fn(async () => "forbidden User disclosure");
      await expect(
        h.db.transaction(async (tx) => {
          const capability = serviceCapabilityForCli("publishing.jobs.run"),
            workspace = await requireServiceWorkspaceInTransaction(
              tx,
              capability,
              { workspaceId: f.workspaceId, initiatorUserId: f.actor.userId },
              "owner",
            );
          return createInstagramPublicationCredential({
            keyring: keys,
          }).withOriginalJobCredential(
            {
              tx,
              context: {
                kind: "service",
                capability,
                workspace,
                persistedJob: { jobId: randomUUID(), fence: 1 },
              },
              selector: {
                accountId,
                expectedAccountRevision: second.metadata!.accountRevision,
                expectedCredentialRevision: second.metadata!.credentialRevision,
                expectedCredentialFingerprint:
                  second.metadata!.credentialFingerprint,
              },
            },
            callback,
          );
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(callback).not.toHaveBeenCalled();
      expect(
        await h.client`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(redacted).toHaveLength(8);
      expect(redacted.every((v) => v.method === "GET")).toBe(true);
    }, 30000);

    it("PROPOSAL NATIVE missing real Page tasks or User identity cannot create a connected account", async () => {
      const { GET: igCallback } = await import(
        "@/app/api/publishing/connections/instagram/callback/route"
      );
      vi.stubEnv("META_APP_ID", "123456");
      vi.stubEnv("META_APP_SECRET", "controlled-meta-secret");
      vi.stubEnv("META_GRAPH_VERSION", "v27.0");
      for (const broken of ["tasks", "identity"]) {
        const f = await owner();
        let contentCalls = 0;
        runtime.transport = async (input, init) => {
          const u = new URL(
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url,
          );
          if (u.origin !== "https://graph.facebook.com")
            throw new Error("external_http_denied");
          if (init?.method && init.method !== "GET") contentCalls++;
          if (u.pathname === "/v27.0/oauth/access_token")
            return Response.json({
              access_token: "actual-user",
              expires_in: 3600,
            });
          if (u.pathname === "/v27.0/me")
            return Response.json(
              broken === "identity" ? {} : { id: "987654321" },
            );
          if (u.pathname === "/v27.0/me/permissions")
            return Response.json({
              data: [
                "instagram_basic",
                "instagram_content_publish",
                "pages_show_list",
                "pages_read_engagement",
              ].map((permission) => ({ permission, status: "granted" })),
            });
          if (u.pathname === "/v27.0/me/accounts")
            return Response.json({
              data: [
                {
                  id: "123456789",
                  name: "Actual Page",
                  access_token: "actual-page",
                  instagram_business_account: { id: "17840000000000001" },
                },
              ],
            });
          throw new Error("undeclared_meta_http");
        };
        const start = await data(
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/instagram`,
              "POST",
              { mode: "connect", requestKey: randomUUID() },
            ),
          ),
        );
        await igCallback(
          request(
            `/api/publishing/connections/instagram/callback?state=${new URL(start.authorizationUrl).searchParams.get("state")}&code=controlled-meta-code`,
          ),
        );
        expect(
          await h.client`SELECT id FROM publishing_accounts WHERE workspace_id=${f.workspaceId}`,
        ).toHaveLength(0);
        expect(await usage(f.workspaceId)).toMatchObject({
          used: "0",
          held: "1",
        });
        expect(
          await h.client`SELECT status FROM publishing_connections_oauth WHERE workspace_id=${f.workspaceId}`,
        ).toEqual([{ status: "exchange_unknown" }]);
        expect(contentCalls).toBe(0);
      }
    }, 30000);
    for (const method of ["store", "replace"] as const)
      it(`INDEPENDENT generic ${method} rejects late injected User variant within genuine owner transaction`, async () => {
        const f = await owner();
        const { createCredentialVault } = await import(
          "@/modules/publishing/infrastructure/credential-vault"
        );
        const { createDurableCredentialVault } = await import(
          "@/modules/publishing/infrastructure/secrets"
        );
        const keys = publishingKeyringFromEnvironment();
        if (!keys) throw new Error("actual_keys_missing");
        const generic = createCredentialVault(keys),
          binding = {
            provider: "instagram",
            purpose: "publishing" as const,
            subjectRef: randomUUID(),
          };
        const expiry = new Date(Date.now() + 3600000).toISOString();
        const legacy = {
          accessToken: "controlled-page-only",
          refreshToken: null,
          scopes: ["instagram_basic"],
          expiresAt: expiry,
        };
        let original: { credentialRef: string; revision: number } | undefined;
        if (method === "replace")
          original = await h.db.transaction((tx) =>
            generic.withAuthorizedTransaction(
              tx,
              f.actor,
              f.workspaceId,
              "owner",
              (s) => s.vault.store(binding, legacy),
            ),
          );
        const before =
          await h.client`SELECT id,revision::text,sealed_payload FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} ORDER BY id`;
        const supplied = {
          accessToken: "controlled-page-only",
          refreshToken: null,
          expiresAt: expiry,
        } as typeof legacy & { instagramFacebookLogin?: unknown };
        Object.defineProperty(supplied, "scopes", {
          enumerable: true,
          get() {
            supplied.instagramFacebookLogin = {
              protocol: "instagram_facebook_login_v1",
              appId: "123456",
              graphVersion: "v27.0",
              userAccessToken: "controlled-untrusted-user",
              facebookUserId: "987654321",
              userExpiresAt: expiry,
              pageId: "123456789",
              pageTasks: ["CREATE_CONTENT"],
              professionalAccountId: "17840000000000001",
              observedAt: new Date().toISOString(),
            };
            return ["instagram_basic"];
          },
        });
        expect("instagramFacebookLogin" in supplied).toBe(false);
        let caught: unknown, produced: unknown;
        try {
          produced = await h.db.transaction((tx) =>
            generic.withAuthorizedTransaction(
              tx,
              f.actor,
              f.workspaceId,
              "owner",
              (s) =>
                method === "store"
                  ? s.vault.store(binding, supplied)
                  : s.vault.replace(
                      binding,
                      original!.credentialRef,
                      original!.revision,
                      supplied,
                    ),
            ),
          );
        } catch (error) {
          caught = error;
        }
        const after =
          await h.client`SELECT id,revision::text,sealed_payload FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} ORDER BY id`;
        let persistedVariant = false;
        if (produced) {
          const ref =
            original?.credentialRef ??
            String((produced as { credentialRef: string }).credentialRef);
          const saved = await h.db.transaction((tx) =>
            createDurableCredentialVault(keys).load(
              tx,
              { ...binding, workspaceId: f.workspaceId },
              ref,
              { actorUserId: f.actor.userId, actorKind: "user" },
            ),
          );
          persistedVariant = Boolean(saved?.payload.instagramFacebookLogin);
        }
        console.log(
          "INDEPENDENT_GENERIC_BOUNDARY",
          JSON.stringify({
            method,
            rejected: Boolean(caught),
            persistedVariant,
            beforeRows: before.length,
            afterRows: after.length,
          }),
        );
        expect(
          caught,
          "generic caller must never persist its own User variant",
        ).toBeDefined();
        expect(after).toEqual(before);
      });
    it("INDEPENDENT generic owned snapshot persists only original Page fields despite immediate caller mutation", async () => {
      const f = await owner();
      const { createCredentialVault } = await import(
        "@/modules/publishing/infrastructure/credential-vault"
      );
      const { createDurableCredentialVault } = await import(
        "@/modules/publishing/infrastructure/secrets"
      );
      const keys = publishingKeyringFromEnvironment();
      if (!keys) throw new Error("actual_keys_missing");
      const binding = {
          provider: "instagram",
          purpose: "publishing" as const,
          subjectRef: randomUUID(),
        },
        expiry = new Date(Date.now() + 3600000).toISOString();
      const supplied = {
        accessToken: "controlled-original-page",
        refreshToken: null,
        scopes: ["instagram_basic"],
        expiresAt: expiry,
      };
      const result = await h.db.transaction((tx) =>
        createCredentialVault(keys).withAuthorizedTransaction(
          tx,
          f.actor,
          f.workspaceId,
          "owner",
          async (s) => {
            const pending = s.vault.store(binding, supplied);
            supplied.accessToken = "controlled-replacement-page";
            supplied.scopes.push("ads_management");
            Object.assign(supplied, {
              instagramFacebookLogin: {
                userAccessToken: "controlled-injected-user",
              },
            });
            return pending;
          },
        ),
      );
      const loaded = await h.db.transaction((tx) =>
        createDurableCredentialVault(keys).load(
          tx,
          { ...binding, workspaceId: f.workspaceId },
          result.credentialRef,
          { actorUserId: f.actor.userId, actorKind: "user" },
        ),
      );
      expect(loaded?.payload).toEqual({
        accessToken: "controlled-original-page",
        refreshToken: null,
        scopes: ["instagram_basic"],
        expiresAt: expiry,
      });
      expect(Object.isFrozen(supplied)).toBe(false);
      expect(Object.isFrozen(supplied.scopes)).toBe(false);
    });
  },
);
