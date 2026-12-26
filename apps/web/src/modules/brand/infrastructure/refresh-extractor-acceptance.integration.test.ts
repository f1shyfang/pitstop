import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { auth } from "@clerk/nextjs/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as profile from "@/app/api/brand/[workspaceId]/profile/route";
import * as refresh from "@/app/api/brand/[workspaceId]/refresh/[jobId]/route";
import { POST as enqueue } from "@/app/api/brand/[workspaceId]/refresh/route";
import { POST as runJobs } from "@/app/api/internal/brand/refresh-jobs/route";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { type AppTx, closeDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { workspaceId as toWorkspaceId } from "@/modules/identity/domain/ids";
import { captureBrandSnapshot } from "../application/brand-consumer-snapshot";
import { BrandService } from "../application/brand-service";
import {
  appendBrandSystemAudit,
  registerBrandAuditActions,
} from "../presentation/audit";
import {
  getBrandComposition,
  installBrandCompositionForTests,
  resetBrandCompositionForTests,
} from "../presentation/runtime";
import {
  type BrandRefreshRunnerAuth,
  DurableBrandRefreshRunner,
} from "./brand-refresh-runner";
import {
  createBrandDatabase,
  DrizzleBrandRepository,
} from "./drizzle-brand-repository";
import { BrandRefreshJobs } from "./refresh-jobs";
import { createSafeWebsiteExtractor } from "./safe-website-extractor";

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));
function validatedLoopbackTestDatabaseUrl(value: string | undefined) {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("TEST_DATABASE_URL must be a loopback PostgreSQL URL.");
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) ||
    !/^\/test_[a-z0-9_]+$/iu.test(url.pathname)
  )
    throw new Error(
      "Refresh acceptance requires a loopback PostgreSQL URL naming a test_ database.",
    );
  return url.toString();
}

const databaseUrl = validatedLoopbackTestDatabaseUrl(
  process.env.TEST_DATABASE_URL,
);

if (databaseUrl) {
  describe("persisted website refresh with safe metadata extraction", () => {
    const workspaceId = toWorkspaceId(randomUUID());
    const actorId = randomUUID();
    const clerkUserId = `brand-refresh-acceptance-${randomUUID()}`;
    const schemaName = `brand_refresh_accept_${randomUUID().replaceAll("-", "")}`;
    const client = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { options: `-c search_path=${schemaName},public` },
    });
    const databaseWithSearchPath = new URL(databaseUrl);
    databaseWithSearchPath.searchParams.set(
      "options",
      `-c search_path=${schemaName},public`,
    );
    const connection = createBrandDatabase(databaseWithSearchPath.toString(), {
      maxConnections: 1,
    });
    const service = new BrandService(new DrizzleBrandRepository(connection.db));
    const jobs = new BrandRefreshJobs(connection.db);
    const actor = {
      userId: actorId,
      clerkUserId,
      sessionId: "controlled-refresh-acceptance",
    };
    const originalEnv = {
      internalJobToken: process.env.INTERNAL_JOB_TOKEN,
      internalJobScopes: process.env.INTERNAL_JOB_SCOPES,
    };

    beforeAll(async () => {
      await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
      const migrationNames = [
        "0000_create_users.sql",
        "0001_sudden_salo.sql",
        "0002_identity_foundation.sql",
        "0003_brand.sql",
        "0005_planning.sql",
        "0006_creative.sql",
        "0013_brand_demo_refresh_admission.sql",
      ];
      for (const name of migrationNames) {
        const migration = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        await client.unsafe(
          migration.replaceAll('"public".', `"${schemaName}".`),
        );
      }
      await client`
        INSERT INTO users (id, clerk_user_id)
        VALUES (${actorId}::uuid, ${clerkUserId})
      `;
      await client.begin(async (transaction) => {
        await transaction`
          INSERT INTO identity_workspaces (id, name, owner_user_id)
          VALUES (${workspaceId}::uuid, 'Refresh acceptance', ${actorId}::uuid)
        `;
        await transaction`
          INSERT INTO identity_memberships (workspace_id, user_id)
          VALUES (${workspaceId}::uuid, ${actorId}::uuid)
        `;
      });

      process.env.INTERNAL_JOB_TOKEN =
        "brand-refresh-acceptance-internal-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "brand.jobs.run";
      registerBrandAuditActions();
    });

    afterAll(async () => {
      try {
        resetBrandCompositionForTests();
        vi.unstubAllEnvs();
        await closeDb();
        await connection.close();
        await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      } finally {
        await client.end();
        if (originalEnv.internalJobToken === undefined)
          delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = originalEnv.internalJobToken;
        if (originalEnv.internalJobScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = originalEnv.internalJobScopes;
      }
    });

    it("enqueues, extracts, reviews, applies a subset, and captures a future revision", async () => {
      const initial = await service.patchProfile({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: 0,
        patch: {
          name: "Original Workshop",
          whatYouDo: "We make useful things.",
          website: "https://brand.example/",
        },
      });

      const enqueue = await connection.db.transaction((transaction) =>
        jobs.enqueue({
          workspaceId,
          actorId,
          expectedRevision: initial.profile.revision,
          idempotencyKey: randomUUID(),
          transaction,
        }),
      );
      if (!enqueue.jobId) throw new Error("Expected refresh admission.");
      const jobId = enqueue.jobId;
      expect((await jobs.get(workspaceId, jobId)).status).toBe("queued");

      const transportCalls: string[] = [];
      const extractor = createSafeWebsiteExtractor({
        resolve: async (hostname) => {
          expect(hostname).toBe("brand.example");
          return [{ address: "93.184.216.34", family: 4 }];
        },
        request: async (url) => {
          transportCalls.push(url.toString());
          return {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
            body: Buffer.from(
              '<html><head><title>Better Workshop</title><meta name="description" content="Custom furniture for small spaces"></head></html>',
            ),
          };
        },
        now: () => new Date("2026-11-04T00:00:00.000Z"),
      });
      const auth: BrandRefreshRunnerAuth = {
        requireCapability: () => serviceCapabilityForCli("brand.jobs.run"),
        withWorkspaceMutation: async <T>(
          capability: ServiceCapability,
          job: { workspaceId: string; initiatorUserId: string },
          required: "member",
          run: (transaction: AppTx) => Promise<T>,
        ) =>
          connection.db.transaction(async (transaction) => {
            await requireServiceWorkspaceInTransaction(
              transaction as unknown as AppTx,
              capability,
              job,
              required,
            );
            return run(transaction as unknown as AppTx);
          }),
      };

      const failingRunner = new DurableBrandRefreshRunner(
        jobs,
        (website) => extractor.extract(website),
        Date.now,
        auth,
        async (transaction, input) => {
          await appendBrandSystemAudit(transaction, input);
          throw new Error("controlled system-audit failure");
        },
      );
      await expect(
        failingRunner.run(
          new Request("https://internal.test", {
            headers: {
              authorization:
                "Bearer brand-refresh-acceptance-internal-token-0123456789",
            },
          }),
          1,
        ),
      ).resolves.toEqual({ claimed: 0, succeeded: 0, failed: 0, fenced: 1 });
      expect((await jobs.get(workspaceId, jobId)).status).toBe("queued");
      expect(transportCalls).toEqual([]);
      const auditCountAfterRollback = await client`
        SELECT count(*)::int AS count FROM identity_audit_events
         WHERE workspace_id = ${workspaceId}::uuid
           AND actor_kind = 'system' AND action = 'brand.refresh.job_updated'
      `;
      expect(auditCountAfterRollback[0]?.count).toBe(0);

      const runner = new DurableBrandRefreshRunner(
        jobs,
        (website) => extractor.extract(website),
        Date.now,
        auth,
      );
      await expect(
        runner.run(
          new Request("https://internal.test", {
            headers: {
              authorization:
                "Bearer brand-refresh-acceptance-internal-token-0123456789",
            },
          }),
          1,
        ),
      ).resolves.toEqual({ claimed: 1, succeeded: 1, failed: 0, fenced: 0 });
      expect(transportCalls).toEqual(["https://brand.example/"]);

      const completed = await jobs.get(workspaceId, jobId);
      expect(completed.status).toBe("succeeded");
      expect(completed.suggestions).toHaveLength(2);
      const suggestions = completed.suggestions as Array<{
        id: string;
        field: "name" | "whatYouDo";
        value: string;
        sourceUrl: string;
        retrievedAt: string;
      }>;
      expect(suggestions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: "name",
            value: "Better Workshop",
            sourceUrl: "https://brand.example/",
          }),
          expect.objectContaining({
            field: "whatYouDo",
            value: "Custom furniture for small spaces",
            sourceUrl: "https://brand.example/",
          }),
        ]),
      );

      const beforeReview = await service.getProfile(workspaceId);
      const oldSnapshot = await connection.db.transaction(
        (transaction) =>
          captureBrandSnapshot(
            transaction as unknown as AppTx,
            {
              workspaceId,
              actor: actor as WorkspaceContext["actor"],
              role: "owner",
            },
            beforeReview.revision,
            new Date("2026-11-04T00:01:00.000Z"),
            { brand: service },
          ),
        { isolationLevel: "repeatable read" },
      );

      const chosen = suggestions.filter((item) => item.field === "name");
      const apply = await connection.db.transaction(async (transaction) => {
        const saved = await service.applyExtraction({
          workspaceId,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: beforeReview.revision,
          jobId,
          jobRevision: completed.jobRevision,
          selectedSuggestions: chosen,
          transaction,
        });
        await jobs.markApplied(transaction, {
          workspaceId,
          jobId,
          jobRevision: completed.jobRevision,
        });
        return saved;
      });
      expect(apply.profile.fields.name?.value).toBe("Better Workshop");
      expect(apply.profile.fields.whatYouDo?.value).toBe(
        "We make useful things.",
      );
      expect(apply.profile.fields.name?.provenance).toMatchObject({
        source: "extraction",
        jobId,
        sourceUrl: "https://brand.example/",
      });
      expect((await jobs.get(workspaceId, jobId)).status).toBe("applied");

      const accepted = await service.getProfile(workspaceId);
      const newSnapshot = await connection.db.transaction(
        (transaction) =>
          captureBrandSnapshot(
            transaction as unknown as AppTx,
            {
              workspaceId,
              actor: actor as WorkspaceContext["actor"],
              role: "owner",
            },
            accepted.revision,
            new Date("2026-11-04T00:02:00.000Z"),
            { brand: service },
          ),
        { isolationLevel: "repeatable read" },
      );
      expect(oldSnapshot.knowledgeRevision).toBe(beforeReview.revision);
      expect(oldSnapshot.facts.fields.name?.value).toBe("Original Workshop");
      expect(newSnapshot.knowledgeRevision).toBe(accepted.revision);
      expect(newSnapshot.facts.fields.name?.value).toBe("Better Workshop");
      expect(newSnapshot.facts.fields.whatYouDo?.value).toBe(
        "We make useful things.",
      );
      expect(oldSnapshot.contentHash).not.toBe(newSnapshot.contentHash);

      const successfulAudits = await client`
        SELECT count(*)::int AS count FROM identity_audit_events
         WHERE workspace_id = ${workspaceId}::uuid
           AND actor_kind = 'system' AND action = 'brand.refresh.job_updated'
      `;
      expect(successfulAudits[0]?.count).toBe(2);
    });

    // Exercise the bound API and worker together. Only Clerk and the website's
    // DNS/HTTP responses are controlled. Each case owns a fresh workspace.
    async function startWebsiteRefresh() {
      const workspaceId = randomUUID();
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces (id, name, owner_user_id)
          VALUES (${workspaceId}, ${`Workshop ${workspaceId}`}, ${actorId})`;
        await tx`INSERT INTO identity_memberships (workspace_id, user_id)
          VALUES (${workspaceId}, ${actorId})`;
      });
      const origin = "https://brand.test";
      const website = "https://workshop.example/";
      vi.stubEnv("DATABASE_URL", databaseWithSearchPath.toString());
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv("BRAND_REFRESH_SCHEDULE_CONFIGURED", "true");
      vi.mocked(auth).mockResolvedValue({
        userId: clerkUserId,
        sessionId: "controlled-refresh-routes",
      } as never);

      const websiteResponse = () => ({
        status: 200,
        headers: { "content-type": "text/html" },
        body: Buffer.from(
          '<title>New Workshop</title><meta name="description" content="Custom chairs">',
        ),
      });
      const fetchWebsite = vi.fn(async (_url: URL) => websiteResponse());
      const extractor = createSafeWebsiteExtractor({
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        request: fetchWebsite,
      });
      const composition = getBrandComposition();
      expect(composition.refreshRunner).toBeDefined();
      installBrandCompositionForTests({
        ...composition,
        refreshRunner: new DurableBrandRefreshRunner(jobs, extractor.extract),
      });
      const request = (
        path: string,
        method = "GET",
        body?: unknown,
        key = randomUUID(),
      ) =>
        new Request(`${origin}/api/brand/${workspaceId}/${path}`, {
          method,
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify(body),
        });
      const params = Promise.resolve({ workspaceId });
      const patch = (expectedRevision: number, patch: Record<string, string>) =>
        profile.PATCH(
          request("profile", "PATCH", { expectedRevision, patch }),
          { params },
        );
      const read = async () => {
        const response = await profile.GET(request("profile"), { params });
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      expect(
        (
          await patch(0, {
            website,
            name: "Workshop",
            whatYouDo: "Repair chairs",
          })
        ).status,
      ).toBe(200);
      expect(await read()).toMatchObject({
        revision: 1,
        website: { value: website },
      });
      const requestRefresh = () =>
        enqueue(request("refresh", "POST", { expectedRevision: 1 }), {
          params,
        });
      const queued = await requestRefresh();
      expect(queued.status).toBe(202);
      const { jobId } = (await queued.json()).data;
      const jobParams = { params: Promise.resolve({ workspaceId, jobId }) };
      const path = `refresh/${jobId}`;
      const poll = async (id: string = jobId) => {
        const response = await refresh.GET(request(`refresh/${id}`), {
          params: Promise.resolve({ workspaceId, jobId: id }),
        });
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      expect(await poll()).toMatchObject({
        id: jobId,
        status: "queued",
        jobRevision: 1,
      });
      const run = async () => {
        const response = await runJobs(
          new Request(`${origin}/api/internal/brand/refresh-jobs`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
            },
            body: JSON.stringify({ maxJobs: 1 }),
          }),
        );
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      return {
        jobId,
        read,
        patch,
        poll,
        requestRefresh,
        run,
        website,
        fetchWebsite,
        websiteResponse,
        apply: (body: unknown, key = randomUUID()) =>
          refresh.POST(request(path, "POST", body, key), jobParams),
        dismiss: (
          expectedRevision: number,
          jobRevision: number,
          key = randomUUID(),
        ) =>
          refresh.DELETE(
            request(path, "DELETE", { expectedRevision, jobRevision }, key),
            jobParams,
          ),
      };
    }

    it("replays the exact two-suggestion command even in reverse source order", async () => {
      const { run, poll, apply, read } = await startWebsiteRefresh();
      expect(await run()).toMatchObject({ succeeded: 1 });
      const { jobRevision, suggestions } = await poll();
      expect(suggestions).toHaveLength(2);
      const selectedSuggestionIds = [suggestions[1].id, suggestions[0].id];
      const command = {
        expectedRevision: 1,
        jobRevision,
        selectedSuggestionIds,
      };
      const key = randomUUID();
      for (const replayed of [false, true]) {
        const response = await apply(command, key);
        expect(response.status).toBe(200);
        expect((await response.json()).data).toMatchObject({
          replayed,
          ...(replayed ? { revision: 2 } : { committedRevision: 2 }),
          result: { selectedSuggestionIds },
        });
      }
      expect(
        (
          await apply(
            { ...command, selectedSuggestionIds: [suggestions[0].id] },
            key,
          )
        ).status,
      ).toBe(409);
      expect(await read()).toMatchObject({
        revision: 2,
        fields: {
          name: { value: "New Workshop" },
          whatYouDo: { value: "Custom chairs" },
        },
      });
    });

    it("retries the same failed fetch once and persists only the selected field", async () => {
      const { run, poll, read, apply, jobId, website, fetchWebsite } =
        await startWebsiteRefresh();
      fetchWebsite.mockRejectedValueOnce(new Error("controlled outage"));
      expect(await run()).toEqual({
        claimed: 1,
        failed: 1,
        succeeded: 0,
        fenced: 0,
      });
      expect(await poll()).toMatchObject({
        id: jobId,
        status: "queued",
        jobRevision: 3,
        errorCode: "EXTRACTION_FAILED",
        suggestions: [],
      });
      expect(await run()).toEqual({
        claimed: 1,
        failed: 0,
        succeeded: 1,
        fenced: 0,
      });
      expect(fetchWebsite.mock.calls.map(([url]) => url.href)).toEqual([
        website,
        website,
      ]);
      const result = await poll();
      expect(result).toMatchObject({
        id: jobId,
        status: "succeeded",
        jobRevision: 5,
        errorCode: null,
        suggestions: [
          { field: "name", value: "New Workshop", sourceUrl: website },
          { field: "whatYouDo", value: "Custom chairs", sourceUrl: website },
        ],
      });
      expect(await read()).toMatchObject({
        revision: 1,
        fields: { name: { value: "Workshop" } },
      });
      const command = {
        expectedRevision: 1,
        jobRevision: result.jobRevision,
        selectedSuggestionIds: [result.suggestions[0].id],
      };
      const unrelated = await apply({
        ...command,
        selectedSuggestionIds: [randomUUID()],
      });
      expect(unrelated.status).toBe(400);
      expect((await apply(command)).status).toBe(200);
      expect((await apply(command)).status).toBe(409);
      expect(await poll()).toMatchObject({ status: "applied", jobRevision: 6 });
      expect(await read()).toMatchObject({
        revision: 2,
        fields: {
          name: {
            value: "New Workshop",
            provenance: {
              source: "extraction",
              jobId,
              sourceUrl: website,
              retrievedAt: result.suggestions[0].retrievedAt,
            },
          },
          whatYouDo: { value: "Repair chairs", provenance: { source: "user" } },
        },
      });
    });

    it("caps automatic attempts and accepts a fresh request only after cooldown", async () => {
      const { run, poll, requestRefresh, read, jobId, fetchWebsite } =
        await startWebsiteRefresh();
      for (const status of ["queued", "failed"]) {
        fetchWebsite.mockRejectedValueOnce(new Error("controlled outage"));
        expect(await run()).toMatchObject({ claimed: 1, failed: 1 });
        expect(await poll()).toMatchObject({
          id: jobId,
          status,
          errorCode: "EXTRACTION_FAILED",
        });
      }
      expect(await run()).toMatchObject({ claimed: 0 });
      expect(fetchWebsite).toHaveBeenCalledTimes(2);
      const limited = await requestRefresh();
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);

      // Age just this fixture's terminal row past the 60-second cooldown.
      await client`UPDATE brand_refresh_jobs SET created_at=clock_timestamp()-interval '61 seconds'
        WHERE id=${jobId} AND status='failed'`;
      const retry = await requestRefresh();
      expect(retry.status).toBe(202);
      const retryId = (await retry.json()).data.jobId;
      expect(retryId).not.toBe(jobId);
      expect(await run()).toMatchObject({ succeeded: 1 });
      expect(await poll(retryId)).toMatchObject({
        id: retryId,
        status: "succeeded",
      });
      expect(await poll()).toMatchObject({ id: jobId, status: "failed" });
      expect(await read()).toMatchObject({ revision: 1 });
    });

    it("fences a late extraction after a running job is dismissed", async () => {
      const { run, poll, read, dismiss, fetchWebsite, websiteResponse } =
        await startWebsiteRefresh();
      const key = randomUUID();
      fetchWebsite.mockImplementationOnce(async () => {
        const job = await poll();
        expect(job).toMatchObject({ status: "running", jobRevision: 2 });
        expect((await dismiss(1, job.jobRevision, key)).status).toBe(200);
        return websiteResponse();
      });
      expect(await run()).toEqual({
        claimed: 1,
        failed: 0,
        succeeded: 0,
        fenced: 1,
      });
      expect(await poll()).toMatchObject({
        status: "dismissed",
        jobRevision: 3,
        suggestions: [],
      });
      const replay = await dismiss(1, 2, key);
      expect((await replay.json()).data).toMatchObject({
        status: "dismissed",
        replayed: true,
      });
      expect(await run()).toMatchObject({ claimed: 0 });
      expect(fetchWebsite).toHaveBeenCalledTimes(1);
      expect(await read()).toMatchObject({ revision: 1 });
    });

    it("rejects stale results even if submitted with the newer profile revision", async () => {
      const {
        run,
        poll,
        patch,
        read,
        apply,
        dismiss,
        fetchWebsite,
        websiteResponse,
      } = await startWebsiteRefresh();
      fetchWebsite.mockImplementationOnce(async () => {
        expect((await patch(1, { name: "Member edit" })).status).toBe(200);
        return websiteResponse();
      });
      expect(await run()).toMatchObject({ succeeded: 1 });
      const { jobRevision, suggestions } = await poll();
      for (const expectedRevision of [1, 2]) {
        const response = await apply({
          expectedRevision,
          jobRevision,
          selectedSuggestionIds: [suggestions[0].id],
        });
        expect(response.status).toBe(409);
      }
      expect((await dismiss(1, jobRevision)).status).toBe(409);
      expect((await dismiss(2, jobRevision)).status).toBe(200);
      expect(await poll()).toMatchObject({ status: "dismissed" });
      expect(await read()).toMatchObject({
        revision: 2,
        fields: {
          name: { value: "Member edit", provenance: { source: "user" } },
        },
      });
    });
  });
} else {
  describe.skip("persisted website refresh with safe metadata extraction", () => {
    it("requires TEST_DATABASE_URL to name a loopback test_ database", () => {});
  });
}
