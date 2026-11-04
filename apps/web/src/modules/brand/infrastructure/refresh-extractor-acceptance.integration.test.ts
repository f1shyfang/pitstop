import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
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
  type BrandRefreshRunnerAuth,
  DurableBrandRefreshRunner,
} from "./brand-refresh-runner";
import {
  createBrandDatabase,
  DrizzleBrandRepository,
} from "./drizzle-brand-repository";
import { BrandRefreshJobs } from "./refresh-jobs";
import { createSafeWebsiteExtractor } from "./safe-website-extractor";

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
  });
} else {
  describe.skip("persisted website refresh with safe metadata extraction", () => {
    it("requires TEST_DATABASE_URL to name a loopback test_ database", () => {});
  });
}
