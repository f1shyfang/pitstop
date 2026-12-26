import { randomUUID } from "node:crypto";
import { auth } from "@clerk/nextjs/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/lib/db";
import type { BrandDatabase } from "../infrastructure/drizzle-brand-repository";
import {
  BrandRefreshJobs,
  hashRefreshCommand,
} from "../infrastructure/refresh-jobs";

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));

const databaseUrl = process.env.TEST_DATABASE_URL;
const routeSuite = databaseUrl ? describe : describe.skip;

routeSuite(
  "Brand bound API routes with shared Identity authorization and AppTx",
  () => {
    const originalEnv = {
      databaseUrl: process.env.DATABASE_URL,
      appOrigin: process.env.APP_ORIGIN,
      internalJobToken: process.env.INTERNAL_JOB_TOKEN,
      internalJobScopes: process.env.INTERNAL_JOB_SCOPES,
      refreshScheduleConfigured: process.env.BRAND_REFRESH_SCHEDULE_CONFIGURED,
    };
    const creativeProviderEnvNames = [
      "CREATIVE_MEDIA_S3_BUCKET",
      "CREATIVE_MEDIA_S3_ENDPOINT",
      "CREATIVE_MEDIA_SESSION_SECRET",
      "AWS_REGION",
      "AWS_DEFAULT_REGION",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
    ];
    const originalCreativeProviderEnv = new Map(
      creativeProviderEnvNames.map((name) => [name, process.env[name]]),
    );
    const schemaName = `brand_route_${randomUUID().replace(/-/gu, "")}`;
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const clerkUserId = `brand-route-${randomUUID()}`;
    let refreshJobId = "";
    const client = databaseUrl
      ? postgres(databaseUrl, {
          max: 1,
          prepare: false,
          connection: { options: `-c search_path=${schemaName},public` },
        })
      : null;

    async function createWorkspace(
      id: string,
      ownerUserId = actorId,
      name = `Brand route test ${id}`,
    ) {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      if (ownerUserId !== actorId)
        await client`INSERT INTO users (id, email) VALUES (${ownerUserId}::uuid, ${`${ownerUserId}@brand-route.test`})`;
      await client.begin(async (transaction) => {
        await transaction`INSERT INTO identity_workspaces (id, name, owner_user_id) VALUES (${id}::uuid, ${name}, ${ownerUserId}::uuid)`;
        await transaction`INSERT INTO identity_memberships (workspace_id, user_id) VALUES (${id}::uuid, ${ownerUserId}::uuid)`;
      });
    }

    beforeAll(async () => {
      if (!client) return;
      await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
      await client.unsafe(`SET search_path TO "${schemaName}", public`);
      const migrationNames = [
        "0000_create_users.sql",
        "0001_sudden_salo.sql",
        "0002_identity_foundation.sql",
        "0003_brand.sql",
        "0005_planning.sql",
        "0006_creative.sql",
        "0013_brand_demo_refresh_admission.sql",
      ];
      const applyMigration = async (name: string) => {
        const migration = await (await import("node:fs/promises")).readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        // The canonical Identity migration qualifies its FK targets as public.
        // Rebind only those schema-qualified targets into this isolated test
        // schema; all migration DDL and constraints otherwise remain intact.
        await client.unsafe(
          migration.replaceAll('"public".', `"${schemaName}".`),
        );
      };
      for (const name of migrationNames.slice(0, 3)) await applyMigration(name);
      await client`INSERT INTO users (id, clerk_user_id) VALUES (${actorId}::uuid, ${clerkUserId})`;
      await createWorkspace(workspaceId);
      for (const name of migrationNames.slice(3)) await applyMigration(name);

      for (const name of creativeProviderEnvNames) delete process.env[name];

      const scopedUrl = new URL(databaseUrl!);
      scopedUrl.searchParams.set(
        "options",
        `-c search_path=${schemaName},public`,
      );
      process.env.DATABASE_URL = scopedUrl.toString();
      process.env.APP_ORIGIN = "https://brand.test";
      process.env.BRAND_REFRESH_SCHEDULE_CONFIGURED = "true";
      process.env.INTERNAL_JOB_TOKEN =
        "brand-test-internal-token-value-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "brand.jobs.run";
      vi.mocked(auth).mockResolvedValue({
        userId: clerkUserId,
        sessionId: "brand-route-session",
      } as never);
    });

    afterAll(async () => {
      await closeDb();
      const runtime = await import("./runtime");
      runtime.resetBrandCompositionForTests();
      if (client) {
        await client.unsafe("SET search_path TO public");
        await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
        await client.end();
      }
      if (originalEnv.databaseUrl === undefined)
        delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalEnv.databaseUrl;
      if (originalEnv.appOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = originalEnv.appOrigin;
      if (originalEnv.internalJobToken === undefined)
        delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = originalEnv.internalJobToken;
      if (originalEnv.internalJobScopes === undefined)
        delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = originalEnv.internalJobScopes;
      if (originalEnv.refreshScheduleConfigured === undefined)
        delete process.env.BRAND_REFRESH_SCHEDULE_CONFIGURED;
      else
        process.env.BRAND_REFRESH_SCHEDULE_CONFIGURED =
          originalEnv.refreshScheduleConfigured;
      for (const [name, value] of originalCreativeProviderEnv) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    it("returns unavailable before enqueue when the authenticated runner is not configured", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      delete process.env.INTERNAL_JOB_TOKEN;
      delete process.env.INTERNAL_JOB_SCOPES;
      const unconfiguredWorkspace = randomUUID();
      await createWorkspace(unconfiguredWorkspace);
      const { POST } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const response = await POST(
        new Request(
          `https://brand.test/api/brand/${unconfiguredWorkspace}/refresh`,
          {
            method: "POST",
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": randomUUID(),
            },
            body: JSON.stringify({ expectedRevision: 0 }),
          },
        ),
        { params: Promise.resolve({ workspaceId: unconfiguredWorkspace }) },
      );
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(
        await client`SELECT id FROM brand_refresh_jobs WHERE workspace_id = ${unconfiguredWorkspace}::uuid`,
      ).toHaveLength(0);
      process.env.INTERNAL_JOB_TOKEN =
        "brand-test-internal-token-value-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "brand.jobs.run";
      const runtime = await import("./runtime");
      runtime.resetBrandCompositionForTests();
    });

    it("replays a matching receipt before active-job admission and returns scoped conflicts", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const workspace = randomUUID();
      await createWorkspace(workspace);
      const { PATCH: patchProfile } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: enqueue } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const profileResponse = await patchProfile(
        new Request(`https://brand.test/api/brand/${workspace}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 0,
            patch: { website: "https://example.com" },
          }),
        }),
        { params: Promise.resolve({ workspaceId: workspace }) },
      );
      expect(profileResponse.status).toBe(200);
      const key = randomUUID();
      const request = (idempotencyKey: string) =>
        new Request(`https://brand.test/api/brand/${workspace}/refresh`, {
          method: "POST",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({ expectedRevision: 1 }),
        });
      const first = await enqueue(request(key), {
        params: Promise.resolve({ workspaceId: workspace }),
      });
      expect(first.status).toBe(202);
      expect(first.headers.get("Cache-Control")).toBe("private, no-store");
      expect(first.headers.get("Vary")).toBe("Cookie");
      const firstData = (await first.json()).data;
      const beforeReplay =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspace}::uuid AND action = 'brand.refresh.queued'`;
      const replay = await enqueue(request(key), {
        params: Promise.resolve({ workspaceId: workspace }),
      });
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toEqual({
        ...firstData,
        replayed: true,
      });
      const afterReplay =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspace}::uuid AND action = 'brand.refresh.queued'`;
      expect(afterReplay[0]?.count).toBe(beforeReplay[0]?.count);

      const conflict = await enqueue(request(randomUUID()), {
        params: Promise.resolve({ workspaceId: workspace }),
      });
      expect(conflict.status).toBe(409);
      const conflictBody = await conflict.json();
      expect(conflictBody.error).toMatchObject({
        code: "CONFLICT",
        fields: { existingJobId: firstData.jobId },
      });
      const receipts =
        await client`SELECT count(*)::int AS count FROM brand_command_receipts WHERE workspace_id = ${workspace}::uuid`;
      const refreshReceipts =
        await client`SELECT count(*)::int AS count FROM brand_command_receipts WHERE workspace_id = ${workspace}::uuid AND operation = 'refresh.create'`;
      const queuedAudits =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspace}::uuid AND action = 'brand.refresh.queued'`;
      expect(receipts[0]?.count).toBe(2);
      expect(refreshReceipts[0]?.count).toBe(1);
      expect(queuedAudits[0]?.count).toBe(beforeReplay[0]?.count);
    });

    it("serializes concurrent refresh POSTs for matching and fresh keys", async () => {
      if (!client || !databaseUrl)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const { PATCH: patchProfile } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: enqueue } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const locker = postgres(databaseUrl, {
        max: 1,
        prepare: false,
        connection: { options: `-c search_path=${schemaName},public` },
      });
      const prepareWorkspace = async (workspace: string) => {
        await createWorkspace(workspace);
        const response = await patchProfile(
          new Request(`https://brand.test/api/brand/${workspace}/profile`, {
            method: "PATCH",
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": randomUUID(),
            },
            body: JSON.stringify({
              expectedRevision: 0,
              patch: { website: "https://example.com" },
            }),
          }),
          { params: Promise.resolve({ workspaceId: workspace }) },
        );
        expect(response.status).toBe(200);
      };
      const request = (workspace: string, key: string) =>
        new Request(`https://brand.test/api/brand/${workspace}/refresh`, {
          method: "POST",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ expectedRevision: 1 }),
        });
      const waitForBlockedRequest = async (blockerPid: number) => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const activity = await client!`
            SELECT pid::int AS pid, pg_blocking_pids(pid) AS blockers
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock'
          `;
          const reached = new Set([blockerPid]);
          const blockedAppPids = new Set<number>();
          let expanded = true;
          while (expanded) {
            expanded = false;
            for (const row of activity) {
              const pid = row.pid as number;
              const blockers = row.blockers as number[];
              if (
                !blockedAppPids.has(pid) &&
                blockers.some((blocker) => reached.has(blocker))
              ) {
                blockedAppPids.add(pid);
                reached.add(pid);
                expanded = true;
              }
            }
          }
          if (blockedAppPids.size >= 2) return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      };
      const race = async (
        workspace: string,
        keys: [string, string],
      ): Promise<{ observedLock: boolean; responses: Response[] }> => {
        await locker.unsafe("BEGIN");
        const [{ pid: blockerPid }] = await locker`
          SELECT pg_backend_pid()::int AS pid
        `;
        await locker`
          SELECT id FROM identity_workspaces WHERE id = ${workspace}::uuid FOR UPDATE
        `;
        const pending = keys.map((key) =>
          enqueue(request(workspace, key), {
            params: Promise.resolve({ workspaceId: workspace }),
          }),
        );
        let observedLock = false;
        let observationError: unknown;
        try {
          observedLock = await waitForBlockedRequest(blockerPid);
        } catch (error) {
          observationError = error;
        } finally {
          await locker.unsafe("ROLLBACK");
        }
        const responses = await Promise.all(pending);
        if (observationError) throw observationError;
        return { observedLock, responses };
      };
      const counts = async (workspace: string) => {
        const [jobs] = await client!`
          SELECT count(*)::int AS count FROM brand_refresh_jobs
          WHERE workspace_id = ${workspace}::uuid
        `;
        const [receipts] = await client!`
          SELECT count(*)::int AS count FROM brand_command_receipts
          WHERE workspace_id = ${workspace}::uuid AND operation = 'refresh.create'
        `;
        const [audits] = await client!`
          SELECT count(*)::int AS count FROM identity_audit_events
          WHERE workspace_id = ${workspace}::uuid AND action = 'brand.refresh.queued'
        `;
        return {
          jobs: jobs?.count,
          receipts: receipts?.count,
          audits: audits?.count,
        };
      };

      const log = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        const sameKeyWorkspace = randomUUID();
        await prepareWorkspace(sameKeyWorkspace);
        const sameKey = randomUUID();
        const sameKeyRace = await race(sameKeyWorkspace, [sameKey, sameKey]);
        expect(sameKeyRace.observedLock).toBe(true);
        expect(
          sameKeyRace.responses.map((response) => response.status),
        ).toEqual([202, 202]);
        const sameKeyData = await Promise.all(
          sameKeyRace.responses.map(
            async (response) => (await response.json()).data,
          ),
        );
        expect(sameKeyData.filter((data) => data.replayed)).toHaveLength(1);
        expect(sameKeyData.filter((data) => !data.replayed)).toHaveLength(1);
        expect(sameKeyData[0].jobId).toBe(sameKeyData[1].jobId);
        const events = log.mock.calls.map(([line]) => JSON.parse(line));
        for (const [index, response] of sameKeyRace.responses.entries()) {
          expect(events).toContainEqual(
            expect.objectContaining({
              event: "request",
              operation: "refresh.queued",
              requestId: response.headers.get("x-request-id"),
              outcome: sameKeyData[index].replayed ? "replayed" : "committed",
              status: response.status,
            }),
          );
        }
        expect(await counts(sameKeyWorkspace)).toEqual({
          jobs: 1,
          receipts: 1,
          audits: 1,
        });

        const { DELETE: dismiss } = await import(
          "@/app/api/brand/[workspaceId]/refresh/[jobId]/route"
        );
        const dismissed = await dismiss(
          new Request(
            `https://brand.test/api/brand/${sameKeyWorkspace}/refresh/${sameKeyData[0].jobId}`,
            {
              method: "DELETE",
              headers: {
                origin: "https://brand.test",
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
                "Idempotency-Key": randomUUID(),
              },
              body: JSON.stringify({ expectedRevision: 1, jobRevision: 1 }),
            },
          ),
          {
            params: Promise.resolve({
              workspaceId: sameKeyWorkspace,
              jobId: sameKeyData[0].jobId,
            }),
          },
        );
        expect(dismissed.status).toBe(200);
        const [profile] = await client`
          SELECT id FROM brand_profiles WHERE workspace_id = ${sameKeyWorkspace}::uuid
        `;
        await client`
          INSERT INTO brand_refresh_jobs (
            workspace_id, profile_id, initiated_by, website_snapshot,
            base_knowledge_revision, status, attempt_count, created_at, updated_at
          )
          SELECT ${sameKeyWorkspace}::uuid, ${profile!.id}::uuid,
                 ${actorId}::uuid, 'https://example.com', 1, 'failed', 1,
                 now(), now()
          FROM generate_series(1, 9)
        `;
        const beforeThrottledReplay = await counts(sameKeyWorkspace);
        const throttledReplay = await enqueue(
          request(sameKeyWorkspace, sameKey),
          {
            params: Promise.resolve({ workspaceId: sameKeyWorkspace }),
          },
        );
        expect(throttledReplay.status).toBe(202);
        expect((await throttledReplay.json()).data).toMatchObject({
          jobId: sameKeyData[0].jobId,
          replayed: true,
          status: "queued",
        });
        expect(beforeThrottledReplay).toEqual({
          jobs: 10,
          receipts: 1,
          audits: 1,
        });
        expect(await counts(sameKeyWorkspace)).toEqual(beforeThrottledReplay);

        const freshKeyWorkspace = randomUUID();
        await prepareWorkspace(freshKeyWorkspace);
        const freshKeyRace = await race(freshKeyWorkspace, [
          randomUUID(),
          randomUUID(),
        ]);
        expect(freshKeyRace.observedLock).toBe(true);
        expect(
          freshKeyRace.responses.map((response) => response.status).sort(),
        ).toEqual([202, 409]);
        const freshBodies = await Promise.all(
          freshKeyRace.responses.map((response) => response.json()),
        );
        const created = freshBodies.find((body) => body.data?.jobId)?.data;
        const conflict = freshBodies.find((body) => body.error)?.error;
        expect(created?.replayed).toBe(false);
        expect(conflict).toMatchObject({
          code: "CONFLICT",
          fields: { existingJobId: created?.jobId },
        });
        expect(await counts(freshKeyWorkspace)).toEqual({
          jobs: 1,
          receipts: 1,
          audits: 1,
        });
      } finally {
        log.mockRestore();
        await locker.end();
      }
    });

    it("commits stale-queue cleanup before a rate limit without adding a receipt", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const workspace = randomUUID();
      await createWorkspace(workspace);
      const { PATCH: patchProfile } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: enqueue } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const profileResponse = await patchProfile(
        new Request(`https://brand.test/api/brand/${workspace}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 0,
            patch: { website: "https://example.com" },
          }),
        }),
        { params: Promise.resolve({ workspaceId: workspace }) },
      );
      expect(profileResponse.status).toBe(200);
      const profile =
        await client`SELECT id FROM brand_profiles WHERE workspace_id = ${workspace}::uuid`;
      const staleJobId = randomUUID();
      await client`INSERT INTO brand_refresh_jobs (id, workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, status, attempt_count, created_at, updated_at) VALUES (${staleJobId}::uuid, ${workspace}::uuid, ${profile[0]!.id}::uuid, ${actorId}::uuid, 'https://example.com', 1, 'queued', 0, now() - interval '61 minutes', now() - interval '61 minutes')`;
      await client`INSERT INTO brand_refresh_jobs (workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, status, attempt_count, created_at, updated_at) SELECT ${workspace}::uuid, ${profile[0]!.id}::uuid, ${actorId}::uuid, 'https://example.com', 1, 'failed', 1, now() - interval '2 minutes', now() - interval '2 minutes' FROM generate_series(1, 10)`;
      const key = randomUUID();
      const response = await enqueue(
        new Request(`https://brand.test/api/brand/${workspace}/refresh`, {
          method: "POST",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ expectedRevision: 1 }),
        }),
        { params: Promise.resolve({ workspaceId: workspace }) },
      );
      expect(response.status).toBe(429);
      const retryAfter = response.headers.get("Retry-After");
      expect(Number(retryAfter)).toBeGreaterThan(0);
      const rateError = (await response.json()).error;
      expect(rateError).toMatchObject({
        code: "RATE_LIMITED",
        fields: { retryAfterSeconds: retryAfter },
      });
      expect(rateError.fields.retryAfterSeconds).toMatch(/^[1-9]\d*$/u);
      const cleaned =
        await client`SELECT status, job_revision, claim_token, lease_expires_at, error_code FROM brand_refresh_jobs WHERE id = ${staleJobId}::uuid`;
      expect(cleaned[0]).toMatchObject({
        status: "failed",
        job_revision: 2,
        claim_token: null,
        lease_expires_at: null,
        error_code: "QUEUE_EXPIRED",
      });
      const receipts =
        await client`SELECT count(*)::int AS count FROM brand_command_receipts WHERE workspace_id = ${workspace}::uuid AND idempotency_key = ${key}::uuid`;
      expect(receipts[0]?.count).toBe(0);
      const audits =
        await client`SELECT action, actor_user_id, metadata FROM identity_audit_events WHERE workspace_id = ${workspace}::uuid AND action IN ('brand.refresh.queued', 'brand.refresh.admission_cleanup')`;
      expect(audits).toEqual([
        expect.objectContaining({
          action: "brand.refresh.admission_cleanup",
          actor_user_id: actorId,
          metadata: { reason: "queue_expired" },
        }),
      ]);
    });

    it("uses the real Identity actor/workspace lock and supplied AppTx for write and read routes", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const { PATCH } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { GET } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: addRule } = await import(
        "@/app/api/brand/[workspaceId]/rules/route"
      );
      const { POST: createProduct } = await import(
        "@/app/api/brand/[workspaceId]/products/route"
      );
      const { PUT: putPromotion } = await import(
        "@/app/api/brand/[workspaceId]/promotion/route"
      );
      const { POST: refresh } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const { GET: getRefresh } = await import(
        "@/app/api/brand/[workspaceId]/refresh/[jobId]/route"
      );
      const { GET: getContext } = await import(
        "@/app/api/brand/[workspaceId]/context/route"
      );
      const profileKey = randomUUID();
      const send = (path: string, method: string, body: unknown) =>
        new Request(`https://brand.test/api/brand/${workspaceId}/${path}`, {
          method,
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify(body),
        });
      const write = await PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": profileKey,
          },
          body: JSON.stringify({
            expectedRevision: 0,
            patch: { name: "Bound route", website: "https://example.com" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(write.status).toBe(200);
      expect((await write.json()).data.profile.fields.name.value).toBe(
        "Bound route",
      );
      const profileAudit =
        await client`SELECT action, metadata FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      expect(profileAudit).toEqual([
        { action: "brand.profile.updated", metadata: {} },
      ]);
      const replayedWrite = await PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": profileKey,
          },
          body: JSON.stringify({
            expectedRevision: 0,
            patch: { name: "Bound route", website: "https://example.com" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(replayedWrite.status).toBe(200);
      expect((await replayedWrite.json()).data.replayed).toBe(true);
      expect(
        await client`SELECT id FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`,
      ).toHaveLength(1);

      const read = await GET(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(read.status).toBe(200);
      expect((await read.json()).data.fields.name.value).toBe("Bound route");
      const context = await getContext(
        new Request(`https://brand.test/api/brand/${workspaceId}/context`),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(context.status).toBe(200);
      expect((await context.json()).data).toMatchObject({
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        mediaAvailable: true,
      });

      const rule = await addRule(
        send("rules", "POST", {
          expectedRevision: 1,
          kind: "do",
          text: "Keep it clear",
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(rule.status).toBe(200);
      expect((await rule.json()).data.profile.rules).toHaveLength(1);
      const product = await createProduct(
        send("products", "POST", { expectedRevision: 2, name: "Widget" }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(product.status).toBe(200);
      expect((await product.json()).data.result.name).toBe("Widget");
      const promotion = await putPromotion(
        send("promotion", "PUT", {
          expectedRevision: 3,
          text: "Seasonal offer",
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(promotion.status).toBe(200);
      const queued = await refresh(
        send("refresh", "POST", { expectedRevision: 4 }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(queued.status).toBe(202);
      refreshJobId = (await queued.json()).data.jobId as string;
      const jobId = refreshJobId;
      const job = await getRefresh(
        new Request(
          `https://brand.test/api/brand/${workspaceId}/refresh/${jobId}`,
        ),
        { params: Promise.resolve({ workspaceId, jobId }) },
      );
      expect(job.status).toBe(200);
      expect((await job.json()).data.status).toBe("queued");
    });

    it("binds real Creative readiness for photos and pronunciation without storage credentials", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const creativeWorkspaceId = randomUUID();
      const foreignWorkspaceId = randomUUID();
      const productImageId = randomUUID();
      const productDemoId = randomUUID();
      const replacementDemoId = randomUUID();
      const foreignImageId = randomUUID();
      const revokedImageId = randomUUID();
      const audioId = randomUUID();
      await createWorkspace(creativeWorkspaceId);
      await createWorkspace(foreignWorkspaceId, randomUUID());

      const insertAsset = async (input: {
        id: string;
        workspaceId: string;
        context: "product_image" | "demo_video" | "pronunciation_audio";
        mime: "image/png" | "video/mp4" | "audio/wav";
        status?: "ready" | "archived";
        durationMs?: number | null;
        width?: number | null;
        height?: number | null;
      }) =>
        client`INSERT INTO creative_media (
          id, workspace_id, created_by, object_key, context, declared_bytes,
          byte_size, mime, checksum_sha256, storage_version, status,
          upload_state, quota_state, expires_at, width, height, duration_ms
        ) VALUES (
          ${input.id}::uuid, ${input.workspaceId}::uuid, ${actorId}::uuid,
          ${`private/${input.workspaceId}/${input.id}`}, ${input.context},
          4096, 4096, ${input.mime}, ${"d".repeat(64)}, 'immutable-v1',
          ${input.status ?? "ready"}, 'complete', 'committed',
          now() + interval '1 day', ${input.width ?? null},
          ${input.height ?? null}, ${input.durationMs ?? null}
        )`;
      await insertAsset({
        id: productImageId,
        workspaceId: creativeWorkspaceId,
        context: "product_image",
        mime: "image/png",
        width: 1200,
        height: 800,
      });
      await insertAsset({
        id: productDemoId,
        workspaceId: creativeWorkspaceId,
        context: "demo_video",
        mime: "video/mp4",
        durationMs: 25_000,
        width: 1920,
        height: 1080,
      });
      await insertAsset({
        id: replacementDemoId,
        workspaceId: creativeWorkspaceId,
        context: "demo_video",
        mime: "video/mp4",
        durationMs: 20_000,
        width: 1920,
        height: 1080,
      });
      await insertAsset({
        id: foreignImageId,
        workspaceId: foreignWorkspaceId,
        context: "product_image",
        mime: "image/png",
        width: 1200,
        height: 800,
      });
      await insertAsset({
        id: revokedImageId,
        workspaceId: creativeWorkspaceId,
        context: "product_image",
        mime: "image/png",
        status: "archived",
        width: 1200,
        height: 800,
      });
      await insertAsset({
        id: audioId,
        workspaceId: creativeWorkspaceId,
        context: "pronunciation_audio",
        mime: "audio/wav",
        durationMs: 25_000,
      });

      const routeParams = {
        params: Promise.resolve({ workspaceId: creativeWorkspaceId }),
      };
      const combinedSubmissionKey = randomUUID();
      const request = (
        method: string,
        path: string,
        body?: unknown,
        key = randomUUID(),
      ) =>
        new Request(
          `https://brand.test/api/brand/${creativeWorkspaceId}/${path}`,
          {
            method,
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
        );

      const { GET: readContext } = await import(
        "@/app/api/brand/[workspaceId]/context/route"
      );
      const { GET: readMedia, POST: attachMedia } = await import(
        "@/app/api/brand/[workspaceId]/media/route"
      );
      const { POST: createProduct } = await import(
        "@/app/api/brand/[workspaceId]/products/route"
      );
      const { POST: confirmPronunciation, PUT: writePronunciation } =
        await import("@/app/api/brand/[workspaceId]/pronunciation/route");

      // Empty authorized reads need no Creative bucket or storage credentials.
      const emptyContext = await readContext(
        request("GET", "context"),
        routeParams,
      );
      expect(emptyContext.status).toBe(200);
      expect((await emptyContext.json()).data).toMatchObject({
        mediaAvailable: true,
        media: [],
        mediaNextCursor: null,
      });

      const productResponse = await createProduct(
        request(
          "POST",
          "products",
          {
            expectedRevision: 0,
            name: "Creative-backed product",
            photos: [{ assetId: productImageId, expectedAssetVersion: "1" }],
            demo: { assetId: productDemoId, expectedAssetVersion: "1" },
          },
          combinedSubmissionKey,
        ),
        routeParams,
      );
      expect(productResponse.status).toBe(200);
      const productData = (await productResponse.json()).data as {
        result: { id: string };
        profile: { revision: number };
      };
      expect(productData.profile.revision).toBe(1);
      const replayedProduct = await createProduct(
        request(
          "POST",
          "products",
          {
            expectedRevision: 0,
            name: "Creative-backed product",
            photos: [{ assetId: productImageId, expectedAssetVersion: "1" }],
            demo: { assetId: productDemoId, expectedAssetVersion: "1" },
          },
          combinedSubmissionKey,
        ),
        routeParams,
      );
      expect(replayedProduct.status).toBe(200);
      expect((await replayedProduct.json()).data).toMatchObject({
        replayed: true,
        result: { id: productData.result.id },
        profile: { revision: 1 },
      });
      expect(
        await client`SELECT count(*)::int AS count FROM brand_products WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ count: 1 }]);

      const { PUT: replaceProductDemo, DELETE: detachProductDemo } =
        await import(
          "@/app/api/brand/[workspaceId]/products/[productId]/demo/route"
        );
      const demoPath = `products/${productData.result.id}/demo`;
      const demoReplace = await replaceProductDemo(
        request("PUT", demoPath, {
          expectedRevision: 1,
          assetId: replacementDemoId,
          expectedAssetVersion: "1",
        }),
        {
          params: Promise.resolve({
            workspaceId: creativeWorkspaceId,
            productId: productData.result.id,
          }),
        },
      );
      expect(demoReplace.status).toBe(200);
      expect((await demoReplace.json()).data.profile.revision).toBe(2);
      const demoDetach = await detachProductDemo(
        request("DELETE", demoPath, { expectedRevision: 2 }),
        {
          params: Promise.resolve({
            workspaceId: creativeWorkspaceId,
            productId: productData.result.id,
          }),
        },
      );
      expect(demoDetach.status).toBe(200);
      expect((await demoDetach.json()).data.profile.revision).toBe(3);

      const productMediaUrl =
        `https://brand.test/api/brand/${creativeWorkspaceId}/media` +
        `?usage=product_image&productId=${productData.result.id}&limit=10`;
      const imagePage = await readMedia(
        new Request(productMediaUrl),
        routeParams,
      );
      expect(imagePage.status).toBe(200);
      const imageData = (await imagePage.json()).data;
      expect(imageData.items[0]).toMatchObject({
        assetId: productImageId,
        assetVersion: "1",
        availability: "ready",
        isMain: true,
        previewUrl: `/api/workspaces/${creativeWorkspaceId}/creative/media/${productImageId}/preview?version=1`,
      });
      expect(imageData.items[0].previewUrl).not.toContain("private/");

      const rollbackKey = randomUUID();
      const foreignPhoto = await createProduct(
        request(
          "POST",
          "products",
          {
            expectedRevision: 3,
            name: "Must roll back",
            photos: [{ assetId: foreignImageId, expectedAssetVersion: "1" }],
          },
          rollbackKey,
        ),
        routeParams,
      );
      expect(foreignPhoto.status).toBe(404);
      expect((await foreignPhoto.json()).error.code).toBe("NOT_FOUND");
      expect(
        await client`SELECT revision FROM brand_profiles WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ revision: 3 }]);
      expect(
        await client`SELECT count(*)::int AS count FROM brand_products WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ count: 1 }]);
      expect(
        await client`SELECT idempotency_key FROM brand_command_receipts WHERE workspace_id = ${creativeWorkspaceId}::uuid AND idempotency_key = ${rollbackKey}::uuid`,
      ).toHaveLength(0);

      const revokedAssociation = await attachMedia(
        request("POST", "media", {
          expectedRevision: 3,
          usage: "product_image",
          productId: productData.result.id,
          assets: [{ assetId: revokedImageId, expectedAssetVersion: "1" }],
        }),
        routeParams,
      );
      expect(revokedAssociation.status).toBe(404);
      expect((await revokedAssociation.json()).error.code).toBe("NOT_FOUND");
      expect(
        await client`SELECT count(*)::int AS count FROM brand_media_links WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ count: 1 }]);
      expect(
        await client`SELECT revision FROM brand_profiles WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ revision: 3 }]);

      const audioSet = await writePronunciation(
        request("PUT", "pronunciation", {
          expectedRevision: 3,
          text: "NEE-mee",
          audio: { assetId: audioId, expectedAssetVersion: "1" },
        }),
        routeParams,
      );
      expect(audioSet.status).toBe(200);
      expect((await audioSet.json()).data.revision).toBe(4);
      const audioConfirmed = await confirmPronunciation(
        request("POST", "pronunciation", {
          expectedRevision: 4,
          action: "confirm",
        }),
        routeParams,
      );
      expect(audioConfirmed.status).toBe(200);
      expect((await audioConfirmed.json()).data.revision).toBe(5);
      const confirmedContext = await readContext(
        request("GET", "context"),
        routeParams,
      );
      expect((await confirmedContext.json()).data.pronunciation.confirmed).toBe(
        true,
      );

      await client`UPDATE creative_media SET status = 'archived', version = version + 1 WHERE id = ${audioId}::uuid`;
      const revokedContext = await readContext(
        request("GET", "context"),
        routeParams,
      );
      const revokedData = (await revokedContext.json()).data;
      expect(revokedData.pronunciation.confirmed).toBe(false);
      expect(
        revokedData.media.find(
          (item: { assetId: string }) => item.assetId === audioId,
        ),
      ).toMatchObject({ availability: "unavailable", previewUrl: null });
      const unavailableConfirm = await confirmPronunciation(
        request("POST", "pronunciation", {
          expectedRevision: 5,
          action: "confirm",
        }),
        routeParams,
      );
      expect(unavailableConfirm.status).toBe(404);
      expect((await unavailableConfirm.json()).error.code).toBe("NOT_FOUND");
      expect(
        await client`SELECT revision FROM brand_profiles WHERE workspace_id = ${creativeWorkspaceId}::uuid`,
      ).toEqual([{ revision: 5 }]);

      await client`UPDATE creative_media SET version = version + 1 WHERE id = ${productImageId}::uuid`;
      const stalePage = await readMedia(
        new Request(productMediaUrl),
        routeParams,
      );
      expect((await stalePage.json()).data.items[0]).toMatchObject({
        availability: "unavailable",
        isMain: false,
        previewUrl: null,
        mimeType: null,
      });
    });

    it("reuses expired refresh-dismiss receipts and does not audit receipt replays", async () => {
      if (!client || !refreshJobId)
        throw new Error(
          "Route integration suite requires a queued refresh job.",
        );
      const { DELETE } = await import(
        "@/app/api/brand/[workspaceId]/refresh/[jobId]/route"
      );
      const key = randomUUID();
      await client`INSERT INTO brand_command_receipts (workspace_id, actor_id, idempotency_key, operation, payload_hash, response, created_at) VALUES (${workspaceId}::uuid, ${actorId}::uuid, ${key}::uuid, 'previous.command', ${"a".repeat(64)}, '{}'::jsonb, now() - interval '25 hours')`;
      const before =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      const request = (body = { expectedRevision: 4, jobRevision: 1 }) =>
        new Request(
          `https://brand.test/api/brand/${workspaceId}/refresh/${refreshJobId}`,
          {
            method: "DELETE",
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify(body),
          },
        );
      const params = {
        params: Promise.resolve({ workspaceId, jobId: refreshJobId }),
      };
      const first = await DELETE(request(), params);
      expect(first.status).toBe(200);
      expect((await first.json()).data.replayed).toBe(false);
      const afterFirst =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      expect(afterFirst[0]!.count).toBe(before[0]!.count + 1);
      const mismatched = await DELETE(
        request({ expectedRevision: 4, jobRevision: 2 }),
        params,
      );
      expect(mismatched.status).toBe(409);
      expect(
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`,
      ).toEqual(afterFirst);
      const replay = await DELETE(request(), params);
      expect(replay.status).toBe(200);
      expect((await replay.json()).data.replayed).toBe(true);
      const afterReplay =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      expect(afterReplay).toEqual(afterFirst);
    });

    it("replays pronunciation confirmation across audio state changes before checking Creative readiness", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const { PUT, POST } = await import(
        "@/app/api/brand/[workspaceId]/pronunciation/route"
      );
      const send = (method: string, body: unknown, key: string) =>
        new Request(
          `https://brand.test/api/brand/${workspaceId}/pronunciation`,
          {
            method,
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify(body),
          },
        );
      const params = { params: Promise.resolve({ workspaceId }) };
      const put = await PUT(
        send("PUT", { expectedRevision: 4, text: "BAY-uh" }, randomUUID()),
        params,
      );
      expect(put.status).toBe(200);
      const confirmKey = randomUUID();
      const confirm = await POST(
        send("POST", { action: "confirm", expectedRevision: 5 }, confirmKey),
        params,
      );
      expect(confirm.status).toBe(200);
      const confirmData = (await confirm.json()).data;
      expect(confirmData.committedRevision).toBe(6);
      const { PATCH } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const profileEdit = await PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 6,
            patch: { country: "New Zealand" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(profileEdit.status).toBe(200);
      const profileRow =
        await client`SELECT pronunciation FROM brand_profiles WHERE workspace_id = ${workspaceId}::uuid`;
      const withAudio = {
        ...profileRow[0]!.pronunciation,
        audio: { assetId: randomUUID(), version: "creative-v2" },
      };
      await client`UPDATE brand_profiles SET pronunciation = ${JSON.stringify(withAudio)}::jsonb, revision = revision + 1 WHERE workspace_id = ${workspaceId}::uuid`;
      const auditsBeforeReplay =
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      const audioStateReplay = await POST(
        send("POST", { action: "confirm", expectedRevision: 5 }, confirmKey),
        params,
      );
      expect(audioStateReplay.status).toBe(200);
      const audioReplayData = (await audioStateReplay.json()).data;
      expect(audioReplayData).toMatchObject({
        replayed: true,
        committedRevision: confirmData.committedRevision,
        profile: {
          revision: 8,
          fields: { country: { value: "New Zealand" } },
          pronunciation: {
            audio: { assetId: withAudio.audio.assetId },
          },
        },
      });
      expect(
        await client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id = ${workspaceId}::uuid`,
      ).toEqual(auditsBeforeReplay);

      const noAudio = { ...withAudio, audio: null };
      await client`UPDATE brand_profiles SET pronunciation = ${JSON.stringify(noAudio)}::jsonb, revision = revision + 1 WHERE workspace_id = ${workspaceId}::uuid`;
      const audioConfirmKey = randomUUID();
      const audioConfirmHash = hashRefreshCommand({
        operation: "pronunciation.confirm.audio",
        expectedRevision: 7,
        payload: {},
      });
      await client`INSERT INTO brand_command_receipts (workspace_id, actor_id, idempotency_key, operation, payload_hash, response) VALUES (${workspaceId}::uuid, ${actorId}::uuid, ${audioConfirmKey}::uuid, 'pronunciation.confirm.audio', ${audioConfirmHash}, '{"revision":8,"result":null}'::jsonb)`;
      const textStateReplay = await POST(
        send(
          "POST",
          { action: "confirm", expectedRevision: 7 },
          audioConfirmKey,
        ),
        params,
      );
      expect(textStateReplay.status).toBe(200);
      expect((await textStateReplay.json()).data).toMatchObject({
        replayed: true,
        committedRevision: 8,
        profile: { revision: 9 },
      });
    });

    it("observes persisted queue delay, application replay and only actual corrections after commit", async () => {
      if (!client) throw new Error("Expected test database");
      const workspace = randomUUID();
      await createWorkspace(workspace);
      const { PATCH } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: apply } = await import(
        "@/app/api/brand/[workspaceId]/refresh/[jobId]/route"
      );
      const { getDb } = await import("@/lib/db");
      const jobs = new BrandRefreshJobs(
        getDb() as unknown as BrandDatabase,
        () => new Date(0),
      );
      const baseline = await jobs.queueMetrics();
      const request = (path: string, body: unknown, key = randomUUID()) =>
        new Request(`https://brand.test/api/brand/${workspace}/${path}`, {
          method: path === "profile" ? "PATCH" : "POST",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        });
      const params = Promise.resolve({ workspaceId: workspace });
      const website = "https://private.example/";
      const log = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        log.mockImplementationOnce(() => {
          throw new Error("private sink failure");
        });
        const write = await PATCH(
          request("profile", { expectedRevision: 0, patch: { website } }),
          { params },
        );
        expect(write.status).toBe(200);
        const jobId = randomUUID();
        await client`INSERT INTO brand_refresh_jobs(id, workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, created_at)
        SELECT ${jobId},workspace_id,id,${actorId},${website},revision,now()-interval '6 minutes' FROM brand_profiles WHERE workspace_id=${workspace}`;
        const delayed = await jobs.queueMetrics();
        expect(delayed.active).toBe(baseline.active + 1);
        expect(delayed.runnable).toBe(baseline.runnable + 1);
        expect(delayed.delayed).toBe(baseline.delayed + 1);
        expect(delayed.oldestRunnableMs).toBeGreaterThanOrEqual(360_000);
        await client`UPDATE brand_refresh_jobs SET status='running',lease_expires_at=now()+interval '1 minute' WHERE id=${jobId}`;
        expect((await jobs.queueMetrics()).runnable).toBe(baseline.runnable);
        await client`UPDATE brand_refresh_jobs SET lease_expires_at=now()-interval '1 minute' WHERE id=${jobId}`;
        expect((await jobs.queueMetrics()).runnable).toBe(
          baseline.runnable + 1,
        );
        const suggestions = ["name", "whatYouDo"].map((field) => ({
          id: randomUUID(),
          field,
          value: `private ${field}`,
          sourceUrl: website,
          retrievedAt: new Date().toISOString(),
        }));
        await client`UPDATE brand_refresh_jobs SET status='succeeded',suggestions=${JSON.stringify(suggestions)}::jsonb,lease_expires_at=null WHERE id=${jobId}`;
        expect((await jobs.queueMetrics()).active).toBe(baseline.active);
        const key = randomUUID();
        for (const replayed of [false, true]) {
          const response = await apply(
            request(
              `refresh/${jobId}`,
              {
                expectedRevision: 1,
                jobRevision: 1,
                selectedSuggestionIds: suggestions.map((item) => item.id),
              },
              key,
            ),
            { params: Promise.resolve({ workspaceId: workspace, jobId }) },
          );
          expect(response.status).toBe(200);
          expect((await response.json()).data.replayed).toBe(replayed);
        }
        const patch = {
          name: "private correction",
          whatYouDo: "private whatYouDo",
        };
        for (const expectedRevision of [2, 3]) {
          const response = await PATCH(
            request("profile", { expectedRevision, patch }),
            { params },
          );
          expect(response.status).toBe(200);
          expect((await response.json()).data).not.toHaveProperty(
            "correctionCount",
          );
        }
        const events = log.mock.calls.map(([line]) => JSON.parse(line));
        expect(
          events.filter((event) => event.event === "suggestions_applied"),
        ).toMatchObject([{ acceptedSuggestionCount: 2, revision: 2 }]);
        expect(
          events.filter((event) => event.event === "save_committed"),
        ).toMatchObject([
          { correctionCount: 0, revision: 1 },
          { correctionCount: 1, revision: 3 },
          { correctionCount: 0, revision: 4 },
        ]);
        expect(
          events.filter((event) => event.outcome === "replayed"),
        ).toHaveLength(1);
        for (const secret of ["private", actorId, workspace, jobId, key])
          expect(JSON.stringify(events)).not.toContain(secret);
      } finally {
        log.mockRestore();
      }
    });

    it("rolls back the business mutation and receipt when same-transaction audit insert fails", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const { PATCH, GET } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const beforeResponse = await GET(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      const beforeRevision = (await beforeResponse.json()).data
        .revision as number;
      const key = randomUUID();
      await client.unsafe(
        "DELETE FROM identity_audit_events WHERE action = 'brand.profile.updated'",
      );
      await client.unsafe(
        "ALTER TABLE identity_audit_events ADD CONSTRAINT test_reject_brand_profile_audit CHECK (action <> 'brand.profile.updated')",
      );
      const log = vi.spyOn(console, "info").mockImplementation(() => {});
      const failed = await PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            origin: "https://brand.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({
            expectedRevision: beforeRevision,
            patch: { country: "NZ" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      const events = log.mock.calls.map(([line]) => JSON.parse(line));
      log.mockRestore();
      expect(events).toMatchObject([
        { event: "request", outcome: "failed", status: 500 },
      ]);
      expect(failed.status).toBe(500);
      const afterResponse = await GET(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect((await afterResponse.json()).data.revision).toBe(beforeRevision);
      expect(
        await client`SELECT id FROM brand_command_receipts WHERE workspace_id = ${workspaceId}::uuid AND idempotency_key = ${key}::uuid`,
      ).toHaveLength(0);
      await client.unsafe(
        "ALTER TABLE identity_audit_events DROP CONSTRAINT test_reject_brand_profile_audit",
      );
    });

    it("fails closed for a workspace without current membership", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      const { GET } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const otherWorkspace = randomUUID();
      await createWorkspace(otherWorkspace, randomUUID());
      const response = await GET(
        new Request(`https://brand.test/api/brand/${otherWorkspace}/profile`),
        { params: Promise.resolve({ workspaceId: otherWorkspace }) },
      );
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("NOT_FOUND");
    });

    it("preserves shared Identity unauthenticated and mutation-origin errors", async () => {
      const { GET } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { PATCH } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      vi.mocked(auth).mockResolvedValueOnce({
        userId: null,
        sessionId: null,
      } as never);
      const unauthenticated = await GET(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(unauthenticated.status).toBe(401);
      expect((await unauthenticated.json()).error.code).toBe("UNAUTHENTICATED");
      const csrf = await PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 4,
            patch: { country: "NZ" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(csrf.status).toBe(403);
      expect((await csrf.json()).error.code).toBe("FORBIDDEN");
    });

    it("authenticates the internal Brand worker with the configured capability and purpose scope", async () => {
      if (!client)
        throw new Error("Route integration suite requires TEST_DATABASE_URL.");
      // Earlier route cases intentionally leave queued jobs for admission and
      // replay assertions. Clear those fixture candidates so the real worker
      // below is bounded to its own workspace and cannot fetch another URL.
      await client`UPDATE brand_refresh_jobs
        SET status = 'dismissed', job_revision = job_revision + 1,
            claim_token = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE status IN ('queued', 'running')`;
      process.env.INTERNAL_JOB_TOKEN =
        "brand-test-internal-token-value-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "brand.jobs.run";
      const { POST } = await import(
        "@/app/api/internal/brand/refresh-jobs/route"
      );
      const unauthorized = await POST(
        new Request("https://brand.test/api/internal/brand/refresh-jobs", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer invalid",
          },
          body: JSON.stringify({ maxJobs: 1 }),
        }),
      );
      expect(unauthorized.status).toBe(401);
      expect((await unauthorized.json()).error.code).toBe("UNAUTHENTICATED");
      process.env.INTERNAL_JOB_SCOPES = "";
      const disabled = await POST(
        new Request("https://brand.test/api/internal/brand/refresh-jobs", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer brand-test-internal-token-value-0123456789",
          },
          body: JSON.stringify({ maxJobs: 1 }),
        }),
      );
      expect(disabled.status).toBe(403);
      expect((await disabled.json()).error.code).toBe("FORBIDDEN");
      process.env.INTERNAL_JOB_SCOPES = "brand.jobs.run";

      const workerWorkspaceId = randomUUID();
      await createWorkspace(workerWorkspaceId);
      const { PATCH: patchProfile } = await import(
        "@/app/api/brand/[workspaceId]/profile/route"
      );
      const { POST: enqueue } = await import(
        "@/app/api/brand/[workspaceId]/refresh/route"
      );
      const profileResponse = await patchProfile(
        new Request(
          `https://brand.test/api/brand/${workerWorkspaceId}/profile`,
          {
            method: "PATCH",
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": randomUUID(),
            },
            body: JSON.stringify({
              expectedRevision: 0,
              patch: { website: "http://127.0.0.1" },
            }),
          },
        ),
        { params: Promise.resolve({ workspaceId: workerWorkspaceId }) },
      );
      expect(profileResponse.status).toBe(200);
      const queued = await enqueue(
        new Request(
          `https://brand.test/api/brand/${workerWorkspaceId}/refresh`,
          {
            method: "POST",
            headers: {
              origin: "https://brand.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": randomUUID(),
            },
            body: JSON.stringify({ expectedRevision: 1 }),
          },
        ),
        { params: Promise.resolve({ workspaceId: workerWorkspaceId }) },
      );
      expect(queued.status).toBe(202);
      const jobId = (await queued.json()).data.jobId as string;
      const accepted = await POST(
        new Request("https://brand.test/api/internal/brand/refresh-jobs", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer brand-test-internal-token-value-0123456789",
          },
          body: JSON.stringify({ maxJobs: 1 }),
        }),
      );
      expect(accepted.status).toBe(200);
      expect((await accepted.json()).data).toEqual({
        claimed: 1,
        succeeded: 0,
        failed: 1,
        fenced: 0,
      });
      expect(
        (
          await client`SELECT status FROM brand_refresh_jobs WHERE workspace_id = ${workerWorkspaceId}::uuid AND id = ${jobId}::uuid`
        )[0]?.status,
      ).toBe("queued");
      const systemAudit =
        await client`SELECT action, actor_kind, actor_user_id, target_id, metadata FROM identity_audit_events WHERE workspace_id = ${workerWorkspaceId}::uuid`;
      expect(
        systemAudit.filter((event) => event.actor_kind === "system"),
      ).toEqual([
        expect.objectContaining({
          action: "brand.refresh.job_updated",
          actor_user_id: null,
          target_id: workerWorkspaceId,
          metadata: {},
        }),
        expect.objectContaining({
          action: "brand.refresh.job_updated",
          actor_user_id: null,
          target_id: workerWorkspaceId,
          metadata: {},
        }),
      ]);
      delete process.env.INTERNAL_JOB_TOKEN;
      delete process.env.INTERNAL_JOB_SCOPES;
    });
  },
);
