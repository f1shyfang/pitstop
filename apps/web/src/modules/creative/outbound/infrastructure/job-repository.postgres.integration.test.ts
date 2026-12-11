import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { outboundJobRepository } from "./job-repository";
import * as outboundSchema from "./schema";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);

suite("outbound job repository on native PostgreSQL", () => {
  const namespace = `outbound_jobs_test_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let firstClient: ReturnType<typeof postgres>;
  let secondClient: ReturnType<typeof postgres>;
  let firstDb: AppDb;
  let secondDb: AppDb;

  beforeAll(async () => {
    if (!connectionString)
      throw new Error("OUTBOUND_TEST_DATABASE_URL is required.");
    const url = new URL(connectionString);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
    )
      throw new Error(
        "Refusing database. Use an explicit local outbound_test* database.",
      );
    admin = postgres(connectionString, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
    });
    await admin.unsafe(`create schema "${namespace}"`);
    const options = {
      max: 2,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: namespace,
        statement_timeout: 10_000,
        lock_timeout: 5_000,
      },
    } as const;
    firstClient = postgres(connectionString, options);
    secondClient = postgres(connectionString, options);
    const create = await readFile(
      new URL(
        "../../../../../drizzle/0046_linkedin_outbound.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const fragments = create
      .replaceAll('"public".', `"${namespace}".`)
      .split(/-->\s*statement-breakpoint/g)
      .map((part) => part.trim())
      .filter(Boolean);
    const jobs = fragments.filter((statement) =>
      /CREATE TABLE "(outbound_jobs|outbound_attempts)"/i.test(statement),
    );
    for (const statement of jobs) await firstClient.unsafe(statement);
    const schema = { ...sharedSchema, ...outboundSchema };
    firstDb = drizzle(firstClient, { schema }) as AppDb;
    secondDb = drizzle(secondClient, { schema }) as AppDb;
  }, 30_000);

  afterAll(async () => {
    if (firstClient) await firstClient.end({ timeout: 5 });
    if (secondClient) await secondClient.end({ timeout: 5 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 5 });
    }
  });

  it("serializes concurrent claims and fences stale completion after restart", async () => {
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const jobId = randomUUID();
    await firstDb.insert(outboundSchema.outboundJobs).values({
      id: jobId,
      workspaceId,
      actorId,
      prospectId: randomUUID(),
      requestId: randomUUID(),
      kind: "validation",
      state: "queued",
      cycle: 1,
      attemptCount: 0,
      fence: 0,
      deadline: new Date(Date.now() + 120_000),
      availableAt: new Date(Date.now() - 1_000),
    });
    let ids = 0;
    const repository = outboundJobRepository({
      next: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    });
    const [left, right] = await Promise.all([
      firstDb.transaction((tx) =>
        repository.claim(tx as AppTx, jobId, new Date()),
      ),
      secondDb.transaction((tx) =>
        repository.claim(tx as AppTx, jobId, new Date()),
      ),
    ]);
    const owner = left ?? right;
    expect(owner).toMatchObject({ fence: 1, state: "running" });
    expect(Number(Boolean(left)) + Number(Boolean(right))).toBe(1);

    const attempt = await firstDb.transaction((tx) =>
      repository.prepareAttempt(tx as AppTx, owner!, new Date()),
    );
    expect(attempt).toMatchObject({ ordinal: 1, fence: 1 });
    await firstDb.transaction(async (tx) => {
      expect(
        await repository.markDispatched(tx as AppTx, owner!, attempt!.key),
      ).toBe(true);
      expect(
        await repository.saveProviderEvidence(
          tx as AppTx,
          owner!,
          attempt!.key,
          {
            requestKey: attempt!.key,
            providerRequestId: "provider-evidence-1",
            modelVersion: "reviewer-v1",
            settingsVersion: "settings-v1",
          },
        ),
      ).toBe(true);
    });
    const reclaimer = await secondDb.transaction((tx) =>
      repository.claim(
        tx as AppTx,
        jobId,
        new Date(owner!.deadline.getTime() + 1),
      ),
    );
    expect(reclaimer).toMatchObject({ fence: 2, state: "running" });
    await secondDb.transaction(async (tx) => {
      expect(
        await repository.fenceCompletion(
          tx as AppTx,
          jobId,
          owner!.fence,
          owner!.leaseToken!,
        ),
      ).toBe(false);
      expect(
        await repository.fenceCompletion(
          tx as AppTx,
          jobId,
          reclaimer!.fence,
          reclaimer!.leaseToken!,
        ),
      ).toBe(true);
      expect(await repository.attemptRecords(tx as AppTx, jobId)).toMatchObject(
        [
          {
            ordinal: 1,
            fence: 1,
            state: "dispatched",
            providerEvidence: { providerRequestId: "provider-evidence-1" },
          },
        ],
      );
    });
  });

  it("keeps the three-attempt budget across persisted retries and lease generations", async () => {
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const jobId = randomUUID();
    const started = new Date(Date.now() + 1_000);
    await firstDb.insert(outboundSchema.outboundJobs).values({
      id: jobId,
      workspaceId,
      actorId,
      prospectId: randomUUID(),
      requestId: randomUUID(),
      kind: "validation",
      state: "queued",
      cycle: 1,
      attemptCount: 0,
      fence: 0,
      deadline: new Date(started.getTime() + 120_000),
      availableAt: started,
    });
    let ids = 0;
    const repository = outboundJobRepository({
      next: () => `10000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    });
    const retryTimes = [0, 1, 2].map(
      (step) => new Date(started.getTime() + step * 1_000),
    );
    let lastClaim: Awaited<ReturnType<typeof repository.claim>> = null;
    for (const [ordinal, time] of retryTimes.entries()) {
      const claimed = await firstDb.transaction((tx) =>
        repository.claim(tx as AppTx, jobId, time),
      );
      expect(claimed?.fence).toBe(ordinal + 1);
      const attempt = await firstDb.transaction((tx) =>
        repository.prepareAttempt(tx as AppTx, claimed!, time),
      );
      expect(attempt).toMatchObject({
        ordinal: ordinal + 1,
        fence: ordinal + 1,
      });
      expect(
        await firstDb.transaction((tx) =>
          repository.recordAttemptState(
            tx as AppTx,
            claimed!,
            attempt!.key,
            "failed",
          ),
        ),
      ).toBe(true);
      await firstDb.transaction((tx) =>
        repository.transition(
          tx as AppTx,
          claimed!,
          "queued",
          new Date(time.getTime() + 1),
        ),
      );
      lastClaim = claimed;
    }
    expect(lastClaim).not.toBeNull();
    const fourthClaim = await firstDb.transaction((tx) =>
      repository.claim(
        tx as AppTx,
        jobId,
        new Date(retryTimes[2]!.getTime() + 2),
      ),
    );
    expect(fourthClaim?.fence).toBe(4);
    expect(
      await firstDb.transaction((tx) =>
        repository.prepareAttempt(
          tx as AppTx,
          fourthClaim!,
          new Date(retryTimes[2]!.getTime() + 2),
        ),
      ),
    ).toBeNull();
    const attempts = await firstDb.transaction((tx) =>
      repository.attemptRecords(tx as AppTx, jobId),
    );
    expect(
      attempts.map((attempt) => [
        attempt.ordinal,
        attempt.fence,
        attempt.state,
      ]),
    ).toEqual([
      [1, 1, "transient_failed"],
      [2, 2, "transient_failed"],
      [3, 3, "transient_failed"],
    ]);
  });
});
