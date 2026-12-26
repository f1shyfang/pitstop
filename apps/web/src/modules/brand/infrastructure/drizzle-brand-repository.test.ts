import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { BrandService } from "../application/brand-service";
import {
  type BrandRefreshRunnerAuth,
  DurableBrandRefreshRunner,
} from "./brand-refresh-runner";
import {
  createBrandDatabase,
  DrizzleBrandRepository,
} from "./drizzle-brand-repository";
import { BrandRefreshJobs } from "./refresh-jobs";

const databaseUrl = process.env.TEST_DATABASE_URL;
const databaseSuite = databaseUrl ? describe : describe.skip;

databaseSuite("DrizzleBrandRepository against isolated PostgreSQL", () => {
  const workspaceA = "00000000-0000-4000-8000-000000000101";
  const workspaceB = "00000000-0000-4000-8000-000000000102";
  const schemaName = `brand_test_${randomUUID().replace(/-/gu, "")}`;
  const client = databaseUrl
    ? postgres(databaseUrl, { max: 1, prepare: false })
    : null;
  const connection = databaseUrl
    ? createBrandDatabase(databaseUrl, { maxConnections: 1 })
    : null;
  const service = connection
    ? new BrandService(new DrizzleBrandRepository(connection.db))
    : null;

  beforeAll(async () => {
    if (!client || !service) return;
    await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await client.unsafe(`SET search_path TO "${schemaName}"`);
    await connection?.setSearchPath(schemaName);
    await client.unsafe(
      "CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)",
    );
    await client.unsafe(
      "CREATE TABLE identity_memberships (workspace_id uuid NOT NULL, user_id uuid NOT NULL, PRIMARY KEY (workspace_id, user_id))",
    );
    await client.unsafe(`INSERT INTO identity_workspaces (id) VALUES
      ('00000000-0000-4000-8000-000000000101'),
      ('00000000-0000-4000-8000-000000000102'),
      ('00000000-0000-4000-8000-000000000103'),
      ('00000000-0000-4000-8000-000000000104'),
      ('00000000-0000-4000-8000-000000000105'),
      ('00000000-0000-4000-8000-000000000106')`);
    const migration = await readFile(
      new URL("../../../../drizzle/0003_brand.sql", import.meta.url),
      "utf8",
    );
    await client.unsafe(migration);
  });

  afterAll(async () => {
    if (connection) await connection.close();
    if (client) {
      await client.unsafe("SET search_path TO public");
      await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  });

  it("persists and reloads a profile, stable rule IDs, and tenant-scoped reads", async () => {
    if (!client || !service)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const user1 = "00000000-0000-4000-8000-000000000211";
    const created = await service.patchProfile({
      workspaceId: workspaceA,
      actorId: user1,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { name: "Acme", website: "https://example.com" },
    });
    const rule = await service.addRule({
      workspaceId: workspaceA,
      actorId: user1,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: created.profile.revision,
      rule: { kind: "do", text: "Use plain words" },
    });
    const stamp = () =>
      client`SELECT xmin::text FROM brand_rules WHERE id=${rule.result.id}`;
    const before = await stamp();
    await service.patchProfile({
      workspaceId: workspaceA,
      actorId: user1,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: rule.profile.revision,
      patch: { country: "Australia" },
    });
    const loaded = await service.getProfile(workspaceA);
    expect(loaded.fields.name?.value).toBe("Acme");
    expect(loaded.rules[0]?.id).toBe(rule.result.id);
    expect(await stamp()).toEqual(before);
    expect((await service.getProfile(workspaceB)).fields).toEqual({});
  });

  it("replays matching receipts, rejects mismatched reuse, and replaces expired receipts", async () => {
    if (!service || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const key = crypto.randomUUID();
    const input = {
      workspaceId: workspaceB,
      actorId: "00000000-0000-4000-8000-000000000212",
      idempotencyKey: key,
      expectedRevision: 0,
      patch: { name: "Replay" },
    };
    const first = await service.patchProfile(input);
    const replay = await service.patchProfile(input);
    expect(replay.replayed).toBe(true);
    await expect(
      service.patchProfile({ ...input, patch: { name: "Different" } }),
    ).rejects.toThrow("different command");
    await client`update brand_command_receipts set created_at = now() - interval '25 hours' where workspace_id = ${workspaceB} and idempotency_key = ${key}::uuid`;
    const expiredReplay = await service.patchProfile({
      ...input,
      expectedRevision: first.profile.revision,
    });
    expect(expiredReplay.replayed).toBe(false);
  });

  it("rejects stale aggregate revisions without overwriting current state", async () => {
    if (!service) throw new Error("Database suite requires TEST_DATABASE_URL.");
    const initial = await service.getProfile(workspaceB);
    const first = await service.patchProfile({
      workspaceId: workspaceB,
      actorId: "00000000-0000-4000-8000-000000000213",
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: initial.revision,
      patch: { country: "NZ" },
    });
    await expect(
      service.patchProfile({
        workspaceId: workspaceB,
        actorId: "00000000-0000-4000-8000-000000000214",
        idempotencyKey: crypto.randomUUID(),
        expectedRevision: initial.revision,
        patch: { niche: "test" },
      }),
    ).rejects.toThrow("changed");
    expect((await service.getProfile(workspaceB)).revision).toBe(
      first.profile.revision,
    );
  });

  it("persists refresh jobs and fences stale worker completions", async () => {
    if (!service || !connection || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const workspaceId = "00000000-0000-4000-8000-000000000103";
    const actorId = "00000000-0000-4000-8000-000000000215";
    await client`INSERT INTO identity_memberships (workspace_id, user_id) VALUES (${workspaceId}::uuid, ${actorId}::uuid)`;
    const profile = await service.patchProfile({
      workspaceId,
      actorId,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { website: "https://example.com" },
    });
    let now = new Date("2026-01-01T00:00:00.000Z");
    const jobs = new BrandRefreshJobs(connection.db, () => now);
    const creation = await connection.db.transaction((transaction) =>
      jobs.enqueue({
        workspaceId,
        actorId,
        expectedRevision: profile.profile.revision,
        idempotencyKey: crypto.randomUUID(),
        transaction,
      }),
    );
    const candidate = {
      id: creation.jobId!,
      workspaceId,
      initiatorUserId: actorId,
    };
    const claim1 = (
      await connection.db.transaction((transaction) =>
        jobs.claimInTransaction(transaction, candidate),
      )
    ).job;
    expect(claim1?.id).toBe(creation.jobId!);
    expect(claim1?.attemptCount).toBe(1);
    now = new Date(now.getTime() + 61_000);
    const claim2 = (
      await connection.db.transaction((transaction) =>
        jobs.claimInTransaction(transaction, candidate),
      )
    ).job;
    expect(claim2?.id).toBe(creation.jobId!);
    expect(claim2?.attemptCount).toBe(2);
    const result = {
      adapterVersion: "test",
      sourceUrl: "https://example.com/",
      retrievedAt: now.toISOString(),
      suggestions: [],
    };
    expect(
      await connection.db.transaction((transaction) =>
        jobs.completeInTransaction(transaction, claim1!, result),
      ),
    ).toBe(false);
    expect(
      await connection.db.transaction((transaction) =>
        jobs.completeInTransaction(transaction, claim2!, result),
      ),
    ).toBe(true);
    expect((await jobs.get(workspaceId, creation.jobId!)).status).toBe(
      "succeeded",
    );
  });

  it("expires an initial queue at the worker's first claim after fifteen minutes", async () => {
    if (!service || !connection || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const workspaceId = "00000000-0000-4000-8000-000000000107";
    const actorId = "00000000-0000-4000-8000-000000000219";
    await client`INSERT INTO identity_workspaces (id) VALUES (${workspaceId}::uuid)`;
    await client`INSERT INTO identity_memberships (workspace_id, user_id) VALUES (${workspaceId}::uuid, ${actorId}::uuid)`;
    const profile = await service.patchProfile({
      workspaceId,
      actorId,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { website: "https://example.com" },
    });
    const jobs = new BrandRefreshJobs(connection.db);
    const created = await connection.db.transaction((transaction) =>
      jobs.enqueue({
        workspaceId,
        actorId,
        expectedRevision: profile.profile.revision,
        idempotencyKey: crypto.randomUUID(),
        transaction,
      }),
    );
    if (!created.jobId) throw new Error("Expected a queued job.");
    await client`UPDATE brand_refresh_jobs SET created_at = now() - interval '15 minutes' WHERE id = ${created.jobId}::uuid`;
    const candidate = {
      id: created.jobId,
      workspaceId,
      initiatorUserId: actorId,
    };
    expect(
      (await jobs.candidates(10)).some((item) => item.id === created.jobId),
    ).toBe(true);
    const claim = await connection.db.transaction((transaction) =>
      jobs.claimInTransaction(transaction, candidate),
    );
    expect(claim).toEqual({ job: null, expired: true });
    const row = (
      await client`SELECT status, job_revision, claim_token, lease_expires_at, error_code FROM brand_refresh_jobs WHERE id = ${created.jobId}::uuid`
    )[0];
    expect(row).toMatchObject({
      status: "failed",
      job_revision: 2,
      claim_token: null,
      lease_expires_at: null,
      error_code: "QUEUE_EXPIRED",
    });
  });

  it("requires a current Identity membership before admitting a refresh job", async () => {
    if (!connection)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const jobs = new BrandRefreshJobs(connection.db);
    await expect(
      connection.db.transaction((transaction) =>
        jobs.enqueue({
          workspaceId: randomUUID(),
          actorId: randomUUID(),
          expectedRevision: 0,
          idempotencyKey: randomUUID(),
          transaction,
        }),
      ),
    ).rejects.toThrow("Unable to read database clock for authorized member.");
  });

  it("terminalizes an expired second lease under a tenant-scoped claim and fences late completion", async () => {
    if (!service || !connection || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const workspaceId = "00000000-0000-4000-8000-000000000104";
    const actorId = "00000000-0000-4000-8000-000000000216";
    await client`INSERT INTO identity_memberships (workspace_id, user_id) VALUES (${workspaceId}::uuid, ${actorId}::uuid)`;
    const profile = await service.patchProfile({
      workspaceId,
      actorId,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { website: "https://example.com" },
    });
    let now = new Date("2026-01-02T00:00:00.000Z");
    const jobs = new BrandRefreshJobs(connection.db, () => now);
    const created = await connection.db.transaction((transaction) =>
      jobs.enqueue({
        workspaceId,
        actorId,
        expectedRevision: profile.profile.revision,
        idempotencyKey: crypto.randomUUID(),
        transaction,
      }),
    );
    const candidate = {
      id: created.jobId!,
      workspaceId,
      initiatorUserId: actorId,
    };
    const claim1 = (
      await connection.db.transaction((transaction) =>
        jobs.claimInTransaction(transaction, candidate),
      )
    ).job;
    now = new Date(now.getTime() + 61_000);
    const claim2 = (
      await connection.db.transaction((transaction) =>
        jobs.claimInTransaction(transaction, candidate),
      )
    ).job;
    expect(claim2?.attemptCount).toBe(2);
    now = new Date(now.getTime() + 61_000);
    expect(
      (await jobs.candidates(10)).some((item) => item.id === created.jobId!),
    ).toBe(true);
    const exhausted = await connection.db.transaction((transaction) =>
      jobs.claimInTransaction(transaction, candidate),
    );
    expect(exhausted).toEqual({ job: null, expired: true });
    expect((await jobs.get(workspaceId, created.jobId!)).status).toBe("failed");
    const result = {
      adapterVersion: "test",
      sourceUrl: "https://example.com/",
      retrievedAt: now.toISOString(),
      suggestions: [],
    };
    expect(
      await connection.db.transaction((transaction) =>
        jobs.completeInTransaction(transaction, claim2!, result),
      ),
    ).toBe(false);
    expect(
      await connection.db.transaction((transaction) =>
        jobs.completeInTransaction(transaction, claim1!, result),
      ),
    ).toBe(false);
  });

  it("skips revoked oldest jobs during bounded discovery so an eligible later job is processed", async () => {
    if (!service || !connection || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const revokedWorkspaceId = "00000000-0000-4000-8000-000000000105";
    const revokedActorId = "00000000-0000-4000-8000-000000000217";
    const eligibleWorkspaceId = "00000000-0000-4000-8000-000000000106";
    const eligibleActorId = "00000000-0000-4000-8000-000000000218";
    await client`INSERT INTO identity_memberships (workspace_id, user_id) VALUES
      (${revokedWorkspaceId}::uuid, ${revokedActorId}::uuid),
      (${eligibleWorkspaceId}::uuid, ${eligibleActorId}::uuid)`;

    const revokedProfile = await service.patchProfile({
      workspaceId: revokedWorkspaceId,
      actorId: revokedActorId,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { website: "https://revoked.example/" },
    });
    const eligibleProfile = await service.patchProfile({
      workspaceId: eligibleWorkspaceId,
      actorId: eligibleActorId,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      patch: { website: "https://eligible.example/" },
    });
    const jobs = new BrandRefreshJobs(connection.db);
    const revoked = await connection.db.transaction((transaction) =>
      jobs.enqueue({
        workspaceId: revokedWorkspaceId,
        actorId: revokedActorId,
        expectedRevision: revokedProfile.profile.revision,
        idempotencyKey: crypto.randomUUID(),
        transaction,
      }),
    );
    await client`DELETE FROM identity_memberships WHERE workspace_id = ${revokedWorkspaceId}::uuid AND user_id = ${revokedActorId}::uuid`;
    const eligible = await connection.db.transaction((transaction) =>
      jobs.enqueue({
        workspaceId: eligibleWorkspaceId,
        actorId: eligibleActorId,
        expectedRevision: eligibleProfile.profile.revision,
        idempotencyKey: crypto.randomUUID(),
        transaction,
      }),
    );
    await client`UPDATE brand_refresh_jobs SET created_at = '2020-01-01T00:00:00Z' WHERE id = ${revoked.jobId!}::uuid`;

    const auth: BrandRefreshRunnerAuth = {
      requireCapability: () =>
        ({ purpose: "brand.jobs.run" }) as ServiceCapability,
      withWorkspaceMutation: async <T>(
        _capability: ServiceCapability,
        job: { workspaceId: string; initiatorUserId: string },
        _role: "member",
        run: (transaction: AppTx) => Promise<T>,
      ) => {
        const membership = await client`
          SELECT 1 FROM identity_memberships
          WHERE workspace_id = ${job.workspaceId}::uuid
            AND user_id = ${job.initiatorUserId}::uuid
        `;
        if (membership.length === 0) throw new Error("membership revoked");
        return connection.db.transaction((transaction) =>
          run(transaction as unknown as AppTx),
        );
      },
    };
    const extractor = vi.fn(async (website: string) => ({
      adapterVersion: "test",
      sourceUrl: website,
      retrievedAt: new Date().toISOString(),
      suggestions: [],
    }));
    const runner = new DurableBrandRefreshRunner(
      jobs,
      extractor,
      Date.now,
      auth,
      async () => undefined,
    );

    expect((await jobs.candidates(1))[0]?.id).toBe(eligible.jobId!);
    await expect(
      runner.run(new Request("https://internal.test"), 1),
    ).resolves.toEqual({ claimed: 1, succeeded: 1, failed: 0, fenced: 0 });
    expect(extractor).toHaveBeenCalledOnce();
    expect(extractor).toHaveBeenCalledWith("https://eligible.example/");
    expect((await jobs.get(revokedWorkspaceId, revoked.jobId!)).status).toBe(
      "queued",
    );
    expect((await jobs.get(eligibleWorkspaceId, eligible.jobId!)).status).toBe(
      "succeeded",
    );
  });
});
