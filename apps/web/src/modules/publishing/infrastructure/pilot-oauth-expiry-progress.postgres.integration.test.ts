import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingCommandDigest,
  derivePilotPublishingSessionBinding,
} from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { newOAuthState } from "../application/oauth-maintenance";
import { sealPilotStartResponse } from "./pilot-oauth-cryptography";
import {
  checkpointPilotOAuthExpiryProgress,
  claimPilotOAuthExpiryProgress,
  type PilotOAuthExpiryProgressLease,
  releasePilotOAuthExpiryProgress,
} from "./pilot-oauth-expiry-progress";
import { createPilotOAuthExpiryRuntime } from "./pilot-oauth-expiry-runtime";
import { closeKnownExpiredPilotOAuthInTransaction } from "./pilot-oauth-expiry-terminal";
import {
  bindingFromPilotFlow,
  PilotOAuthRepository,
} from "./pilot-oauth-repository";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";
import { publishingKeyringFromEnvironment } from "./secrets";

const state = vi.hoisted(() => ({ db: null as AppDb | null, clerkUserId: "" }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!state.db) throw new Error("owned_db_required");
    return state.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: state.clerkUserId,
    sessionId: "owned-expiry-progress-session",
  }),
}));
const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_CONNECTION_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
native.each([20, undefined])("OAuth expiry progress prefix %s", (prefix) => {
  let h: ResearchFixture;
  let shared: ResearchFixture | undefined;
  const origin = "http://localhost:3107";
  beforeEach(async () => {
    if (!url) throw new Error("explicit owned database required");
    shared ??= await openResearchFixture(url, prefix);
    h = shared;
    // The scan is global to this migration prefix, even across workspaces.
    expect(await snapshot()).toBeUndefined();
    expect(
      await h.client`SELECT id FROM publishing_connections_oauth WHERE status IN ('pending','selecting')`,
    ).toHaveLength(0);
    state.db = h.db;
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-progress-client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-progress-secret");
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "progress-v1");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({ "progress-v1": randomBytes(32).toString("base64") }),
    );
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "intelligence.jobs.run,publishing.jobs.run",
    );
    vi.stubGlobal("fetch", async () => {
      throw new Error("provider_call_forbidden");
    });
  }, 120_000);
  afterEach(async () => {
    state.db = null;
    state.clerkUserId = "";
    vi.unstubAllGlobals();
    if (!shared) return;
    // The CLI case leaves 51 blocked originals. Retire that namespace
    // even when tests are shuffled. Never rewrite a flow or Billing proof.
    const [open] =
      await shared.client`SELECT id FROM publishing_connections_oauth WHERE status IN ('pending','selecting') LIMIT 1`;
    if (open) {
      await shared.close();
      shared = undefined;
    } else {
      await shared.client`DELETE FROM publishing_oauth_expiry_progress`;
    }
  });
  afterAll(async () => {
    if (shared) await shared.close();
  });
  async function owner(empty = true) {
    const f = await h.ownerFixture();
    state.clerkUserId = f.actor.clerkUserId;
    const actor = await requireActor();
    if (empty)
      await createDefaultPilotOAuthConnections().recoverOpening(
        actor,
        f.workspaceId,
        {
          operationId: randomUUID(),
          expectedSnapshotSequence: "1",
          disclosureVersion: "current-publishing-connections-v1",
        },
      );
    return { ...f, actor };
  }
  // Real factory preparation/flow/audit/verification with a controlled precise
  // producer clock. This never rewrites a persisted immutable flow or fabricates
  // a result/provider receipt. Exact SQL microseconds are retained end to end.
  async function startExact(
    f: Awaited<ReturnType<typeof owner>>,
    expiresAt: string,
    target?: string,
  ) {
    return withWorkspaceMutationInDb(
      h.db,
      f.actor,
      f.workspaceId,
      "owner",
      (tx, current) =>
        createPilotPublishingConnectionFactory().withOwnerInTransaction(
          tx,
          current,
          async (scope) => {
            const flowId = randomUUID(),
              connectionId = target ?? randomUUID(),
              requestKey = randomUUID(),
              session = await derivePilotPublishingSessionBinding(current),
              mode = target ? "refresh" : "connect";
            const digest = await derivePilotPublishingCommandDigest(current, {
              provider: "youtube",
              mode,
              ...(target
                ? { connectionId: target, expectedAccountRevision: "1" }
                : {}),
            });
            const prepared = await scope.prepareStartInTransaction(
              tx,
              current,
              {
                operationId: flowId,
                flowId,
                connectionId,
                requestKey,
                requestDigest: digest.hash,
                provider: "youtube",
                sessionBindingHash: session.hash,
                sessionBindingKeyId: session.keyId,
                ...(target
                  ? { mode: "refresh" as const, expectedAccountRevision: "1" }
                  : { mode: "connect" as const }),
              },
            );
            if (prepared.state !== "prepared")
              throw new Error("genuine_connection_prepare_required");
            const keyring = publishingKeyringFromEnvironment();
            if (!keyring) throw new Error("controlled_keyring_required");
            const oauth = newOAuthState(),
              response = {
                flowId,
                revision: "1" as const,
                expiresAt,
                authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?state=${oauth.value}`,
              };
            const encryptedResponse = await sealPilotStartResponse(
              keyring,
              session.keyId,
              {
                workspaceId: f.workspaceId,
                actorId: f.actor.userId,
                flowId,
                provider: "youtube",
                sessionHash: session.hash,
              },
              response,
            );
            await new PilotOAuthRepository(tx, f.workspaceId).insertFlow({
              binding: prepared.binding,
              provider: "youtube",
              stateHash: oauth.hash,
              expiresAt,
              sessionHash: session.hash,
              sessionKeyId: session.keyId,
              requestKey,
              encryptedResponse,
              responseKeyId: session.keyId,
            });
            const audit = await appendAuditReturningId(tx, {
                workspaceId: current.workspaceId,
                actorUserId: current.actor.userId,
                actorKind: "user",
                action: "publishing.connection.pilot_started",
                targetType: "oauth_flow",
                targetId: flowId,
                metadata: { mode },
              }),
              proof = await scope.verifyStartInTransaction(
                tx,
                current,
                prepared.prepared,
                audit,
              );
            await scope.commitStartInTransaction(
              tx,
              current,
              prepared.prepared,
              proof,
            );
            return flowId;
          },
        ),
    );
  }
  const cap = () => serviceCapabilityForCli("publishing.jobs.run");
  const claim = (limit = 50, leaseMs = 5000) =>
    h.db.transaction((tx) =>
      claimPilotOAuthExpiryProgress(tx, cap(), limit, leaseMs),
    );
  async function checkpoint(lease: PilotOAuthExpiryProgressLease, index = 0) {
    lease.version = await h.db.transaction((tx) =>
      checkpointPilotOAuthExpiryProgress(
        tx,
        cap(),
        lease,
        lease.candidates[index],
      ),
    );
  }
  const release = (lease: PilotOAuthExpiryProgressLease) =>
    h.db.transaction((tx) => releasePilotOAuthExpiryProgress(tx, cap(), lease));
  async function snapshot() {
    const [row] =
      await h.client`SELECT to_jsonb(p) AS value FROM publishing_oauth_expiry_progress p`;
    return row?.value;
  }
  async function runCli() {
    if (!url) throw new Error("owned_url_required");
    const target = new URL(url);
    target.searchParams.set("options", `-c search_path=${h.namespace},public`);
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [
        "--conditions=react-server",
        "--import",
        "tsx",
        "src/modules/publishing/oauth-expiry-cli.ts",
        "--limit",
        "50",
        "--runtime-ms",
        "30000",
      ],
      {
        cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
        env: {
          ...process.env,
          DATABASE_URL: target.toString(),
          DATABASE_URL_UNPOOLED: target.toString(),
        },
        timeout: 40_000,
        maxBuffer: 32_768,
      },
    );
    expect(stderr).toBe("");
    return JSON.parse(stdout);
  }
  it("keeps genuinely empty exhausted cycles stable and observes later newly expired work", async () => {
    const run = createPilotOAuthExpiryRuntime(h.db);
    expect((await run(cap())).scanned).toBe(0);
    const first = await snapshot();
    expect((await run(cap())).scanned).toBe(0);
    expect(await snapshot()).toEqual(first);
    const f = await owner();
    const flow = await startExact(f, "2026-01-01T00:00:00.123456Z");
    expect((await run(cap())).closed).toBe(1);
    const [closed] =
      await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${flow}`;
    expect(closed.status).toBe("abandoned");
    const exhausted = await snapshot();
    expect((await run(cap())).scanned).toBe(0);
    expect(await snapshot()).toEqual(exhausted);
  });
  it("fences overlapping and crashed leases without granting a flow outcome", async () => {
    const f = await owner(),
      flow = await startExact(f, "2026-01-01T00:00:00.123456Z"),
      old = await claim(1, 100);
    if (!old) throw new Error("lease_required");
    expect(await claim()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 130));
    const fresh = await claim(1);
    if (!fresh) throw new Error("new_lease_required");
    expect(fresh.token).not.toBe(old.token);
    const before = await snapshot();
    await expect(checkpoint(old)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
    await release(old);
    expect(await snapshot()).toEqual(before);
    await checkpoint(fresh);
    await release(fresh);
    const [open] =
      await h.client`SELECT status,pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${flow}`;
    expect(open).toEqual({ status: "pending", pilot_terminal_result_id: null });
    expect((await createPilotOAuthExpiryRuntime(h.db)(cap())).closed).toBe(1);
  });
  it("restarts after closure committed before checkpoint without duplicating the terminal effect", async () => {
    const f = await owner();
    await startExact(f, "2026-01-01T00:00:00.123456Z");
    await startExact(f, "2026-01-01T00:00:01.123456Z");
    const lost = await claim(1, 150);
    if (!lost) throw new Error("lease_required");
    const selected = lost.candidates[0];
    const originalCapability = cap();
    expect(
      await h.db.transaction(async (tx) => {
        const flow = await new PilotOAuthRepository(
          tx,
          selected.workspaceId,
        ).flow(selected.flowId);
        if (!flow) throw new Error("flow_required");
        return createPilotPublishingConnectionFactory().withOriginalTerminalInTransaction(
          tx,
          originalCapability,
          bindingFromPilotFlow(flow),
          (scope) =>
            closeKnownExpiredPilotOAuthInTransaction(
              tx,
              originalCapability,
              scope,
              flow,
              {
                deadlineAtMs: Date.now() + 5000,
              },
            ),
        );
      }),
    ).toBe("closed");
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect((await createPilotOAuthExpiryRuntime(h.db)(cap())).closed).toBe(1);
    expect(
      await h.client`SELECT id FROM publishing_pilot_connection_results WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(2);
    expect(
      await h.client`SELECT id FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(2);
    await expect(checkpoint(lost)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });
  it("preserves microseconds and tied-expiry order inside a fixed cutoff before wrapping to new arrivals", async () => {
    const f = await owner(),
      first = await startExact(f, "2026-01-01T00:00:00.123456Z"),
      second = await startExact(f, "2026-01-01T00:00:00.123456Z"),
      lease = await claim(1);
    if (!lease) throw new Error("lease_required");
    await checkpoint(lease);
    await release(lease);
    const [point] =
      await h.client`SELECT to_char(after_expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor FROM publishing_oauth_expiry_progress`;
    expect(point.cursor).toBe("2026-01-01T00:00:00.123456Z");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const [clock] =
      await h.client`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS value`;
    const arrival = await startExact(f, String(clock.value)),
      tail = await claim();
    if (!tail) throw new Error("tail_required");
    expect(tail.cutoff).toBe(lease.cutoff);
    expect(tail.candidates.map((row) => row.flowId)).toEqual([
      lease.candidates[0].flowId === first ? second : first,
    ]);
    await checkpoint(tail);
    await release(tail);
    const wrap = await claim();
    if (!wrap) throw new Error("wrap_required");
    expect(wrap.cutoff).not.toBe(lease.cutoff);
    expect(wrap.candidates.some((row) => row.flowId === arrival)).toBe(true);
    await release(wrap);
    expect((await createPilotOAuthExpiryRuntime(h.db)(cap())).closed).toBe(3);
  });
  it("makes two fresh CLI processes cross 51 genuinely blocked originals without changing their outcomes or allowance", async () => {
    const legacy = await owner(false),
      accountId = randomUUID();
    await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,credential_id) VALUES(${accountId},${legacy.workspaceId},'youtube',${randomUUID()},'Legacy nullable vault','connected',NULL)`;
    const api = createDefaultPilotOAuthConnections();
    await api.recoverOpening(legacy.actor, legacy.workspaceId, {
      operationId: randomUUID(),
      expectedSnapshotSequence: "1",
      disclosureVersion: "current-publishing-connections-v1",
    });
    const blocked = [];
    for (let index = 0; index < 51; index++)
      blocked.push(
        await startExact(legacy, "2026-01-01T00:00:00.123456Z", accountId),
      );
    await api.disconnect(legacy.actor, legacy.workspaceId, accountId, {
      requestKey: randomUUID(),
      expectedAccountRevision: "1",
    });
    const safeOwner = await owner(),
      safe = await startExact(safeOwner, "2026-01-02T00:00:00.123456Z"),
      first = await runCli(),
      second = await runCli();
    expect(first).toMatchObject({ scanned: 50, blocked: 50, closed: 0 });
    expect(second).toMatchObject({ scanned: 2, blocked: 1, closed: 1 });
    const [closed] =
      await h.client`SELECT status FROM publishing_connections_oauth WHERE id=${safe}`;
    expect(closed.status).toBe("abandoned");
    const [preserved] =
      await h.client`SELECT count(*)::int AS count FROM publishing_connections_oauth WHERE id=ANY(${blocked}::uuid[]) AND status='pending' AND pilot_terminal_result_id IS NULL`;
    expect(preserved.count).toBe(51);
    const usage =
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id IN (${legacy.workspaceId},${safeOwner.workspaceId}) AND meter='publishing.connections'`;
    expect(usage.every((row) => row.used === "0" && row.held === "0")).toBe(
      true,
    );
    expect(
      await h.client`SELECT id FROM publishing_pilot_connection_results WHERE workspace_id=${legacy.workspaceId} AND kind='refresh_failed'`,
    ).toHaveLength(0);
  }, 60_000);
});
