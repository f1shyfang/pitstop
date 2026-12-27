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
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { runOAuthMetricsNativeFlow } from "@/test/metrics-oauth-native-flow";

// Only the local DB locator, Clerk transport and provider HTTP are controlled.
// Identity membership/owner checks, AppTx, vault and the Billing factory are real.
const runtime = vi.hoisted(() => {
  const state = {
    db: null as AppDb | null,
    clerkUserId: "",
    sessionId: "owned-oauth-session",
    transport: null as typeof fetch | null,
  };
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!state.transport)
        throw new Error("external_http_denied_before_fixture");
      return state.transport(input, init);
    },
  );
  return state;
});
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!runtime.db) throw new Error("owned_db_not_bound");
    return runtime.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: runtime.clerkUserId,
    sessionId: runtime.sessionId,
  }),
}));

import { GET as callbackRoute } from "@/app/api/publishing/connections/youtube/callback/route";
import { POST as cancelRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/cancel/route";
import { GET as candidatesRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route";
import { POST as selectRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route";
import { DELETE as disconnectRoute } from "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/connection/route";
import {
  GET as openingRoute,
  POST as recoveryRoute,
} from "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route";
import { POST as startRoute } from "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route";
import { createPublishingMetricsOwner } from "./metrics-owner";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";
import { publishingKeyringFromEnvironment } from "./secrets";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_CONNECTION_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const origin = "http://localhost:3107";
function request(path: string, method = "GET", body?: unknown) {
  return new Request(`${origin}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
  });
}
async function data(response: Response) {
  const envelope = await response.json();
  if (!response.ok)
    throw new Error(
      `route_${response.status}:${JSON.stringify(envelope.error)}`,
    );
  return envelope.data;
}
native(
  "actual pilot OAuth routes with genuine finite Billing factory (controlled prerequisites)",
  () => {
    let h: ResearchFixture;
    let providerMode: "success" | "unknown" | "reject" | "empty" | "stall" =
      "success";
    let tokenSignal: AbortSignal | null = null;
    let abortedAtDispatch: boolean | undefined;
    let subject = "controlled-channel";
    let onToken: (() => Promise<void>) | null = null;
    let calls: string[] = [];
    let youtubeGrantedScopes: string[] = [];
    let analyticsCalls = 0;
    const key1 = randomBytes(32).toString("base64"),
      key2 = randomBytes(32).toString("base64");
    beforeAll(async () => {
      if (!url) throw new Error("explicit owned native database required");
      h = await openResearchFixture(url);
      runtime.db = h.db;
    }, 120_000);
    afterAll(async () => {
      runtime.db = null;
      if (h) await h.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    beforeEach(() => {
      providerMode = "success";
      subject = `controlled-${randomUUID()}`;
      onToken = null;
      calls = [];
      youtubeGrantedScopes = [
        "https://www.googleapis.com/auth/youtube.upload",
        "https://www.googleapis.com/auth/youtube.readonly",
      ];
      tokenSignal = null;
      abortedAtDispatch = undefined;
      analyticsCalls = 0;
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "controlled-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v1": key1 }),
      );
      vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-client");
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-secret");
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run",
      );
      runtime.sessionId = "owned-oauth-session";
      runtime.transport = async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        const endpoint = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        );
        calls.push(endpoint.origin + endpoint.pathname);
        if (
          endpoint.origin === "https://oauth2.googleapis.com" &&
          endpoint.pathname === "/token"
        ) {
          if (onToken) await onToken();
          if (providerMode === "stall") {
            tokenSignal = init?.signal ?? null;
            abortedAtDispatch = tokenSignal?.aborted;
            return new Promise<Response>((_resolve, reject) =>
              tokenSignal?.addEventListener(
                "abort",
                () => reject(new Error("controlled_http_abort")),
                { once: true },
              ),
            );
          }
          if (providerMode === "unknown")
            throw new Error("controlled network outcome unknown");
          if (providerMode === "reject")
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          expect(init?.signal?.aborted).toBe(false);
          return Response.json({
            access_token: "controlled-private-access-token",
            refresh_token: "controlled-private-refresh-token",
            expires_in: 3600,
            scope: youtubeGrantedScopes.join(" "),
          });
        }
        if (
          endpoint.origin === "https://www.googleapis.com" &&
          endpoint.pathname === "/youtube/v3/channels"
        )
          return Response.json({
            items:
              providerMode === "empty"
                ? []
                : [{ id: subject, snippet: { title: "Controlled channel" } }],
          });
        if (
          endpoint.origin === "https://youtubeanalytics.googleapis.com" &&
          endpoint.pathname === "/v2/reports"
        ) {
          analyticsCalls++;
          expect(init?.method).toBe("GET");
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer controlled-private-access-token",
          );
          expect(endpoint.searchParams.get("startDate")).toBe("2026-03-07");
          expect(endpoint.searchParams.get("endDate")).toBe("2026-03-07");
          return Response.json({
            kind: "youtubeAnalytics#resultTable",
            columnHeaders: ["day", "views", "likes", "comments"].map(
              (name) => ({
                name,
                dataType: name === "day" ? "STRING" : "INTEGER",
                columnType: name === "day" ? "DIMENSION" : "METRIC",
              }),
            ),
            rows: [["2026-03-07", 5, 1, 0]],
          });
        }
        if (
          endpoint.origin === "https://oauth2.googleapis.com" &&
          endpoint.pathname === "/revoke"
        )
          return new Response(null, { status: 200 });
        throw new Error(
          `external_http_forbidden:${endpoint.origin}${endpoint.pathname}`,
        );
      };
    });
    async function owner(verify = true) {
      const f = await h.ownerFixture();
      runtime.clerkUserId = f.actor.clerkUserId;
      if (verify) {
        const opening = await data(
          await openingRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connection-capacity`,
            ),
          ),
        );
        expect(opening.state).toBe("unavailable");
        const recovered = await data(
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
        );
        expect(recovered).toMatchObject({
          state: "verified",
          used: "0",
          held: "0",
        });
      }
      return f;
    }
    async function start(
      workspaceId: string,
      command: unknown = { mode: "connect", requestKey: randomUUID() },
    ) {
      return data(
        await startRoute(
          request(
            `/api/publishing/workspaces/${workspaceId}/connections/youtube`,
            "POST",
            command,
          ),
        ),
      );
    }
    async function discover(
      workspaceId: string,
      started: Awaited<ReturnType<typeof start>>,
    ) {
      const state = new URL(started.authorizationUrl).searchParams.get("state");
      const callback = await callbackRoute(
        request(
          `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`,
        ),
      );
      expect(callback.status).toBe(303);
      return data(
        await candidatesRoute(
          request(`/api/publishing/oauth/${workspaceId}/${started.flowId}`),
        ),
      );
    }
    async function attach(workspaceId: string, command?: unknown) {
      const started = await start(workspaceId, command),
        choices = await discover(workspaceId, started);
      const result = await data(
        await selectRoute(
          request(
            `/api/publishing/oauth/${workspaceId}/${started.flowId}/select`,
            "POST",
            {
              providerSubject: subject,
              expectedFlowRevision: choices.revision,
            },
          ),
        ),
      );
      return { started, choices, result };
    }
    async function usage(workspaceId: string) {
      const [u] =
        await h.client`SELECT used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.connections'`;
      return u;
    }
    it("keeps an unavailable opening unavailable until explicit real inventory recovery", async () => {
      const f = await owner(false);
      const response = await startRoute(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
          "POST",
          { mode: "connect", requestKey: randomUUID() },
        ),
      );
      expect(response.status).toBe(503);
      expect(calls).toHaveLength(0);
      expect(
        await h.client`SELECT id FROM publishing_connections_oauth WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: null,
        held: null,
      });
    });
    it("replays the encrypted original start before optional provider config and rejects another session or changed command", async () => {
      const f = await owner(),
        command = { mode: "connect", requestKey: randomUUID() },
        first = await start(f.workspaceId, command);
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "controlled-v2");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v1": key1, "controlled-v2": key2 }),
      );
      expect(await start(f.workspaceId, command)).toEqual(first);
      runtime.sessionId = "another-session";
      expect(
        (
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
              "POST",
              command,
            ),
          )
        ).status,
      ).toBe(409);
      runtime.sessionId = "owned-oauth-session";
      expect(
        (
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/tiktok`,
              "POST",
              command,
            ),
          )
        ).status,
      ).toBe(409);
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v2": key2 }),
      );
      expect(
        (
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
              "POST",
              command,
            ),
          )
        ).status,
      ).toBe(503);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "1",
      });
      expect(calls).toHaveLength(0);
    });
    it("uses actual Google grants for Metrics and explicitly refreshes the same connection to obtain Analytics access", async () => {
      const f = await owner();
      const attached = await attach(f.workspaceId);
      expect(
        new URL(attached.started.authorizationUrl).searchParams
          .get("scope")
          ?.split(" "),
      ).toEqual([
        "https://www.googleapis.com/auth/youtube.upload",
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/yt-analytics.readonly",
      ]);
      const keyring = publishingKeyringFromEnvironment();
      if (!keyring) throw new Error("owned_native_keyring_required");
      const metrics = createPublishingMetricsOwner({ keyring });
      const setup = () =>
        h.db.transaction((tx) =>
          metrics.inspectSetupForOwner({
            tx,
            actor: f.owner.actor,
            workspaceId: f.workspaceId,
            accountId: attached.result.accountId,
          }),
        );
      expect(await setup()).toBeNull();
      youtubeGrantedScopes.push(
        "https://www.googleapis.com/auth/yt-analytics.readonly",
      );
      const refreshed = await attach(f.workspaceId, {
        mode: "refresh",
        connectionId: attached.result.accountId,
        expectedAccountRevision: "1",
        requestKey: randomUUID(),
      });
      expect(refreshed.result.accountId).toBe(attached.result.accountId);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const actual = await setup();
      expect(actual).toMatchObject({
        provider: "youtube",
        externalAccountId: subject,
      });
      if (!actual) throw new Error("genuine_metrics_setup_required");
      const pin = {
        ...actual,
        workspaceId: f.workspaceId,
        sourceId: randomUUID(),
        configurationRevision: 1,
      };
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-native-metrics-service-token-000000000000000",
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "publishing.jobs.run,performance.jobs.run",
      );
      const resolved = await h.db.transaction(async (tx) =>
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
      expect(resolved).toMatchObject({
        ...pin,
        accessToken: "controlled-private-access-token",
      });
      expect(resolved).not.toHaveProperty("refreshToken");
      expect(JSON.stringify(actual)).not.toContain("controlled-private");
      const flow = await runOAuthMetricsNativeFlow({
        fixture: h,
        workspaceId: f.workspaceId,
        actorId: f.actor.userId,
        origin,
        provider: "youtube",
        accountId: attached.result.accountId,
        externalAccountId: subject,
        upstreamBindingRevision: actual.upstreamBindingRevision,
        from: "2026-03-07T08:00:00.000Z",
        to: "2026-03-08T08:00:00.000Z",
        expectedMetrics: ["views", "likes", "comments"],
      });
      expect(flow.summary.totals).toContainEqual(
        expect.objectContaining({ metric: "views", value: "5" }),
      );
      expect(analyticsCalls).toBe(1);
      expect(flow.revisions).toContainEqual(
        expect.objectContaining({
          metric: "views",
          value: "5",
          amount_minor: null,
          currency: null,
        }),
      );
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const [sameAccount] =
        await h.client`SELECT count(*)::int AS count FROM publishing_accounts WHERE workspace_id=${f.workspaceId}`;
      expect(sameAccount.count).toBe(1);
    });
    it("connects once with offered subject, exact revisions, real vault/audit/result/effect and immutable selection replay", async () => {
      const f = await owner(),
        a = await attach(f.workspaceId);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const [account] =
        await h.client`SELECT id,revision::text,provider_subject,credential_id FROM publishing_accounts WHERE workspace_id=${f.workspaceId}`;
      expect(account).toMatchObject({
        id: a.result.accountId,
        revision: "1",
        provider_subject: subject,
      });
      const [v] =
        await h.client`SELECT sealed_payload,subject_ref,revoked_at FROM publishing_credential_vault WHERE id=${account.credential_id}`;
      expect(v.subject_ref).toBe(account.id);
      expect(v.revoked_at).toBeNull();
      expect(
        Buffer.from(v.sealed_payload).includes(
          Buffer.from("controlled-private"),
        ),
      ).toBe(false);
      const path = `/api/publishing/oauth/${f.workspaceId}/${a.started.flowId}/select`;
      expect(
        await data(
          await selectRoute(
            request(path, "POST", {
              providerSubject: subject,
              expectedFlowRevision: a.choices.revision,
            }),
          ),
        ),
      ).toEqual(a.result);
      expect(
        (
          await selectRoute(
            request(path, "POST", {
              providerSubject: "unoffered-subject",
              expectedFlowRevision: a.choices.revision,
            }),
          )
        ).status,
      ).toBe(409);
      expect(
        await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`,
      ).toHaveLength(1);
      expect(calls).toHaveLength(2);
    });
    it("refreshes the same UUID and slot repeatedly, revokes before disconnect release, and restores a new generation", async () => {
      const f = await owner(),
        a = await attach(f.workspaceId),
        id = a.result.accountId;
      for (const revision of ["1", "2"]) {
        const refreshed = await attach(f.workspaceId, {
          mode: "refresh",
          connectionId: id,
          expectedAccountRevision: revision,
          requestKey: randomUUID(),
        });
        expect(refreshed.result.accountId).toBe(id);
        expect(await usage(f.workspaceId)).toMatchObject({
          used: "1",
          held: "0",
        });
      }
      const command = {
        requestKey: randomUUID(),
        expectedAccountRevision: "3",
      };
      const result = await data(
        await disconnectRoute(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
            "DELETE",
            command,
          ),
        ),
      );
      expect(result.localAccessRevoked).toBe(true);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
      const [old] =
        await h.client`SELECT v.revoked_at FROM publishing_accounts a JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${id}`;
      expect(old.revoked_at).not.toBeNull();
      const [originalLine] =
        await h.client`SELECT l.held::text,l.committed::text,l.released::text,r.state FROM billing_pilot_reservation_lines l JOIN billing_pilot_reservations r ON r.id=l.reservation_id JOIN publishing_connections_oauth f ON f.pilot_reservation_id=r.id WHERE f.id=${a.started.flowId}`;
      expect(originalLine).toEqual({
        held: "0",
        committed: "0",
        released: "1",
        state: "released",
      });
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "controlled-v2");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v1": key1, "controlled-v2": key2 }),
      );
      expect(
        (
          await data(
            await disconnectRoute(
              request(
                `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
                "DELETE",
                command,
              ),
            ),
          )
        ).replayed,
      ).toBe(true);
      runtime.sessionId = "wrong-session";
      expect(
        (
          await disconnectRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
              "DELETE",
              command,
            ),
          )
        ).status,
      ).toBe(409);
      runtime.sessionId = "owned-oauth-session";
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v2": key2 }),
      );
      expect(
        (
          await disconnectRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
              "DELETE",
              command,
            ),
          )
        ).status,
      ).toBe(503);
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({ "controlled-v1": key1, "controlled-v2": key2 }),
      );
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-secret");
      expect(
        (
          await attach(f.workspaceId, {
            mode: "restore",
            connectionId: id,
            expectedAccountRevision: "4",
            requestKey: randomUUID(),
          })
        ).result.accountId,
      ).toBe(id);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const [generation] =
        await h.client`SELECT current_generation::text FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND resource_id=${id}`;
      expect(generation.current_generation).toBe("2");
    });
    it("holds an ambiguous exchange and never dispatches its authorization code twice", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        state = new URL(started.authorizationUrl).searchParams.get("state");
      providerMode = "unknown";
      const path = `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`;
      expect((await callbackRoute(request(path))).ok).toBe(false);
      expect(calls).toHaveLength(1);
      expect((await callbackRoute(request(path))).status).toBe(409);
      expect(calls).toHaveLength(1);
      expect(
        (
          await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${state}&error=access_denied`,
            ),
          )
        ).status,
      ).toBe(409);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "1",
      });
    });
    it("settles actual definite rejection, no accounts and original denial without spending a slot", async () => {
      for (const mode of ["reject", "empty", "deny"] as const) {
        const f = await owner(),
          started = await start(f.workspaceId),
          state = new URL(started.authorizationUrl).searchParams.get("state");
        providerMode = mode === "deny" ? "success" : mode;
        await callbackRoute(
          request(
            `/api/publishing/connections/youtube/callback?state=${state}&${mode === "deny" ? "error=access_denied" : "code=controlled-code"}`,
          ),
        );
        expect(await usage(f.workspaceId)).toMatchObject({
          used: "0",
          held: "0",
        });
        const [flow] =
          await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${started.flowId}`;
        expect(flow.status).toBe("abandoned");
      }
    });
    it("cancels an offered selection during provider configuration outage and revokes every candidate before release", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        choices = await discover(f.workspaceId, started);
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
      const path = `/api/publishing/oauth/${f.workspaceId}/${started.flowId}/cancel`;
      expect(
        await data(
          await cancelRoute(
            request(path, "POST", { expectedFlowRevision: choices.revision }),
          ),
        ),
      ).toEqual({ status: "denied" });
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
      expect(
        await h.client`SELECT id FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} AND revoked_at IS NULL`,
      ).toHaveLength(0);
      expect(
        (
          await cancelRoute(
            request(path, "POST", { expectedFlowRevision: choices.revision }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await selectRoute(
            request(
              `/api/publishing/oauth/${f.workspaceId}/${started.flowId}/select`,
              "POST",
              {
                providerSubject: subject,
                expectedFlowRevision: choices.revision,
              },
            ),
          )
        ).status,
      ).toBe(409);
    });
    it("preserves the original used connection after a rejected refresh and releases a failed restore hold", async () => {
      const f = await owner(),
        a = await attach(f.workspaceId),
        id = a.result.accountId;
      const [before] =
        await h.client`SELECT credential_id FROM publishing_accounts WHERE id=${id}`;
      const refresh = await start(f.workspaceId, {
        mode: "refresh",
        connectionId: id,
        expectedAccountRevision: "1",
        requestKey: randomUUID(),
      });
      providerMode = "reject";
      await callbackRoute(
        request(
          `/api/publishing/connections/youtube/callback?state=${new URL(refresh.authorizationUrl).searchParams.get("state")}&code=controlled-code`,
        ),
      );
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      const [preserved] =
        await h.client`SELECT revision::text,credential_id FROM publishing_accounts WHERE id=${id}`;
      expect(preserved).toEqual({
        revision: "1",
        credential_id: before.credential_id,
      });
      await data(
        await disconnectRoute(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
            "DELETE",
            { requestKey: randomUUID(), expectedAccountRevision: "1" },
          ),
        ),
      );
      providerMode = "success";
      const restore = await start(f.workspaceId, {
        mode: "restore",
        connectionId: id,
        expectedAccountRevision: "2",
        requestKey: randomUUID(),
      });
      providerMode = "empty";
      await callbackRoute(
        request(
          `/api/publishing/connections/youtube/callback?state=${new URL(restore.authorizationUrl).searchParams.get("state")}&code=controlled-code`,
        ),
      );
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
      const [failed] =
        await h.client`SELECT status,revision::text FROM publishing_accounts WHERE id=${id}`;
      expect(failed).toEqual({ status: "disabled", revision: "2" });
    });
    for (const phase of ["pending", "selecting", "inflight"] as const) {
      it(`closes disabled-account refresh ${phase} only through exact terminal proof`, async () => {
        const f = await owner(),
          attached = await attach(f.workspaceId),
          accountId = attached.result.accountId;
        const refresh = await start(f.workspaceId, {
          mode: "refresh",
          connectionId: accountId,
          expectedAccountRevision: "1",
          requestKey: randomUUID(),
        });
        let choices: { revision: string } | null = null;
        if (phase === "selecting")
          choices = await discover(f.workspaceId, refresh);
        async function actualDisconnect() {
          return data(
            await disconnectRoute(
              request(
                `/api/publishing/workspaces/${f.workspaceId}/accounts/${accountId}/connection`,
                "DELETE",
                { requestKey: randomUUID(), expectedAccountRevision: "1" },
              ),
            ),
          );
        }
        async function snapshot() {
          const [account] =
            await h.client`SELECT a.id,a.status,a.revision::text,a.credential_id,v.revoked_at FROM publishing_accounts a LEFT JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${accountId}`;
          const generations =
            await h.client`SELECT a.current_generation::text,g.generation::text,g.state,g.quantity::text,g.reservation_id,g.current_effect_id,g.row_version::text FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id WHERE a.workspace_id=${f.workspaceId} AND a.resource_id=${accountId} ORDER BY g.generation`;
          const effects =
            await h.client`SELECT id,effect,domain_operation,generation::text,before_state,after_state FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId} ORDER BY id`;
          const [flow] =
            await h.client`SELECT status,revision::text,pilot_terminal_result_id,pilot_exchange_fence,pilot_discovery_hash FROM publishing_connections_oauth WHERE id=${refresh.flowId}`;
          const candidates =
            await h.client`SELECT v.id,v.revoked_at,v.subject_ref FROM publishing_connections_oauth f CROSS JOIN LATERAL jsonb_array_elements(f.candidate_metadata) c JOIN publishing_credential_vault v ON v.id=(c->>'credentialRef')::uuid WHERE f.id=${refresh.flowId} ORDER BY v.id`;
          const lines =
            await h.client`SELECT l.held::text,l.committed::text,l.released::text,r.state FROM billing_pilot_reservation_lines l JOIN billing_pilot_reservations r ON r.id=l.reservation_id WHERE r.workspace_id=${f.workspaceId} ORDER BY l.reservation_id,l.meter`;
          return {
            account,
            generations,
            effects,
            flow,
            candidates,
            lines,
            usage: await usage(f.workspaceId),
          };
        }
        let before: Awaited<ReturnType<typeof snapshot>> | null = null;
        let response: Response;
        if (phase === "inflight") {
          onToken = async () => {
            await actualDisconnect();
            before = await snapshot();
          };
          response = await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${new URL(refresh.authorizationUrl).searchParams.get("state")}&code=controlled-code`,
            ),
          );
          onToken = null;
        } else {
          await actualDisconnect();
          before = await snapshot();
          response = await cancelRoute(
            request(
              `/api/publishing/oauth/${f.workspaceId}/${refresh.flowId}/cancel`,
              "POST",
              { expectedFlowRevision: choices?.revision ?? "1" },
            ),
          );
        }
        const after = await snapshot();
        if (!before)
          throw new Error("probe did not capture actual disconnected state");
        expect(after.account).toEqual(before.account);
        expect(after.account.status).toBe("disabled");
        expect(after.generations).toEqual(before.generations);
        expect(after.effects).toEqual(before.effects);
        expect(after.lines).toEqual(before.lines);
        expect(after.usage).toMatchObject({ used: "0", held: "0" });
        expect(response.status).toBe(phase === "inflight" ? 409 : 200);
        expect(after.flow.status).toBe("abandoned");
        expect(after.flow.pilot_terminal_result_id).not.toBeNull();
        const [terminal] =
          await h.client`SELECT r.kind,r.authority,a.metadata FROM publishing_pilot_connection_results r JOIN identity_audit_events a ON a.id=r.audit_id WHERE r.id=${after.flow.pilot_terminal_result_id}`;
        expect(terminal).toEqual({
          kind: "refresh_failed",
          authority: "terminal",
          metadata: { state: "disabled" },
        });
        expect(after.candidates.every((c) => c.revoked_at !== null)).toBe(true);
      });
    }

    it("closes an original known refresh after disconnect and restore without changing the new generation, account or credential", async () => {
      const f = await owner(),
        attached = await attach(f.workspaceId),
        id = attached.result.accountId;
      const originalRefresh = await start(f.workspaceId, {
          mode: "refresh",
          connectionId: id,
          expectedAccountRevision: "1",
          requestKey: randomUUID(),
        }),
        choices = await discover(f.workspaceId, originalRefresh);
      await data(
        await disconnectRoute(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${id}/connection`,
            "DELETE",
            { requestKey: randomUUID(), expectedAccountRevision: "1" },
          ),
        ),
      );
      await attach(f.workspaceId, {
        mode: "restore",
        connectionId: id,
        expectedAccountRevision: "2",
        requestKey: randomUUID(),
      });
      const [before] =
        await h.client`SELECT a.revision::text,a.status,a.credential_id,v.revoked_at FROM publishing_accounts a JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${id}`;
      const effectsBefore =
        await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId}`;
      expect(
        (
          await cancelRoute(
            request(
              `/api/publishing/oauth/${f.workspaceId}/${originalRefresh.flowId}/cancel`,
              "POST",
              { expectedFlowRevision: choices.revision },
            ),
          )
        ).status,
      ).toBe(200);
      const [after] =
        await h.client`SELECT a.revision::text,a.status,a.credential_id,v.revoked_at FROM publishing_accounts a JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${id}`;
      expect(after).toEqual(before);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "1",
        held: "0",
      });
      expect(
        await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(effectsBefore.length);
      const [generation] =
        await h.client`SELECT current_generation::text FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND resource_id=${id}`;
      expect(generation.current_generation).toBe("2");
      const [closed] =
        await h.client`SELECT f.status,r.kind,r.authority FROM publishing_connections_oauth f JOIN publishing_pilot_connection_results r ON r.id=f.pilot_terminal_result_id WHERE f.id=${originalRefresh.flowId}`;
      expect(closed).toEqual({
        status: "abandoned",
        kind: "refresh_failed",
        authority: "terminal",
      });
      const [candidate] =
        await h.client`SELECT v.revoked_at FROM publishing_connections_oauth f CROSS JOIN LATERAL jsonb_array_elements(f.candidate_metadata) c JOIN publishing_credential_vault v ON v.id=(c->>'credentialRef')::uuid WHERE f.id=${originalRefresh.flowId}`;
      expect(candidate.revoked_at).not.toBeNull();
    });
    // Run on the warmed connection before the lock test opens a second
    // backend. Both authorizations still count against the real 100 ms.
    it("propagates the live deadline into actual HTTP cancellation and keeps uncertain submission held", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        state = new URL(started.authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("controlled_state_missing");
      providerMode = "stall";
      await expect(
        createDefaultPilotOAuthConnections().callback(
          { ...f.actor, sessionId: runtime.sessionId } as Actor,
          "youtube",
          { state, code: "controlled-code" },
          { maxRuntimeMs: 100 },
        ),
      ).rejects.toMatchObject({
        name: "OAuthExchangeError",
        effect: "ambiguous",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toBe("https://oauth2.googleapis.com/token");
      expect(abortedAtDispatch).toBe(false);
      expect((tokenSignal as AbortSignal | null)?.aborted).toBe(true);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "1",
      });
      const [flow] =
        await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${started.flowId}`;
      expect(flow.status).toBe("exchange_unknown");
    });
    it("does not submit after a blocking authorization exhausts the live budget and settles verified nonsubmission", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        state = new URL(started.authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("controlled_state_missing");
      let release: () => void = () => {};
      let locked: () => void = () => {};
      const acquired = new Promise<void>((resolve) => {
          locked = resolve;
        }),
        wait = new Promise<void>((resolve) => {
          release = resolve;
        });
      const held = h.client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
        locked();
        await wait;
      });
      await acquired;
      const completion = createDefaultPilotOAuthConnections().callback(
        { ...f.actor, sessionId: runtime.sessionId } as Actor,
        "youtube",
        { state, code: "controlled-code" },
        { maxRuntimeMs: 70 },
      );
      void completion.catch(() => {});
      try {
        await new Promise((resolve) => setTimeout(resolve, 160));
      } finally {
        release();
        await held;
      }
      await expect(completion).rejects.toMatchObject({
        requestNotStarted: true,
      });
      expect(calls).toHaveLength(0);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
      const [result] =
        await h.client`SELECT reason,provider_outcome_hash FROM publishing_pilot_connection_results WHERE flow_id=${started.flowId}`;
      expect(result.reason).toBe("known_cleanup");
      expect(result.provider_outcome_hash).toMatch(/^[a-f0-9]{64}$/u);
    });
    it("closes an unsent original request after pilot revocation before any provider dispatch", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        state = new URL(started.authorizationUrl).searchParams.get("state");
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${f.workspaceId}`;
      expect(
        (
          await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`,
            ),
          )
        ).status,
      ).toBe(303);
      expect(calls).toHaveLength(0);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
    });
    it("serializes parallel fifth and sixth starts under one finite five-slot allowance", async () => {
      const f = await owner();
      const responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
              "POST",
              { mode: "connect", requestKey: randomUUID() },
            ),
          ),
        ),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([
        200, 200, 200, 200, 200, 503,
      ]);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "5",
      });
      expect(calls).toHaveLength(0);
    });
    it("blocks another current member and wrong session before exchange, then closes known outcome under original terminal authority after owner revocation", async () => {
      const f = await owner(),
        started = await start(f.workspaceId),
        state = new URL(started.authorizationUrl).searchParams.get("state");
      runtime.sessionId = "wrong-session";
      expect(
        (
          await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`,
            ),
          )
        ).status,
      ).toBe(409);
      expect(calls).toHaveLength(0);
      runtime.sessionId = "owned-oauth-session";
      const replacement = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${replacement},${`controlled-${replacement}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${replacement})`;
      runtime.clerkUserId = `controlled-${replacement}`;
      expect(
        (
          await startRoute(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
              "POST",
              { mode: "connect", requestKey: randomUUID() },
            ),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`,
            ),
          )
        ).status,
      ).toBe(409);
      expect(calls).toHaveLength(0);
      runtime.clerkUserId = f.actor.clerkUserId;
      onToken = async () => {
        await h.client`UPDATE identity_workspaces SET owner_user_id=${replacement} WHERE id=${f.workspaceId}`;
      };
      expect(
        (
          await callbackRoute(
            request(
              `/api/publishing/connections/youtube/callback?state=${state}&code=controlled-code`,
            ),
          )
        ).ok,
      ).toBe(false);
      expect(await usage(f.workspaceId)).toMatchObject({
        used: "0",
        held: "0",
      });
      const [result] =
        await h.client`SELECT authority,reason FROM publishing_pilot_connection_results WHERE flow_id=${started.flowId}`;
      expect(result).toEqual({
        authority: "terminal",
        reason: "known_cleanup",
      });
      expect(
        await h.client`SELECT id FROM publishing_accounts WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
    });
  },
);
