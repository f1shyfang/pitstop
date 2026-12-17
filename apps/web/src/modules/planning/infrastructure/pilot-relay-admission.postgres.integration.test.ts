import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PATCH as patchWorkspacePreferences } from "@/app/api/identity/workspaces/[workspaceId]/preferences/route";
import { GET, PATCH, POST } from "@/app/api/planning/[...segments]/route";
import { POST as runJobs } from "@/app/api/planning/internal/run/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import { grantPilotWorkspaceInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { getPilotSummary } from "@/modules/billing/presentation/pilot-summary";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createPlanningRelayRuntime } from "./relay-runtime";

const runtime = vi.hoisted(() => ({ db: null as AppDb | null, clerkId: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: runtime.clerkId,
    sessionId: "owned-guido-admission",
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!runtime.db)
      throw new Error("Owned Guido admission database required.");
    return runtime.db;
  },
}));

const url = process.env.PLANNING_PILOT_SOURCE_TEST_DATABASE_URL;
const origin = "http://localhost:3107";
const token = "controlled-guido-planning-jobs-token-0123456789";

it.skipIf(!url)(
  "mounts general Guido admission, the final allowance race, and exact replay",
  async () => {
    if (!url) throw new Error("Explicit owned Planning database required.");
    const fixture = await openResearchFixture(url);
    runtime.db = fixture.db;
    try {
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-guido-session-secret-0123456789",
      );
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_URL",
        "https://owned-guido-gateway.invalid",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_MODEL", "controlled-model");
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_TOKEN",
        "controlled-guido-gateway-token-0123456789",
      );
      vi.stubEnv("INTERNAL_JOB_TOKEN", token);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      const remote = vi.fn(async () => {
        throw new Error("Admission must not invoke a gateway.");
      });
      vi.stubGlobal("fetch", remote);
      const userId = randomUUID();
      const workspaceId = randomUUID();
      runtime.clerkId = `owned-guido-admission-${randomUUID()}`;
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${userId},${runtime.clerkId})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Owned Guido admission',${userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${userId})`;
      });
      const actor = await requireActor();
      await fixture.db.transaction(async (tx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(tx, actor);
        const owner = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          "owner",
        );
        const operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          actor,
          workspaceId,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          owner,
          { source: "owner_enrollment", operationId },
          enrollment,
          {
            "storage.bytes": createCreativePilotStorageOpeningCollector(),
          },
        );
      });
      const route = (path: string, body: unknown, key: string = randomUUID()) =>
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
      const threadResponse = await route("threads", {
        title: "Guido allowance",
      });
      expect(threadResponse.status).toBe(200);
      const threadId = (await threadResponse.json()).data.id;
      const send = async (text: string, key: string = randomUUID()) => {
        const response = await route(
          `threads/${threadId}/messages`,
          { text, intent: "general" },
          key,
        );
        expect(response.status).toBe(202);
        return (await response.json()).data.request;
      };
      const legacyKey = randomUUID();
      const legacy = await send("Released integration behavior.", legacyKey);
      expect(legacy.state).toBe("unavailable");
      expect(
        (await getPilotSummary(workspaceId)).summary.meters?.["planning.relay"]
          .mutationBindingReady,
      ).toBe(false);
      await fixture.client`UPDATE planning_idempotency SET expires_at=now()-interval '1 day' WHERE workspace_id=${workspaceId} AND key=${legacyKey}`;
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
      expect((await send("Released integration behavior.", legacyKey)).id).toBe(
        legacy.id,
      );
      expect(
        (await getPilotSummary(workspaceId)).summary.meters?.["planning.relay"]
          .mutationBindingReady,
      ).toBe(true);

      vi.stubEnv("INTERNAL_JOB_SCOPES", "identity.jobs.run");
      const originalKey = randomUUID();
      const original = await send(
        "Keep this request available for retry.",
        originalKey.toUpperCase(),
      );
      expect(original).toMatchObject({
        state: "unavailable",
        error_code: "RUNNER_UNAVAILABLE",
      });
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      const preference = await patchWorkspacePreferences(
        new Request(
          `${origin}/api/identity/workspaces/${workspaceId}/preferences`,
          {
            method: "PATCH",
            headers: {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify({ language: "French", workspaceVersion: 1 }),
          },
        ),
      );
      expect(preference.status).toBe(200);
      const retryKey = randomUUID();
      const retry = () =>
        route(
          `requests/${String(original.id).toUpperCase()}/retry`,
          {},
          retryKey.toUpperCase(),
        );
      const firstRetry = await retry();
      expect(firstRetry.status).toBe(202);
      const firstReceipt = (await firstRetry.json()).data;
      expect(firstReceipt).toMatchObject({
        id: original.id,
        state: "pending",
        attempt: 2,
      });
      const [prepared] =
        await fixture.client`SELECT prompt_text::jsonb AS prompt
        FROM planning_pilot_relay_operations WHERE workspace_id=${workspaceId} AND request_id=${original.id}`;
      expect(prepared.prompt).toMatchObject({
        writingLanguage: {
          source: "workspace",
          language: "French",
          version: 1,
        },
      });
      expect(
        await send("Keep this request available for retry.", originalKey),
      ).toEqual(original);

      const run = () =>
        runJobs(
          new Request(`${origin}/api/planning/internal/run`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ maxJobs: 1 }),
          }),
        );
      // A scheduled dispatch remains deferred, including if the database
      // clock has moved back behind the request's saved due time.
      await fixture.client`UPDATE planning_requests
        SET next_attempt_at=clock_timestamp()+interval '1 hour'
        WHERE workspace_id=${workspaceId} AND id=${original.id}`;
      const early = await run();
      expect(early.status).toBe(200);
      expect((await early.json()).data.pilot).toBeUndefined();
      expect(remote).not.toHaveBeenCalled();

      for (let size = 1; size < 99; size++) {
        const queued = await send(`Plan the next step ${size}.`);
        expect(queued.state).toBe("pending");
      }
      const lastKeys = [randomUUID(), randomUUID()];
      const last = await Promise.all(
        lastKeys.map((key, i) => send(`Final request ${i}.`, key)),
      );
      expect(last.map(({ state }) => state).sort()).toEqual([
        "pending",
        "unavailable",
      ]);
      const rejected = last.find(({ state }) => state === "unavailable");
      expect(rejected.error_code).toBe("PILOT_RATE_LIMITED");
      const usage = () =>
        fixture.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='planning.relay'`;
      expect(await usage()).toEqual([{ used: "0", held: "100" }]);
      const [operations] =
        await fixture.client`SELECT count(*)::int AS count FROM planning_pilot_relay_operations WHERE workspace_id=${workspaceId}`;
      expect(operations.count).toBe(100);
      expect(await send("Final request 0.", lastKeys[0])).toEqual(last[0]);

      vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", undefined);
      expect((await route(`requests/${original.id}/cancel`, {})).status).toBe(
        202,
      );
      const runs = await Promise.all([run(), run()]);
      const counts = await Promise.all(
        runs.map(async (response) => {
          expect(response.status).toBe(200);
          return (await response.json()).data.pilot?.settled ?? 0;
        }),
      );
      expect(counts.reduce((total, count) => total + count, 0)).toBe(1);
      const status = await GET(
        new Request(
          `${origin}/api/planning/requests/${original.id}?workspaceId=${workspaceId}`,
        ),
      );
      expect((await status.json()).data.state).toBe("cancelled");
      expect(await usage()).toEqual([{ used: "0", held: "99" }]);
      expect((await (await retry()).json()).data).toEqual(firstReceipt);
      expect(remote).not.toHaveBeenCalled();
    } finally {
      runtime.db = null;
      await fixture.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  },
  120_000,
);

it.skipIf(!url)(
  "preserves UUID-only history on upgrade and keeps exact media out of every text execution",
  async () => {
    if (!url) throw new Error("Explicit owned Planning database required.");
    const fixture = await openResearchFixture(url, 46);
    const { client } = fixture;
    runtime.db = fixture.db;
    try {
      const { workspaceId, actor } = await fixture.ownerFixture();
      const other = await fixture.ownerFixture();
      runtime.clerkId = actor.clerkUserId;
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-guido-session-secret-0123456789",
      );
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_URL",
        "https://owned-guido-gateway.invalid",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_MODEL", "controlled-model");
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_TOKEN",
        "controlled-guido-gateway-token-0123456789",
      );
      vi.stubEnv("INTERNAL_JOB_TOKEN", token);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
      const remote = vi.fn(async () => {
        throw Error("No external calls allowed.");
      });
      vi.stubGlobal("fetch", remote);
      const endpoint = (path: string) =>
        `${origin}/api/planning/${path}?workspaceId=${workspaceId}`;
      const route = (path: string, body: unknown, key: string = randomUUID()) =>
        POST(
          new Request(endpoint(path), {
            method: "POST",
            headers: {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify(body),
          }),
        );
      const create = await route("threads", {
        title: "Versioned workspace media",
      });
      expect(create.status, await create.clone().text()).toBe(200);
      const threadId = (await create.json()).data.id;
      const messages = `threads/${threadId}/messages`;
      const id = randomUUID(),
        foreign = randomUUID();
      for (const [mediaId, workspace, author] of [
        [id, workspaceId, actor.userId],
        [foreign, other.workspaceId, other.actor.userId],
      ]) {
        await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,status,upload_state,quota_state,expires_at,version,width,height)
      VALUES(${mediaId},${workspace},${author},${`private-media/${mediaId}`},'private-object','library',128,128,'image/png',repeat('a',64),'ready','complete','committed',now(),3,40,80)`;
      }
      const legacyId = randomUUID(),
        legacyRequest = randomUUID();
      await client`INSERT INTO planning_requests(id,workspace_id,created_by,actor_id,kind,thread_id,state,input,input_hash)
      VALUES(${legacyRequest},${workspaceId},${actor.userId},${actor.userId},'chat',${threadId},'pending',jsonb_build_object('intent','general','messageId',${legacyId}::text),repeat('c',64))`;
      await client`INSERT INTO planning_messages(id,workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
      VALUES(${legacyId},${workspaceId},${threadId},1,'user','Legacy private attachment','general',${legacyRequest},${actor.userId})`;
      await client`INSERT INTO planning_message_media(workspace_id,message_id,media_id,position)
      VALUES(${workspaceId},${legacyId},${id},0)`;
      await client`UPDATE planning_threads SET next_sequence=2 WHERE id=${threadId}`;
      await fixture.upgrade();
      const dispatch = createPlanningRelayRuntime(
        serviceCapabilityForCli("planning.jobs.run"),
      );
      expect(await dispatch.database.listCandidates(20)).toHaveLength(0);
      const legacyPage = await GET(new Request(endpoint(messages)));
      expect(legacyPage.status).toBe(200);
      expect((await legacyPage.json()).data.items[0].media).toEqual([
        { id, version: null, status: "unavailable" },
      ]);
      await expect(
        client`UPDATE planning_message_media SET media_version=3 WHERE message_id=${legacyId}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(client`INSERT INTO planning_message_media(workspace_id,message_id,media_id,position)
      VALUES(${workspaceId},${legacyId},${randomUUID()},1)`).rejects.toMatchObject(
        { code: "23514" },
      );
      const allowance = () =>
        client`SELECT meter,held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} ORDER BY meter`;
      const before = await allowance();
      const ref = { id, version: 3 };
      const body = {
        intent: "general",
        text: "Follow private attachment",
        mediaRefs: [ref],
      };
      const key = randomUUID();
      const denied = await route(
        messages,
        { ...body, mediaRefs: [ref, { id: foreign, version: 3 }] },
        key,
      );
      expect(denied.status, await denied.clone().text()).toBe(409);
      expect(await denied.text()).not.toContain(foreign);
      const results = await Promise.all([
        route(messages, body, key),
        route(messages, body, key),
      ]);
      for (const response of results)
        expect(response.status, await response.clone().text()).toBe(202);
      const rows = await Promise.all(
        results.map(async (response) => (await response.json()).data),
      );
      expect(rows.map((row) => row.changed).sort()).toEqual([false, true]);
      const saved = rows[0];
      expect(saved.request).toMatchObject({
        state: "unavailable",
        error_code: "MEDIA_CONTEXT_UNAVAILABLE",
      });
      expect(rows[1].request.id).toBe(saved.request.id);
      expect(rows[1].message.id).toBe(saved.message.id);
      expect(
        (await route(messages, { ...body, text: "Revised attachment" }, key))
          .status,
      ).toBe(409);
      expect(
        (await route(messages, { text: body.text, intent: body.intent }, key))
          .status,
      ).toBe(409);
      const status = await GET(
        new Request(endpoint(`requests/${saved.request.id}`)),
      );
      expect(status.status, await status.clone().text()).toBe(200);
      expect((await status.json()).data).toMatchObject({
        state: "unavailable",
        canRetry: false,
        canCancel: false,
        attempts: [],
      });
      for (const action of ["retry", "cancel"]) {
        const blocked = await route(
          `requests/${saved.request.id}/${action}`,
          {},
        );
        expect(blocked.status, await blocked.clone().text()).toBe(409);
      }
      expect(
        await client`SELECT pilot_protocol,pilot_operation_id,pilot_request_digest,pilot_request_key FROM planning_requests WHERE id=${saved.request.id}`,
      ).toEqual([
        {
          pilot_protocol: null,
          pilot_operation_id: null,
          pilot_request_key: null,
          pilot_request_digest: null,
        },
      ]);
      expect(
        await client`SELECT id FROM planning_pilot_relay_operations WHERE workspace_id=${workspaceId}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT id FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.message.created'`,
      ).toHaveLength(1);
      expect(
        await client`SELECT next_sequence::int FROM planning_threads WHERE id=${threadId}`,
      ).toEqual([{ next_sequence: 3 }]);
      await expect(
        client`UPDATE planning_message_media SET position=2 WHERE message_id=${saved.message.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        client`UPDATE planning_message_media SET media_version=null WHERE message_id=${saved.message.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(client`INSERT INTO planning_message_media(workspace_id,message_id,media_id,media_version,position)
      VALUES(${workspaceId},${saved.message.id},${foreign},3,1)`).rejects.toMatchObject(
        { code: "23514" },
      );
      expect(await allowance()).toEqual(before);
      const funded = await route(messages, {
        text: "Use only text",
        intent: "general",
      });
      expect(funded.status, await funded.clone().text()).toBe(202);
      const fundedData = (await funded.json()).data;
      expect(fundedData.request.state).toBe("pending");
      const [original] =
        await client`SELECT prompt_text,history_message_ids FROM planning_pilot_relay_operations WHERE request_id=${fundedData.request.id}`;
      expect(original.history_message_ids).toEqual([]);
      expect(original.prompt_text).not.toMatch(/private attachment/i);
      await client`DELETE FROM creative_media WHERE workspace_id=${workspaceId} AND id=${id}`;
      const replay = await route(messages, body, key);
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toMatchObject({
        changed: false,
        message: {
          id: saved.message.id,
          media: [{ ...ref, status: "unavailable" }],
        },
      });
      runtime.clerkId = other.actor.clerkUserId;
      expect([403, 404]).toContain((await route(messages, body, key)).status);
      expect([403, 404]).toContain(
        (await GET(new Request(endpoint(messages)))).status,
      );
      expect(remote).not.toHaveBeenCalled();
    } finally {
      runtime.db = null;
      await fixture.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  },
  120000,
);

it.skipIf(!url)(
  "walks workspace conversations across microseconds and replays the exact saved send",
  async () => {
    if (!url) throw Error("Explicit owned Planning database required.");
    const fixture = await openResearchFixture(url);
    runtime.db = fixture.db;
    try {
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-planning-cursor-01234567890123456789",
      );
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      const remote = vi.fn(async () => {
        throw Error("No remote operation expected.");
      });
      vi.stubGlobal("fetch", remote);
      const actor = randomUUID();
      const workspace = randomUUID();
      const other = randomUUID();
      runtime.clerkId = `conversation-owner-${randomUUID()}`;
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actor},${runtime.clerkId})`;
        for (const id of [workspace, other]) {
          await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${id},'Conversation workspace',${actor})`;
          await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${id},${actor})`;
        }
      });
      const read = (path: string, ws = workspace) =>
        GET(
          new Request(
            `${origin}/api/planning/${path}${path.includes("?") ? "&" : "?"}workspaceId=${ws}`,
          ),
        );
      const write = (
        path: string,
        body: unknown,
        key = randomUUID(),
        method: "POST" | "PATCH" = "POST",
      ) =>
        (method === "PATCH" ? PATCH : POST)(
          new Request(
            `${origin}/api/planning/${path}?workspaceId=${workspace}`,
            {
              method,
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
      const createKey = randomUUID();
      const create = () => write("threads", { title: "New chat" }, createKey);
      const created = await create();
      expect(created.status).toBe(200);
      const first = (await created.json()).data;
      expect(first).toMatchObject({
        workspace_id: workspace,
        version: 1,
        title: "New chat",
        changed: true,
      });
      expect((await (await create()).json()).data).toEqual({
        ...first,
        changed: false,
      });
      const path = `threads/${first.id}/messages`;
      const key = randomUUID();
      const body = { text: "What should we test?", intent: "campaign" };
      const send = await write(path, body, key);
      expect(send.status).toBe(202);
      const result = (await send.json()).data;
      expect(result).toMatchObject({
        changed: true,
        message: {
          ...body,
          workspace_id: workspace,
          thread_id: first.id,
          role: "user",
          request_id: result.request.id,
        },
        request: { state: "unavailable" },
      });
      const replay = await write(path, body, key);
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toMatchObject({
        changed: false,
        message: {
          ...body,
          id: result.message.id,
          workspace_id: workspace,
          thread_id: first.id,
          role: "user",
          request_id: result.request.id,
        },
        request: { id: result.request.id },
      });
      expect(
        (await write(path, { ...body, intent: "image" }, key)).status,
      ).toBe(409);
      expect(
        (await write(path, { ...body, text: "😀".repeat(4096) })).status,
      ).toBe(413);
      const history = await read(path);
      expect((await history.json()).data.items).toMatchObject([
        { ...body, id: result.message.id, requestId: result.request.id },
      ]);
      expect((await read(path, other)).status).toBe(404);
      const lookup = await read(`threads/${first.id}`);
      const { version } = (await lookup.json()).data;
      const rename = (title: string, command = randomUUID()) =>
        write(
          `threads/${first.id}`,
          { title, expectedVersion: version },
          command,
          "PATCH",
        );
      const renameKey = randomUUID();
      const saved = await rename("One saved question", renameKey);
      expect(saved.status).toBe(200);
      const renamed = (await saved.json()).data;
      expect(renamed).toMatchObject({
        id: first.id,
        title: "One saved question",
        version: version + 1,
      });
      expect(
        (await (await rename("One saved question", renameKey)).json()).data,
      ).toEqual(renamed);
      expect((await rename("Obsolete edit")).status).toBe(409);
      const ids = [first.id as string];
      for (let i = 1; i < 6; i++) {
        const response = await write("threads", { title: `Question ${i}` });
        expect(response.status).toBe(200);
        ids.push((await response.json()).data.id);
      }
      for (const [i, thread] of ids.entries()) {
        const microseconds = [895, 893, 893, 892, 821, 811][i];
        await fixture.client`UPDATE planning_threads SET created_at='2026-10-10T11:30:00.500Z'::timestamptz+
          ${microseconds}::int * interval '1 microsecond'
          WHERE workspace_id=${workspace} AND id=${thread}`;
      }
      const ordered = [
        ids[0],
        ...ids.slice(1, 3).sort().reverse(),
        ...ids.slice(3),
      ];
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 3; i++) {
        const link: string =
          "threads?pageSize=2" +
          (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
        const response = await read(link);
        expect(response.status).toBe(200);
        const page = (await response.json()).data;
        if (i === 0) {
          expect(page.items[0].title).toBe("One saved question");
          expect(page.items[0]).not.toHaveProperty("cursorCreatedAt");
          expect(new Date(page.items[0].createdAt).toISOString()).toBe(
            "2026-10-10T11:30:00.500Z",
          );
          const boundary = JSON.parse(
            Buffer.from(page.nextCursor.split(".")[0], "base64url").toString(
              "utf8",
            ),
          );
          expect(boundary.createdAt).toBe("2026-10-10T11:30:00.500893Z");
        }
        const batch = page.items.map((row: { id: string }) => row.id);
        expect(batch).toEqual(ordered.slice(i * 2, i * 2 + 2));
        seen.push(...batch);
        cursor = page.nextCursor;
        if (i < 2) {
          expect(cursor).toBeTruthy();
          expect(
            (
              await read(
                `threads?pageSize=2&cursor=${encodeURIComponent(String(cursor))}`,
                other,
              )
            ).status,
          ).toBe(422);
        }
      }
      expect(cursor).toBeNull();
      expect(seen).toEqual(ordered);
      const member = randomUUID();
      runtime.clerkId = `conversation-member-${randomUUID()}`;
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${member},${runtime.clerkId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspace},${member})`;
      });
      expect((await read(path)).status).toBe(200);
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspace} AND user_id=${member}`;
      expect([403, 404]).toContain((await read(path)).status);
      expect(remote).not.toHaveBeenCalled();
    } finally {
      runtime.db = null;
      await fixture.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  },
  120_000,
);
