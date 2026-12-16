import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as metadataRoute } from "@/app/api/advertising/[workspaceId]/accounts/[accountId]/metrics-metadata/route";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createMetaOAuthCredentialTransactionPort } from "@/modules/advertising/infrastructure/meta-credentials";
import { createMetaOAuthService } from "@/modules/advertising/infrastructure/meta-oauth";
import { createMetaOAuthStore } from "@/modules/advertising/infrastructure/meta-oauth-store";
import { createAdvertisingMetricsOwner } from "@/modules/advertising/infrastructure/metrics-owner";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { applyAdvertisingMetricsNativeCandidate } from "@/test/advertising-metrics-native-candidate";
import { runOAuthMetricsNativeFlow } from "@/test/metrics-oauth-native-flow";

const locator = vi.hoisted(() => {
  const state = {
    db: null as AppDb | null,
    clerkUserId: "",
    sessionId: "",
    transport: null as typeof fetch | null,
  };
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!state.transport) throw new Error("external_http_denied");
      return state.transport(input, init);
    },
  );
  return state;
});
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: locator.clerkUserId,
    sessionId: locator.sessionId,
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!locator.db) throw new Error("owned_database_required");
    return locator.db;
  },
}));
const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");

describe.skipIf(!url)(
  "real Meta OAuth owner facts to Metrics credential composition",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url) throw new Error("owned credential database required");
      h = await openResearchFixture(url);
      await applyAdvertisingMetricsNativeCandidate(h);
      locator.db = h.db;
    }, 120_000);
    afterAll(async () => {
      locator.db = null;
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      if (h) await h.close();
    });

    it("verifies real permission/discovery/selection producer rows and resolves their exact private credential reference", async () => {
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "meta-metrics-native-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "meta-metrics-native-v1": Buffer.alloc(32, 67).toString("base64"),
        }),
      );
      vi.stubEnv("APP_ORIGIN", "https://owned.example.test");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-meta-metrics-service-token-0000000000000",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "performance.jobs.run");
      vi.stubEnv("META_ADS_API_VERSION", "v26.0");
      vi.stubEnv(
        "PERFORMANCE_META_METRICS_POLICY",
        "meta-insights-v26-20261115",
      );
      const f = await h.ownerFixture();
      locator.clerkUserId = f.actor.clerkUserId;
      locator.sessionId = f.actor.sessionId;
      const keyring = { getKey: async () => new Uint8Array(32).fill(67) };
      const cursorSecret = "owned-meta-metrics-cursor-000000000000000000000";
      const store = createMetaOAuthStore({
        actor: f.owner.actor,
        workspaceId: f.workspaceId,
        credentials: createMetaOAuthCredentialTransactionPort({ keyring }),
        cursorSecret,
      });
      const subject = BigInt(`0x${randomUUID().slice(0, 8)}`).toString(),
        externalAccountId = `act_${BigInt(`0x${randomUUID().slice(0, 8)}`).toString()}`;
      const calls: string[] = [];
      let permissionsGranted = false;
      const redirectUri =
        "https://owned.example.test/api/advertising/oauth/meta/callback";
      const service = createMetaOAuthService({
        config: {
          appId: "owned-meta-client",
          appSecret: "owned-meta-secret",
          redirectUri,
          redirectKey: "owned-meta-metrics",
          apiVersion: "v26.0",
          confidentialFlowApproved: true,
          sessionBindingSecret: cursorSecret,
        },
        store,
        transport: async (url, init) => {
          expect(url.origin).toBe("https://graph.facebook.com");
          expect(init.method).toBe("GET");
          expect(init.signal?.aborted).toBe(false);
          calls.push(url.pathname);
          if (url.pathname === "/v26.0/oauth/access_token")
            return Response.json({
              access_token: "owned-meta-metrics-access",
              expires_in: 3600,
            });
          if (url.pathname === "/v26.0/me")
            return Response.json({ id: subject });
          if (url.pathname === "/v26.0/me/permissions")
            return Response.json({
              data: [
                {
                  permission: "ads_read",
                  status: permissionsGranted ? "granted" : "declined",
                },
                { permission: "ads_management", status: "granted" },
              ],
            });
          if (url.pathname === "/v26.0/me/adaccounts")
            return Response.json({
              data: [
                {
                  id: externalAccountId,
                  name: "Verified controlled Meta account",
                  currency: "AUD",
                  timezone_name: "Australia/Sydney",
                  account_status: 1,
                },
              ],
            });
          throw new Error("unexpected_provider_transport");
        },
      });
      const context = {
        workspaceId: f.workspaceId,
        userId: f.actor.userId,
        clerkUserId: f.actor.clerkUserId,
        sessionId: f.actor.sessionId,
      };
      const rejectedStart = await service.start(context);
      const rejectedState = new URL(rejectedStart.redirectUrl).searchParams.get(
        "state",
      );
      if (!rejectedState) throw new Error("actual_oauth_state_required");
      await expect(
        service.callback({
          context,
          requestUrl: redirectUri,
          state: rejectedState,
          code: "owned-denied-scope-code",
        }),
      ).rejects.toThrow("Meta connection verification failed");
      expect(
        await h.client`SELECT id FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(
        await h.client`SELECT id FROM advertising_connections WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(calls).toEqual([
        "/v26.0/oauth/access_token",
        "/v26.0/me",
        "/v26.0/me/permissions",
      ]);
      calls.length = 0;
      permissionsGranted = true;
      const started = await service.start(context);
      const state = new URL(started.redirectUrl).searchParams.get("state");
      if (!state) throw new Error("actual_oauth_state_required");
      expect(
        await service.callback({
          context,
          requestUrl: redirectUri,
          state,
          code: "owned-provider-code",
        }),
      ).toMatchObject({ status: "connected" });
      const pending = await store.pending({
        actor: f.owner.actor,
        workspaceId: f.workspaceId,
        limit: 10,
        cursor: null,
      });
      expect(pending.items).toHaveLength(1);
      const selected = await service.selectAccount(
        context,
        pending.items[0].selectionId,
      );
      const metrics = createAdvertisingMetricsOwner({ keyring });
      expect(
        await h.db.transaction((tx) =>
          metrics.inspectSetupForOwner({
            tx,
            actor: f.owner.actor,
            workspaceId: f.workspaceId,
            accountId: selected.id,
          }),
        ),
      ).toBeNull();
      const [before] =
        await h.client`SELECT state,account_revision::text AS revision FROM advertising_accounts WHERE id=${selected.id}`;
      expect(before).toMatchObject({ state: "error", revision: "1" });
      let metadataCalls = 0;
      let insightsCalls = 0;
      locator.transport = async (input, init) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        expect(url.origin).toBe("https://graph.facebook.com");
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("error");
        if (url.pathname === `/v26.0/${externalAccountId}/insights`) {
          insightsCalls++;
          expect(url.searchParams.get("level")).toBe("account");
          expect(url.searchParams.get("time_range")).toBe(
            JSON.stringify({ since: "2026-03-07", until: "2026-03-07" }),
          );
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer owned-meta-metrics-access",
          );
          return Response.json({
            data: [
              {
                date_start: "2026-03-07",
                date_stop: "2026-03-07",
                impressions: "42",
                spend: "1.23",
                account_currency: "AUD",
              },
            ],
          });
        }
        if (url.pathname !== `/v26.0/${externalAccountId}`)
          throw new Error("unexpected_metrics_HTTP");
        metadataCalls++;
        return Response.json({
          id: externalAccountId,
          account_status: 1,
          currency: "AUD",
          timezone_name: "Australia/Sydney",
        });
      };
      const path = `https://owned.example.test/api/advertising/${f.workspaceId}/accounts/${selected.id}/metrics-metadata`;
      const post = (
        body: unknown = {},
        origin = "https://owned.example.test",
      ) =>
        metadataRoute(
          new Request(path, {
            method: "POST",
            headers: {
              origin,
              "content-type": "application/json",
              "sec-fetch-site":
                origin === "https://owned.example.test"
                  ? "same-origin"
                  : "cross-site",
            },
            body: JSON.stringify(body),
          }),
        );
      expect((await post({ verified: true })).status).toBe(400);
      expect((await post({}, "https://foreign.example.test")).status).toBe(403);
      expect(metadataCalls).toBe(0);
      const httpResult = await post();
      expect(httpResult.status).toBe(200);
      const refreshed = (await httpResult.json()).data;
      expect(metadataCalls).toBe(1);
      expect(refreshed).toMatchObject({
        accountId: selected.id,
        accountRevision: 2,
        availability: "available",
      });
      const [after] =
        await h.client`SELECT state,account_revision::text AS revision FROM advertising_accounts WHERE id=${selected.id}`;
      expect(after).toMatchObject({ state: "error", revision: "2" });
      const setup = await h.db.transaction((tx) =>
        metrics.inspectSetupForOwner({
          tx,
          actor: f.owner.actor,
          workspaceId: f.workspaceId,
          accountId: selected.id,
        }),
      );
      expect(setup).toMatchObject({
        provider: "meta",
        externalAccountId,
        reportingTimeZone: "Australia/Sydney",
        apiVersion: "v26.0",
        metadata: { authority: "meta_ad_account" },
      });
      if (!setup) throw new Error("actual_metrics_owner_setup_required");
      const pin = {
        ...setup,
        workspaceId: f.workspaceId,
        sourceId: randomUUID(),
        configurationRevision: 1,
      };
      const result = await h.db.transaction(async (tx) =>
        metrics.resolve(
          tx,
          await requireServiceWorkspaceInTransaction(
            tx,
            serviceCapabilityForCli("performance.jobs.run"),
            { workspaceId: f.workspaceId, initiatorUserId: f.actor.userId },
            "owner",
          ),
          pin,
        ),
      );
      expect(result).toMatchObject({
        ...pin,
        accessToken: "owned-meta-metrics-access",
      });
      expect(result).not.toHaveProperty("refreshToken");
      expect(JSON.stringify(setup)).not.toContain("owned-meta-metrics-access");
      expect(calls).toEqual([
        "/v26.0/oauth/access_token",
        "/v26.0/me",
        "/v26.0/me/permissions",
        "/v26.0/me/adaccounts",
      ]);
      const flow = await runOAuthMetricsNativeFlow({
        fixture: h,
        workspaceId: f.workspaceId,
        actorId: f.actor.userId,
        origin: "https://owned.example.test",
        provider: "meta",
        accountId: selected.id,
        externalAccountId,
        upstreamBindingRevision: setup.upstreamBindingRevision,
        from: "2026-03-06T13:00:00.000Z",
        to: "2026-03-07T13:00:00.000Z",
        expectedMetrics: ["impressions", "spend"],
      });
      expect(flow.summary.currencyTotals).toContainEqual(
        expect.objectContaining({
          currency: "AUD",
          amountMinor: "123",
          coverage: "complete",
        }),
      );
      expect(insightsCalls).toBe(1);
      expect(metadataCalls).toBe(1);
      expect(flow.revisions).toContainEqual(
        expect.objectContaining({
          metric: "spend",
          amount_minor: "123",
          currency: "AUD",
          value: null,
        }),
      );
      const [finalAccount] =
        await h.client`SELECT state,account_revision::text AS revision FROM advertising_accounts WHERE id=${selected.id}`;
      expect(finalAccount).toEqual({ state: "error", revision: "2" });
      const [usage] =
        await h.client`SELECT count(*)::int AS count FROM billing_pilot_reservations WHERE workspace_id=${f.workspaceId}`;
      expect(usage.count).toBe(0);
    });
  },
);
