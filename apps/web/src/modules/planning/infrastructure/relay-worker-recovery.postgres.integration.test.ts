import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/planning/[...segments]/route";
import { POST as runJobs } from "@/app/api/planning/internal/run/route";
import { POST as recover } from "@/app/api/planning/requests/[requestId]/pilot-recovery/route";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { removeMemberWithDb } from "@/modules/identity/application/workspaces";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  type FundedPilotRelayPreparation,
  fundedPilotRelayPreparationHash,
  pilotRelayExecutionCapabilityHash,
  pilotRelayOriginalStatusHash,
} from "../application/pilot-relay-execution-contract";
import { runRelayBatch } from "../application/relay-worker";
import { PostgresRelayJobStore } from "./postgres-relay-store";
import { createPlanningRelayRuntime } from "./relay-runtime";

const runtime = vi.hoisted(() => ({ db: null as AppDb | null, clerkId: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: runtime.clerkId, sessionId: "owned-canonical" }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb() {
    if (!runtime.db) throw new Error("Owned Relay database required");
    return runtime.db;
  },
}));

const url = process.env.PLANNING_PILOT_SOURCE_TEST_DATABASE_URL;
const origin = "https://app.example.invalid";
const gateway = "https://controlled-guido.invalid";
const token = "owned-planning-job-token-00000000000000000";

function controlledGateway() {
  const profile = {
    protocol: "planning_relay_prepared_v1" as const,
    model: "controlled-fixture-model",
    modelVersion: "fixture-v1",
    tokenizer: {
      implementation: "tiktoken" as const,
      version: "0.12.0" as const,
      encoding: "o200k_base" as const,
    },
    promptFormat: "slowlane-guido-full-prompt-v1" as const,
    maximumInputTokens: 8192 as const,
    maximumOutputTokens: 2048 as const,
    maximumCompletions: 1 as const,
    preparationExecutesCompletion: false as const,
    singleUsePreparation: true as const,
    preparedExecutionProtocol: "slowlane-relay-single-use-v1" as const,
    callerPreallocatedPreparation: true as const,
    originalKeyCoalescing: true as const,
    permanentNoExecutionSeal: true as const,
    originalStatus: true as const,
    maximumProviderInvocations: 1 as const,
    fullModelRenderingCounted: true as const,
    overLimitPermanentSeal: true as const,
    originalSealBeforePreparation: true as const,
  };
  const capability = {
    ...profile,
    capabilityVersion: pilotRelayExecutionCapabilityHash(profile),
  };

  let plan: FundedPilotRelayPreparation | undefined;
  const paths: string[] = [];
  const replies = new Map<string, unknown>();
  const onExecute = vi.fn<() => Promise<void>>(async () => {});
  vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
    const endpoint = new URL(target);
    paths.push(endpoint.pathname);
    if (endpoint.origin !== gateway)
      throw new Error("Unexpected outbound request");
    if (endpoint.pathname === "/v1/relay/capabilities")
      return Response.json(capability);
    if (endpoint.pathname === "/v1/relay/preparations") {
      const body = JSON.parse(String(init.body));
      const data = {
        protocol: "planning_relay_preparation_v1" as const,
        preparationId: body.preparationId,
        original: body.original,
        capabilityVersion: capability.capabilityVersion,
        model: capability.model,
        modelVersion: capability.modelVersion,
        tokenizer: capability.tokenizer,
        promptFormat: capability.promptFormat,
        promptSha256: body.promptSha256,
        inputTokens: 32,
        maximumOutputTokens: 2048 as const,
        maximumCompletions: 1 as const,
        createdAt: new Date().toISOString(),
        expiresAt: body.deadlineAt,
      };
      plan = {
        ...data,
        preparationHash: fundedPilotRelayPreparationHash(data),
      };
      return Response.json(plan);
    }
    if (init.method === "GET" && replies.has(endpoint.pathname))
      return Response.json(replies.get(endpoint.pathname));
    if (
      !plan ||
      init.method !== "POST" ||
      endpoint.pathname !== "/v1/relay/requests"
    )
      throw new Error("Unexpected request");
    const completed = {
      protocol: "planning_relay_original_status_v1" as const,
      original: plan.original,
      preparationHash: plan.preparationHash,
      capabilityVersion: plan.capabilityVersion,
      promptSha256: plan.promptSha256,
      model: plan.model,
      modelVersion: plan.modelVersion,
      inputTokens: plan.inputTokens,
      maximumOutputTokens: 2048 as const,
      recordedAt: new Date().toISOString(),
      statusVersion: 1,
      state: "completed" as const,
      providerInvocations: 1 as const,
      completionCount: 1 as const,
      permanentlyDisabled: true as const,
      completionId: randomUUID(),
      startedAt: plan.createdAt,
      outputTokens: 10,
      outputStatus: "valid" as const,
      output: { text: "Controlled reply" },
    };
    const reply = {
      preparation: plan,
      status: {
        ...completed,
        statusHash: pilotRelayOriginalStatusHash(completed),
      },
    };
    // Persist the reply before simulating loss of the HTTP response.
    replies.set(`/v1/relay/preparations/${plan.preparationId}`, reply);
    await onExecute();
    return Response.json(reply);
  });
  return { paths, onExecute };
}

describe.skipIf(!url)(
  "Guido worker recovery on the current migration chain",
  () => {
    let h: ResearchFixture;
    beforeEach(async () => {
      if (!url) throw new Error("Explicit owned Planning database required");
      h = await openResearchFixture(url);
      runtime.db = h.db;
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv("INTERNAL_JOB_TOKEN", token);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-guido-session-secret-0123456789",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", gateway);
      vi.stubEnv("PLANNING_RELAY_GATEWAY_MODEL", "controlled-fixture-model");
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_TOKEN",
        "controlled-guido-gateway-token-0123456789",
      );
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("No live provider activity");
        }),
      );
    }, 120000);
    afterEach(async () => {
      runtime.db = null;
      if (h) await h.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    async function addMember(workspaceId: string) {
      const id = randomUUID();
      const clerkUserId = `member-${id}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${id},${clerkUserId})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${id})`;
      return { id, clerkUserId };
    }
    async function chat(asMember = false) {
      const { workspaceId, actor } = await h.ownerFixture();
      runtime.clerkId = actor.clerkUserId;
      const owner = await requireActor();
      const member = asMember ? await addMember(workspaceId) : null;
      runtime.clerkId = member?.clerkUserId ?? actor.clerkUserId;
      const revoke = async () => {
        if (!member) throw new Error("Member missing");
        await removeMemberWithDb(h.db, owner, workspaceId, member.id);
      };
      const route = (path: string, body: unknown, key = randomUUID()) =>
        POST(
          new Request(
            `${origin}/api/planning/${path}?workspaceId=${workspaceId}`,
            {
              method: "POST",
              headers: {
                origin,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
                "Idempotency-Key": key,
              },
              body: JSON.stringify(body),
            },
          ),
        );
      const thread = await route("threads", {
        title: "Controlled Guido answer",
      });
      expect(thread.status).toBe(200);
      const threadId = (await thread.json()).data.id;
      const key = randomUUID();
      const send = () =>
        route(
          `threads/${threadId}/messages`,
          { text: "Draft a campaign introduction", intent: "general" },
          key,
        );
      const response = await send();
      expect(response.status).toBe(202);
      const original = (await response.json()).data.request;
      expect(original.state).toBe("pending");
      const cancel = () => route(`requests/${original.id}/cancel`, {});
      const status = async () => {
        const read = await GET(
          new Request(
            `${origin}/api/planning/requests/${original.id}?workspaceId=${workspaceId}`,
          ),
        );
        expect(read.status).toBe(200);
        return (await read.json()).data;
      };
      const reload = (cursor = "") =>
        GET(
          new Request(
            `${origin}/api/planning/threads/${threadId}/messages?workspaceId=${workspaceId}${cursor}`,
          ),
        );
      const history = () =>
        h.client`select role,text from planning_messages where workspace_id=${workspaceId} and thread_id=${threadId} order by sequence`;
      const usage = () =>
        h.client`select used::int,held::int from billing_pilot_usage where workspace_id=${workspaceId} and meter='planning.relay'`;
      const run = async () => {
        const result = await runJobs(
          new Request(`${origin}/api/planning/internal/run`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ maxJobs: 1 }),
          }),
        );
        expect(result.status).toBe(200);
        return (await result.json()).data.pilot;
      };
      const retry = () => route(`requests/${original.id}/retry`, {});
      const recoverAsOwner = (expectedAttempt = 1) =>
        recover(
          new Request(
            `${origin}/api/planning/requests/${original.id}/pilot-recovery?workspaceId=${workspaceId}`,
            {
              method: "POST",
              headers: {
                origin,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              },
              body: JSON.stringify({ mode: "status", expectedAttempt }),
            },
          ),
          { params: Promise.resolve({ requestId: original.id }) },
        );
      return {
        send,
        original,
        cancel,
        status,
        history,
        reload,
        usage,
        run,
        retry,
        revoke,
        recoverAsOwner,
        owner: actor.clerkUserId,
      };
    }
    it("saves one controlled answer and captures once across replay and overlapping workers", async () => {
      const transport = controlledGateway();
      const f = await chat();
      expect(await f.usage()).toEqual([{ used: 0, held: 1 }]);
      await Promise.all([f.run(), f.run()]);
      expect(transport.paths).toEqual([
        "/v1/relay/capabilities",
        "/v1/relay/preparations",
        "/v1/relay/requests",
      ]);
      expect(await f.status()).toMatchObject({ state: "succeeded" });
      expect((await (await f.send()).json()).data.request).toEqual(f.original);
      await f.run();
      expect(await f.usage()).toEqual([{ used: 1, held: 0 }]);
      expect(await f.history()).toEqual([
        { role: "user", text: "Draft a campaign introduction" },
        { role: "assistant", text: "Controlled reply" },
      ]);
      const page = await f.reload();
      expect(page.status).toBe(200);
      expect((await page.json()).data.items).toMatchObject([
        { role: "user", text: "Draft a campaign introduction" },
        {
          role: "assistant",
          text: "Controlled reply",
          requestId: f.original.id,
          requestState: "succeeded",
        },
      ]);
      const previous = await f.reload("&beforeSequence=2");
      expect((await previous.json()).data.items).toMatchObject([
        { role: "user", text: "Draft a campaign introduction" },
      ]);
      expect(transport.onExecute).toHaveBeenCalledTimes(1);
    });

    it("holds an unknown dispatch and settles the original once by status lookup without resending", async () => {
      const transport = controlledGateway();
      const f = await chat();
      transport.onExecute.mockRejectedValueOnce(
        new Error("Reply lost after dispatch"),
      );
      await f.run();
      expect(await f.status()).toMatchObject({
        state: "failed",
        errorCode: "OUTCOME_UNKNOWN",
      });
      expect(await f.usage()).toEqual([{ used: 0, held: 1 }]);
      expect(await f.history()).toHaveLength(1);
      expect((await f.retry()).status).toBe(409);
      const [operation] =
        await h.client`select preparation_id from planning_pilot_relay_operations where request_id=${f.original.id}`;
      await Promise.all([f.run(), f.run()]);
      await f.run();
      expect(transport.paths).toEqual([
        "/v1/relay/capabilities",
        "/v1/relay/preparations",
        "/v1/relay/requests",
        `/v1/relay/preparations/${operation?.preparation_id}`,
      ]);
      expect(await f.status()).toMatchObject({
        state: "succeeded",
        errorCode: null,
      });
      expect(await f.usage()).toEqual([{ used: 1, held: 0 }]);
      expect(await f.history()).toEqual([
        { role: "user", text: "Draft a campaign introduction" },
        { role: "assistant", text: "Controlled reply" },
      ]);
    });
    it("captures completed work once without publishing a reply after in-flight cancellation", async () => {
      const transport = controlledGateway();
      const f = await chat();
      let cancelled: number | undefined;
      transport.onExecute.mockImplementationOnce(async () => {
        cancelled = (await f.cancel()).status;
      });
      await f.run();
      expect(cancelled).toBe(202);
      await f.run();
      expect(await f.status()).toMatchObject({
        state: "failed",
        errorCode: "RESULT_UNAVAILABLE",
      });
      expect(await f.usage()).toEqual([{ used: 1, held: 0 }]);
      expect(await f.history()).toEqual([
        { role: "user", text: "Draft a campaign introduction" },
      ]);
      expect(transport.onExecute).toHaveBeenCalledTimes(1);
    });

    it("allows only the current owner to account for a removed member's unknown dispatch and never posts the reply", async () => {
      const transport = controlledGateway();
      const f = await chat(true);
      transport.onExecute.mockRejectedValueOnce(
        new Error("Reply lost after dispatch"),
      );
      await f.run();
      expect(await f.status()).toMatchObject({ errorCode: "OUTCOME_UNKNOWN" });
      await f.revoke();
      expect((await f.recoverAsOwner()).status).toBe(404);
      expect((await f.reload()).status).toBe(404);
      await f.run();
      expect(transport.paths).toHaveLength(3);
      expect(await f.usage()).toEqual([{ used: 0, held: 1 }]);
      runtime.clerkId = f.owner;
      expect((await f.recoverAsOwner(2)).status).toBe(409);
      const result = await f.recoverAsOwner();
      expect(await result.json()).toMatchObject({
        data: { kind: "completion_observed" },
      });
      await f.run();
      expect(await f.usage()).toEqual([{ used: 1, held: 0 }]);
      expect(await f.history()).toHaveLength(1);
      expect(transport.onExecute).toHaveBeenCalledTimes(1);
    });
    it("does not let a removed member's unresolved request starve the next eligible chat with maxJobs=1", async () => {
      const transport = controlledGateway();
      const removed = await chat(true);
      transport.onExecute.mockRejectedValueOnce(
        new Error("Reply lost after dispatch"),
      );
      await removed.run();
      expect(await removed.status()).toMatchObject({
        errorCode: "OUTCOME_UNKNOWN",
      });
      await removed.revoke();
      const next = await chat();
      await next.run();
      expect(await next.status()).toMatchObject({ state: "succeeded" });
      expect(await removed.usage()).toEqual([{ used: 0, held: 1 }]);
      expect(await next.usage()).toEqual([{ used: 1, held: 0 }]);
      expect(transport.paths).toHaveLength(6);
    });
    it("skips a removed member's pending dispatch yet releases it after owner cancellation", async () => {
      const transport = controlledGateway();
      const removed = await chat(true);
      await removed.revoke();
      const next = await chat();
      await next.run();
      expect(await next.status()).toMatchObject({ state: "succeeded" });
      expect(await removed.usage()).toEqual([{ used: 0, held: 1 }]);
      runtime.clerkId = removed.owner;
      expect((await removed.cancel()).status).toBe(202);
      await removed.run();
      expect(await removed.status()).toMatchObject({ state: "cancelled" });
      expect(await removed.usage()).toEqual([{ used: 0, held: 0 }]);
      expect(await removed.history()).toHaveLength(1);
      expect(transport.paths).toEqual([
        "/v1/relay/capabilities",
        "/v1/relay/preparations",
        "/v1/relay/requests",
      ]);
    });
    it("observes member removal behind the workspace lock and closes expired legacy dispatch once without settlement", async () => {
      for (const key of [
        "PLANNING_RELAY_GATEWAY_URL",
        "PLANNING_RELAY_GATEWAY_TOKEN",
        "PLANNING_RELAY_GATEWAY_MODEL",
        "PLANNING_RELAY_MODEL",
      ])
        vi.stubEnv(key, undefined);
      const { workspaceId } = await h.ownerFixture();
      const { id: initiatorId } = await addMember(workspaceId);
      const requestId = randomUUID(),
        lease = randomUUID();

      await h.client`INSERT INTO planning_requests
        (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,lease_token,lease_expires_at,next_attempt_at)
        VALUES (${requestId},${workspaceId},${initiatorId},${initiatorId},'chat','running','{}'::jsonb,${"d".repeat(64)},${lease},
          clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute')`;
      await h.client`INSERT INTO planning_request_attempts
        (workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state,dispatch_marked_at)
        VALUES (${workspaceId},${requestId},1,${lease},'dispatch_possible','synthetic-reservation','reserved',clock_timestamp()-interval '1 minute')`;
      const capability = serviceCapabilityForCli("planning.jobs.run");
      const batch = async () => {
        const { database, authorize, billing, gateway } =
          createPlanningRelayRuntime(capability);
        expect(gateway).toBeNull();
        const billingCalls = [
          vi.spyOn(billing, "reserve"),
          vi.spyOn(billing, "capture"),
          vi.spyOn(billing, "release"),
          vi.spyOn(billing, "retainForReconciliation"),
        ];
        const result = await runRelayBatch({
          store: new PostgresRelayJobStore(database, authorize),
          billing,
          gateway,
          maxJobs: 1,
        });
        for (const call of billingCalls) expect(call).not.toHaveBeenCalled();
        return result;
      };
      let recovery: ReturnType<typeof batch> | undefined;
      await h.client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${initiatorId}`;
        recovery = batch();
        // Require a real blocked backend before committing the membership removal.
        await vi.waitFor(
          async () => {
            const [lock] =
              await tx`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`;
            expect(lock?.waiting).toBe(true);
          },
          { timeout: 2500, interval: 20 },
        );
      });
      expect(await recovery).toMatchObject({
        recovered: 1,
        claimed: 0,
        reconciled: 0,
      });
      expect(await batch()).toMatchObject({
        recovered: 0,
        claimed: 0,
        reconciled: 0,
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        await h.client`SELECT q.state,q.error_code,q.lease_token,q.lease_expires_at,q.attempt,q.provider_operation_id,
          a.phase,a.safe_evidence,a.billing_reservation_id,a.settlement_state,a.remote_operation_id
          FROM planning_requests q JOIN planning_request_attempts a ON a.request_id=q.id WHERE q.id=${requestId}`,
      ).toEqual([
        {
          state: "failed",
          error_code: "OUTCOME_UNKNOWN",
          lease_token: null,
          lease_expires_at: null,
          attempt: 1,
          provider_operation_id: null,
          phase: "unknown",
          safe_evidence: "INITIATOR_REVOKED_EXPIRED",
          billing_reservation_id: "synthetic-reservation",
          settlement_state: "unknown",
          remote_operation_id: null,
        },
      ]);
      expect(
        await h.client`SELECT actor_user_id,actor_kind,action,target_type,metadata FROM identity_audit_events
          WHERE workspace_id=${workspaceId} AND target_id=${requestId}`,
      ).toEqual([
        {
          actor_user_id: initiatorId,
          actor_kind: "user",
          action: "planning.relay_job_changed",
          target_type: "request",
          metadata: { state: "failed", phase: "unknown" },
        },
      ]);
      expect(
        await h.client`SELECT 1 FROM planning_billing_settlement_outbox WHERE request_id=${requestId}
          UNION ALL SELECT 1 FROM planning_messages WHERE request_id=${requestId}
          UNION ALL SELECT 1 FROM planning_suggestion_results WHERE request_id=${requestId}
          UNION ALL SELECT 1 FROM planning_proposals WHERE request_id=${requestId}`,
      ).toEqual([]);
    });
  },
);
