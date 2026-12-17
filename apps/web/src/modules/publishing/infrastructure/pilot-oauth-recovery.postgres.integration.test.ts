import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as pilotOAuthExpiryJobHandler } from "@/app/api/internal/jobs/publishing/oauth-expiry/route";
import { POST as pilotOAuthRecoveryResumeHandler } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/resume/route";
import { GET as candidatesRoute } from "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route";
import { GET as pilotOAuthRecoveryListHandler } from "@/app/api/publishing/workspaces/[workspaceId]/connection-flows/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingCommandDigest,
  derivePilotPublishingDisconnectDigest,
  derivePilotPublishingSessionBinding,
} from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createPilotOAuthConnectionService } from "../application/pilot-oauth-connections";
import { createProviderOAuthProtocol } from "./oauth-protocols";
import { createPilotOAuthExpiryRuntime } from "./pilot-oauth-expiry-runtime";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";
import { publishingKeyringFromEnvironment } from "./secrets";
import { createProviderTransport } from "./transport";

const current = vi.hoisted(() => ({
  db: null as AppDb | null,
  clerkUserId: "",
  sessionId: "owned-recovery-session",
  forbidActor: false,
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!current.db) throw new Error("owned_db_not_bound");
    return current.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => {
    if (current.forbidActor) throw new Error("worker_must_not_load_actor");
    return { userId: current.clerkUserId, sessionId: current.sessionId };
  },
}));
const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_CONNECTION_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const origin = "http://localhost:3107";
function request(
  path: string,
  method = "GET",
  body?: unknown,
  service = false,
) {
  return new Request(`${origin}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...(service
        ? { authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}` }
        : {}),
    },
  });
}
async function data(response: Response) {
  const body = await response.json();
  if (!response.ok)
    throw new Error(`route_${response.status}:${JSON.stringify(body.error)}`);
  return body.data;
}
native("mounted pilot OAuth recovery routes and real expiry runtime", () => {
  let h: ResearchFixture;
  let providerMode: "success" | "unknown" | "stall" = "success",
    calls: string[] = [],
    subject: string;
  const key1 = randomBytes(32).toString("base64"),
    key2 = randomBytes(32).toString("base64");
  beforeAll(async () => {
    if (!url) throw new Error("explicit isolated database required");
    h = await openResearchFixture(url);
    current.db = h.db;
  }, 120_000);
  afterAll(async () => {
    current.db = null;
    if (h) await h.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    current.forbidActor = false;
    current.sessionId = "owned-recovery-session";
    providerMode = "success";
    calls = [];
    subject = `controlled-recovery-${randomUUID()}`;
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "recovery-v1");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({ "recovery-v1": key1 }),
    );
    vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-secret");
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "intelligence.jobs.run,publishing.jobs.run",
    );
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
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
          if (providerMode === "unknown") throw new Error("controlled_unknown");
          if (providerMode === "stall")
            return new Promise<Response>((_resolve, reject) =>
              init?.signal?.addEventListener(
                "abort",
                () => reject(new Error("controlled_aborted")),
                { once: true },
              ),
            );
          return Response.json({
            access_token: "controlled-private-access-token",
            expires_in: 3600,
            scope:
              "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
          });
        }
        if (
          endpoint.origin === "https://www.googleapis.com" &&
          endpoint.pathname === "/youtube/v3/channels"
        )
          return Response.json({
            items: [
              {
                id: subject,
                snippet: { title: "Controlled recovery channel" },
              },
            ],
          });
        throw new Error("external_http_forbidden");
      },
    );
  });
  async function owner() {
    const f = await h.ownerFixture();
    current.clerkUserId = f.actor.clerkUserId;
    const actor = await requireActor();
    const api = createDefaultPilotOAuthConnections(),
      opening = await api.opening(actor, f.workspaceId);
    if (opening.state === "unavailable" && opening.snapshotSequence)
      await api.recoverOpening(actor, f.workspaceId, {
        operationId: randomUUID(),
        expectedSnapshotSequence: opening.snapshotSequence,
        disclosureVersion: "current-publishing-connections-v1",
      });
    return { ...f, actor };
  }
  // A controlled producer clock creates short-lived real reservations. No
  // immutable flow/history row, completion receipt or Billing proof is forged.
  function seedService(offset = 0, anchor?: number) {
    return createPilotOAuthConnectionService({
      withOwner: (actor, wid, run) =>
        withWorkspaceMutation(actor, wid, "owner", run),
      withTerminal: (run) =>
        h.db.transaction((tx) =>
          run(tx, serviceCapabilityForCli("publishing.jobs.run")),
        ),
      factory: createPilotPublishingConnectionFactory(),
      keyring: publishingKeyringFromEnvironment(),
      configured: () => true,
      sessionBinding: derivePilotPublishingSessionBinding,
      commandDigest: derivePilotPublishingCommandDigest,
      disconnectDigest: derivePilotPublishingDisconnectDigest,
      protocol: (provider, budget) =>
        createProviderOAuthProtocol(
          provider,
          createProviderTransport(fetch, budget),
        ),
      redirectUri: (_wid, provider) =>
        `${origin}/api/publishing/connections/${provider}/callback`,
      resolveStateBinding: async (hash) => {
        const [f] =
          await h.client`SELECT workspace_id,actor_user_id,provider,id FROM publishing_connections_oauth WHERE state_hash=${hash}`;
        return f
          ? {
              workspaceId: String(f.workspace_id),
              actorUserId: String(f.actor_user_id),
              provider: String(f.provider),
              flowId: String(f.id),
            }
          : null;
      },
      now: () => new Date((anchor ?? Date.now()) + offset),
    });
  }
  async function started(f: Awaited<ReturnType<typeof owner>>, offset = 0) {
    return seedService(offset).start(f.actor, f.workspaceId, "youtube", {
      mode: "connect",
      requestKey: randomUUID(),
    });
  }
  async function usage(wid: string) {
    const [u] =
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${wid} AND meter='publishing.connections'`;
    return u;
  }
  async function revokeOwner(wid: string) {
    const id = randomUUID();
    await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${id},${`replacement-${id}`})`;
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${wid},${id})`;
    await h.client`UPDATE identity_workspaces SET owner_user_id=${id} WHERE id=${wid}`;
  }
  function removeOptionalConfiguration() {
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "");
    vi.stubEnv("PUBLISHING_KEYRING_KEYS", "");
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    current.forbidActor = true;
  }
  it("recovers original server identity after a lost response/reload without revealing stored proofs or reserving again", async () => {
    const f = await owner(),
      first = await started(f);
    const page = await data(
      await pilotOAuthRecoveryListHandler(
        request(`/api/publishing/workspaces/${f.workspaceId}/connection-flows`),
      ),
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      flowId: first.flowId,
      revision: "1",
      phase: "pending",
      actions: { resumeAuthorization: true, cancelKnown: true },
    });
    const encoded = JSON.stringify(page);
    for (const secret of [
      "authorizationUrl",
      "stateHash",
      "sessionHash",
      "requestKey",
      "requestDigest",
      "credentialRef",
      "startResponse",
    ])
      expect(encoded.includes(secret)).toBe(false);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "recovery-v2");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({ "recovery-v1": key1, "recovery-v2": key2 }),
    );
    expect(
      await data(
        await pilotOAuthRecoveryResumeHandler(
          request(
            `/api/publishing/oauth/${f.workspaceId}/${first.flowId}/resume`,
            "POST",
            { expectedFlowRevision: page.items[0].revision },
          ),
        ),
      ),
    ).toEqual(first);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    expect(
      await h.client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
  it("keeps held inventory visible under missing retained keys and another session, while resume fails closed", async () => {
    const f = await owner(),
      first = await started(f);
    current.sessionId = "another-session";
    let page = await data(
      await pilotOAuthRecoveryListHandler(
        request(`/api/publishing/workspaces/${f.workspaceId}/connection-flows`),
      ),
    );
    expect(page.items[0]).toMatchObject({
      blockedReason: "original_session_required",
      actions: {
        resumeAuthorization: false,
        chooseAccount: false,
        cancelKnown: false,
      },
    });
    expect(
      (
        await pilotOAuthRecoveryResumeHandler(
          request(
            `/api/publishing/oauth/${f.workspaceId}/${first.flowId}/resume`,
            "POST",
            { expectedFlowRevision: "1" },
          ),
        )
      ).status,
    ).toBe(409);
    current.sessionId = "owned-recovery-session";
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "recovery-v2");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({ "recovery-v2": key2 }),
    );
    page = await data(
      await pilotOAuthRecoveryListHandler(
        request(`/api/publishing/workspaces/${f.workspaceId}/connection-flows`),
      ),
    );
    expect(page.items[0].blockedReason).toBe("retained_key_unavailable");
    expect(
      (
        await pilotOAuthRecoveryResumeHandler(
          request(
            `/api/publishing/oauth/${f.workspaceId}/${first.flowId}/resume`,
            "POST",
            { expectedFlowRevision: "1" },
          ),
        )
      ).status,
    ).toBe(503);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
  });
  it("paginates by bounded workspace-scoped server cursors and rejects invalid or duplicate query options", async () => {
    const f = await owner();
    for (let i = 0; i < 3; i++) await started(f);
    const base = `/api/publishing/workspaces/${f.workspaceId}/connection-flows`;
    const first = await data(
        await pilotOAuthRecoveryListHandler(request(`${base}?limit=1`)),
      ),
      second = await data(
        await pilotOAuthRecoveryListHandler(
          request(`${base}?limit=1&cursor=${first.nextCursor}`),
        ),
      ),
      third = await data(
        await pilotOAuthRecoveryListHandler(
          request(`${base}?limit=1&cursor=${second.nextCursor}`),
        ),
      );
    expect(
      new Set(
        [...first.items, ...second.items, ...third.items].map(
          (row) => row.flowId,
        ),
      ).size,
    ).toBe(3);
    expect(third.nextCursor).toBeNull();
    for (const query of [
      "limit=51",
      "limit=1&limit=2",
      "cursor=bad_cursor",
      "unknown=1",
    ])
      expect(
        (await pilotOAuthRecoveryListHandler(request(`${base}?${query}`)))
          .status,
      ).toBe(400);
  });
  it("uses actual member/tenant/owner checks while a replacement owner sees metadata without original authorization authority", async () => {
    const f = await owner(),
      first = await started(f),
      member = randomUUID();
    await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${`member-${member}`})`;
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${member})`;
    current.clerkUserId = `member-${member}`;
    const listPath = `/api/publishing/workspaces/${f.workspaceId}/connection-flows`,
      resumePath = `/api/publishing/oauth/${f.workspaceId}/${first.flowId}/resume`;
    expect(
      (await pilotOAuthRecoveryListHandler(request(listPath))).status,
    ).toBe(403);
    expect(
      (
        await pilotOAuthRecoveryResumeHandler(
          request(resumePath, "POST", { expectedFlowRevision: "1" }),
        )
      ).status,
    ).toBe(403);
    await owner();
    expect(
      (await pilotOAuthRecoveryListHandler(request(listPath))).status,
    ).toBe(404);
    await h.client`UPDATE identity_workspaces SET owner_user_id=${member} WHERE id=${f.workspaceId}`;
    current.clerkUserId = `member-${member}`;
    const page = await data(
      await pilotOAuthRecoveryListHandler(request(listPath)),
    );
    expect(page.items[0].blockedReason).toBe("original_session_required");
    expect(page.items[0].actions.resumeAuthorization).toBe(false);
    expect(
      (
        await pilotOAuthRecoveryResumeHandler(
          request(resumePath, "POST", { expectedFlowRevision: "1" }),
        )
      ).status,
    ).toBe(409);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    expect(calls).toHaveLength(0);
  });
  it("uses genuine original-terminal expiry after owner/grant revocation without keys, provider config or Actor lookup", async () => {
    const f = await owner(),
      first = await started(f, -600_100);
    await revokeOwner(f.workspaceId);
    await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${f.workspaceId}`;
    removeOptionalConfiguration();
    const result = await data(
      await pilotOAuthExpiryJobHandler(
        request(
          "/api/internal/jobs/publishing/oauth-expiry",
          "POST",
          { maxFlows: 5, maxRuntimeMs: 5000 },
          true,
        ),
      ),
    );
    expect(result).toMatchObject({ closed: 1, blocked: 0 });
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
    expect(calls).toHaveLength(0);
    const [closed] =
      await h.client`SELECT f.status,r.authority,r.reason,r.actor_id,a.actor_kind,a.actor_user_id FROM publishing_connections_oauth f JOIN publishing_pilot_connection_results r ON r.id=f.pilot_terminal_result_id JOIN identity_audit_events a ON a.id=r.audit_id WHERE f.id=${first.flowId}`;
    expect(closed).toMatchObject({
      status: "abandoned",
      authority: "terminal",
      reason: "pending_expired",
      actor_id: f.actor.userId,
      actor_kind: "system",
      actor_user_id: null,
    });
    expect(
      (
        await data(
          await pilotOAuthExpiryJobHandler(
            request(
              "/api/internal/jobs/publishing/oauth-expiry",
              "POST",
              {},
              true,
            ),
          ),
        )
      ).closed,
    ).toBe(0);
  });
  it("binds direct choices to the original deadline and withholds expired account details without settling the flow", async () => {
    const f = await owner(),
      command = { mode: "connect", requestKey: randomUUID() },
      api = createDefaultPilotOAuthConnections(),
      first = await api.start(f.actor, f.workspaceId, "youtube", command),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    const choices = await api.callback(f.actor, "youtube", {
      state,
      code: "controlled-code",
    });
    if (choices?.status !== "selecting") throw new Error("choices_missing");
    const path = `/api/publishing/oauth/${f.workspaceId}/${first.flowId}`;
    const direct = await data(await candidatesRoute(request(path)));
    expect.soft(direct).toMatchObject({
      flowId: first.flowId,
      revision: choices.revision,
      expiresAt: first.expiresAt,
      candidates: [expect.objectContaining({ providerSubject: subject })],
    });
    expect(JSON.stringify(direct)).not.toMatch(
      /credentialRef|credentialSubjectRef|sessionHash|authorizationUrl/,
    );
    current.sessionId = "other-session";
    expect((await candidatesRoute(request(path))).ok).toBe(false);
    current.sessionId = "owned-recovery-session";
    const deadline = Date.parse(first.expiresAt);
    expect(
      await seedService(-1, deadline).candidates(
        f.actor,
        f.workspaceId,
        first.flowId,
      ),
    ).toEqual(direct);
    for (const offset of [0, 1]) {
      const atExpiry = seedService(offset, deadline);
      expect
        .soft(await atExpiry.candidates(f.actor, f.workspaceId, first.flowId))
        .toEqual({
          status: "selecting",
          flowId: first.flowId,
          revision: choices.revision,
          expiresAt: first.expiresAt,
          candidates: [],
        });
      await expect(
        atExpiry.select(f.actor, f.workspaceId, first.flowId, {
          providerSubject: subject,
          expectedFlowRevision: choices.revision,
        }),
      ).rejects.toThrow("The selection changed or expired.");
      expect(
        await atExpiry.start(f.actor, f.workspaceId, "youtube", command),
      ).toEqual(first);
    }
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    expect(calls).toHaveLength(2);
  });

  it("recovers only the original completed selection after the deadline without another exchange", async () => {
    const f = await owner(),
      first = await started(f),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    const api = createDefaultPilotOAuthConnections(),
      choices = await api.callback(f.actor, "youtube", {
        state,
        code: "controlled-code",
      });
    if (choices?.status !== "selecting") throw new Error("choices_missing");
    const command = {
      providerSubject: subject,
      expectedFlowRevision: choices.revision,
    };
    const connected = await api.select(
      f.actor,
      f.workspaceId,
      first.flowId,
      command,
    );
    const later = seedService(1, Date.parse(first.expiresAt));
    expect(
      await later.select(f.actor, f.workspaceId, first.flowId, command),
    ).toEqual(connected);
    await expect(
      later.select(f.actor, f.workspaceId, first.flowId, {
        ...command,
        providerSubject: "another-account",
      }),
    ).rejects.toThrow(
      "The original selection used a different subject or revision.",
    );
    expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
    expect(calls).toHaveLength(2);
  });

  it("expires known selection by revoking exact candidate references before releasing original held capacity", async () => {
    const f = await owner(),
      first = await started(f, -599_000),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    const choices = await createDefaultPilotOAuthConnections().callback(
      f.actor,
      "youtube",
      { state, code: "controlled-code" },
    );
    if (choices?.status !== "selecting") throw new Error("choices_missing");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const expired = await data(
      await candidatesRoute(
        request(`/api/publishing/oauth/${f.workspaceId}/${first.flowId}`),
      ),
    );
    expect.soft(expired).toEqual({
      status: "selecting",
      flowId: first.flowId,
      revision: choices.revision,
      expiresAt: first.expiresAt,
      candidates: [],
    });
    await revokeOwner(f.workspaceId);
    removeOptionalConfiguration();
    const result = await createPilotOAuthExpiryRuntime(h.db)(
      serviceCapabilityForCli("publishing.jobs.run"),
      {},
    );
    expect(result.closed).toBe(1);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
    expect(
      await h.client`SELECT id FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} AND revoked_at IS NULL`,
    ).toHaveLength(0);
    expect(calls).toHaveLength(2);
  });
  it("preserves an unknown submitted exchange after actual original lease and flow expiry with no retry", async () => {
    const f = await owner(),
      first = await started(f, -599_000),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    providerMode = "stall";
    await expect(
      seedService(-29_000).callback(
        f.actor,
        "youtube",
        { state, code: "controlled-code" },
        { maxRuntimeMs: 30_000 },
      ),
    ).rejects.toThrow();
    const [lease] =
      await h.client`SELECT greatest(0,ceil(extract(epoch FROM (pilot_exchange_expires_at-clock_timestamp()))*1000))::int AS remaining_ms FROM publishing_connections_oauth WHERE id=${first.flowId}`;
    expect(lease.remaining_ms).toBeLessThanOrEqual(2000);
    await new Promise((resolve) =>
      setTimeout(resolve, lease.remaining_ms + 10),
    );
    const [flow] =
      await h.client`SELECT status,expires_at<=clock_timestamp() AS flow_expired,pilot_exchange_expires_at<=clock_timestamp() AS lease_expired FROM publishing_connections_oauth WHERE id=${first.flowId}`;
    expect(flow).toEqual({
      status: "exchange_unknown",
      flow_expired: true,
      lease_expired: true,
    });

    const before = calls.length;
    removeOptionalConfiguration();
    const result = await createPilotOAuthExpiryRuntime(h.db)(
      serviceCapabilityForCli("publishing.jobs.run"),
      {},
    );
    expect(result.closed).toBe(0);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    expect(calls).toHaveLength(before);
  });
  it("does not release a still in-flight exchange after flow expiry or resend its code", async () => {
    const f = await owner(),
      first = await started(f, -599_000),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    providerMode = "stall";
    const controller = new AbortController(),
      callback = createDefaultPilotOAuthConnections().callback(
        f.actor,
        "youtube",
        { state, code: "controlled-code" },
        { signal: controller.signal, maxRuntimeMs: 5000 },
      );
    void callback.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const [flow] =
      await h.client`SELECT status,expires_at<=clock_timestamp() AS expired FROM publishing_connections_oauth WHERE id=${first.flowId}`;
    expect(flow).toEqual({ status: "exchanging", expired: true });
    const before = calls.length;
    try {
      const result = await createPilotOAuthExpiryRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        {},
      );
      expect(result.closed).toBe(0);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      expect(calls).toHaveLength(before);
    } finally {
      controller.abort();
      await callback.catch(() => {});
    }
  });
  it("expires a known refresh without changing its used slot, active account credential or effect count", async () => {
    const f = await owner(),
      first = await started(f),
      state = new URL(first.authorizationUrl).searchParams.get("state");
    if (!state) throw new Error("state_missing");
    const api = createDefaultPilotOAuthConnections(),
      choices = await api.callback(f.actor, "youtube", {
        state,
        code: "controlled-code",
      });
    if (choices?.status !== "selecting") throw new Error("choices_missing");
    const connected = await api.select(f.actor, f.workspaceId, first.flowId, {
      providerSubject: subject,
      expectedFlowRevision: choices.revision,
    });
    const [before] =
      await h.client`SELECT revision::text,credential_id,status FROM publishing_accounts WHERE id=${connected.accountId}`;
    const refresh = await seedService(-599_000).start(
        f.actor,
        f.workspaceId,
        "youtube",
        {
          mode: "refresh",
          connectionId: connected.accountId,
          expectedAccountRevision: "1",
          requestKey: randomUUID(),
        },
      ),
      refreshState = new URL(refresh.authorizationUrl).searchParams.get(
        "state",
      );
    if (!refreshState) throw new Error("state_missing");
    await api.callback(f.actor, "youtube", {
      state: refreshState,
      code: "controlled-code",
    });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    removeOptionalConfiguration();
    const result = await createPilotOAuthExpiryRuntime(h.db)(
      serviceCapabilityForCli("publishing.jobs.run"),
      {},
    );
    expect(result.closed).toBe(1);
    expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
    const [after] =
      await h.client`SELECT revision::text,credential_id,status FROM publishing_accounts WHERE id=${connected.accountId}`;
    expect(after).toEqual(before);
    expect(
      await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(1);
    const [active] =
      await h.client`SELECT revoked_at FROM publishing_credential_vault WHERE id=${after.credential_id}`;
    expect(active.revoked_at).toBeNull();
  });
  it.each(["pending", "selecting"] as const)(
    "closes an expired original %s refresh after a proven disconnect without resurrecting the disabled account",
    async (phase) => {
      const f = await owner(),
        first = await started(f),
        state = new URL(first.authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("state_missing");
      const api = createDefaultPilotOAuthConnections(),
        choices = await api.callback(f.actor, "youtube", {
          state,
          code: "controlled-code",
        });
      if (choices?.status !== "selecting") throw new Error("choices_missing");
      const connected = await api.select(f.actor, f.workspaceId, first.flowId, {
        providerSubject: subject,
        expectedFlowRevision: choices.revision,
      });
      const refresh = await seedService(-599_000).start(
        f.actor,
        f.workspaceId,
        "youtube",
        {
          mode: "refresh",
          connectionId: connected.accountId,
          expectedAccountRevision: "1",
          requestKey: randomUUID(),
        },
      );
      if (phase === "selecting") {
        const refreshState = new URL(refresh.authorizationUrl).searchParams.get(
          "state",
        );
        if (!refreshState) throw new Error("state_missing");
        await api.callback(f.actor, "youtube", {
          state: refreshState,
          code: "controlled-code",
        });
      }
      await api.disconnect(f.actor, f.workspaceId, connected.accountId, {
        requestKey: randomUUID(),
        expectedAccountRevision: "1",
      });
      const [before] =
        await h.client`SELECT a.revision::text,a.status,a.credential_id,v.revoked_at FROM publishing_accounts a JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${connected.accountId}`;
      expect(before.status).toBe("disabled");
      expect(before.revoked_at).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const providerCalls = calls.length;
      removeOptionalConfiguration();
      const result = await createPilotOAuthExpiryRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        {},
      );
      expect(result.closed).toBe(1);
      expect(result.blocked).toBe(0);
      const [after] =
        await h.client`SELECT a.revision::text,a.status,a.credential_id,v.revoked_at FROM publishing_accounts a JOIN publishing_credential_vault v ON v.id=a.credential_id WHERE a.id=${connected.accountId}`;
      expect(after).toEqual(before);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      expect(calls).toHaveLength(providerCalls);
      const [proof] =
        await h.client`SELECT r.kind,r.authority,r.effect_id,a.metadata FROM publishing_pilot_connection_results r JOIN identity_audit_events a ON a.id=r.audit_id WHERE r.flow_id=${refresh.flowId}`;
      expect(proof).toEqual({
        kind: "refresh_failed",
        authority: "terminal",
        effect_id: null,
        metadata: { state: "disabled" },
      });
      expect(
        await h.client`SELECT id FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} AND revoked_at IS NULL`,
      ).toHaveLength(0);
    },
  );
  it("bounds actual expiry work and races known cancellation with one result and one release effect", async () => {
    const f = await owner();
    const rows: Awaited<ReturnType<typeof started>>[] = [];
    for (let index = 0; index < 3; index++)
      rows.push(await started(f, -600_100));
    const api = createDefaultPilotOAuthConnections(),
      capability = serviceCapabilityForCli("publishing.jobs.run");
    const [batch] = await Promise.all([
      createPilotOAuthExpiryRuntime(h.db)(capability, { maxFlows: 1 }),
      api
        .cancel(f.actor, f.workspaceId, rows[0].flowId, {
          expectedFlowRevision: "1",
        })
        .catch(() => null),
    ]);
    expect(batch.scanned).toBeLessThanOrEqual(1);
    expect(batch.closed).toBeLessThanOrEqual(1);
    const [duplicates] =
      await h.client`SELECT count(*)::int AS count FROM publishing_pilot_connection_results WHERE flow_id=${rows[0].flowId}`;
    expect(duplicates.count).toBe(1);
    // A bounded fixed-cutoff cycle may leave newly expired rows for its next
    // default invocation. No test cursor or quota reset is supplied.
    for (let cycle = 0; cycle < 4; cycle++) {
      const final = await createPilotOAuthExpiryRuntime(h.db)(capability, {});
      expect(final.blocked).toBe(0);
      if ((await usage(f.workspaceId)).held === "0") break;
    }
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
    expect(
      await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(3);
  });
  it("checks real service capability before DB work and applies bounded post-lock expiry deadlines", async () => {
    const f = await owner(),
      first = await started(f, -600_100);
    const noAuth = await pilotOAuthExpiryJobHandler(
      request("/api/internal/jobs/publishing/oauth-expiry", "POST", {}),
    );
    expect(noAuth.status).toBe(401);
    let release: () => void = () => {},
      locked: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
        release = resolve;
      }),
      acquired = new Promise<void>((resolve) => {
        locked = resolve;
      });
    const holding = h.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
      locked();
      await waiting;
    });
    await acquired;
    const work = createPilotOAuthExpiryRuntime(h.db)(
      serviceCapabilityForCli("publishing.jobs.run"),
      { maxRuntimeMs: 70 },
    );
    let result: Awaited<typeof work> | undefined;
    try {
      result = await work;
    } finally {
      release();
      await holding;
    }
    expect(result?.budgetExhausted).toBe(true);
    expect(result?.closed).toBe(0);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    const [flow] =
      await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${first.flowId}`;
    expect(flow.status).toBe("pending");
  });
  it("runs the actual standalone CLI with original terminal authority on the owned native namespace", async () => {
    const f = await owner();
    const first = await started(f, -600_100);
    await revokeOwner(f.workspaceId);
    removeOptionalConfiguration();
    if (!url) throw new Error("owned_database_required");
    const target = new URL(url);
    target.searchParams.set("options", `-c search_path=${h.namespace},public`);
    const [lease] =
      await h.client`SELECT greatest(0,ceil(extract(epoch FROM (lease_expires_at-clock_timestamp()))*1000))::int AS remaining_ms FROM publishing_oauth_expiry_progress`;
    if (lease?.remaining_ms) {
      expect(lease.remaining_ms).toBeLessThanOrEqual(31_000);
      await new Promise((resolve) =>
        setTimeout(resolve, lease.remaining_ms + 10),
      );
    }
    let closed = 0;
    for (let cycle = 0; cycle < 3; cycle++) {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [
          "--conditions=react-server",
          "--import",
          "tsx",
          "src/modules/publishing/oauth-expiry-cli.ts",
          "--limit",
          "5",
          "--runtime-ms",
          "5000",
        ],
        {
          cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
          env: {
            ...process.env,
            DATABASE_URL: target.toString(),
            DATABASE_URL_UNPOOLED: target.toString(),
            APP_ORIGIN: origin,
          },
          timeout: 15_000,
          maxBuffer: 32_768,
        },
      );
      expect(stderr).toBe("");
      const result = JSON.parse(stdout);
      expect(result.blocked).toBe(0);
      closed += result.closed;
      const [currentFlow] =
        await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${first.flowId}`;
      if (currentFlow.status === "abandoned") break;
    }
    expect(closed).toBeGreaterThanOrEqual(1);
    expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
  });
});
