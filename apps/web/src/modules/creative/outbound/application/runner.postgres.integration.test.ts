import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { outboundJobRepository } from "../infrastructure/job-repository";
import * as outboundSchema from "../infrastructure/schema";
import { runOutboundJobs } from "./runner";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);
suite("outbound runner crash recovery on isolated native PostgreSQL", () => {
  const namespace = `outbound_runner_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let first: ReturnType<typeof postgres>;
  let second: ReturnType<typeof postgres>;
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
      throw new Error("Refusing database outside localhost outbound_test*.");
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
    first = postgres(connectionString, options);
    second = postgres(connectionString, options);
    const source = await readFile(
      new URL(
        "../../../../../drizzle/0040_linkedin_outbound.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const statements = source
      .replaceAll('"public".', `"${namespace}".`)
      .split(/-->\s*statement-breakpoint/g)
      .map((statement) => statement.trim())
      .filter((statement) =>
        /CREATE TABLE "(outbound_jobs|outbound_attempts)"/i.test(statement),
      );
    for (const statement of statements) await first.unsafe(statement);
    const schema = { ...sharedSchema, ...outboundSchema };
    firstDb = drizzle(first, { schema }) as AppDb;
    secondDb = drizzle(second, { schema }) as AppDb;
  }, 30_000);

  afterAll(async () => {
    if (first) await first.end({ timeout: 5 });
    if (second) await second.end({ timeout: 5 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 5 });
    }
  });

  it("reconciles a persisted unknown call and never overlaps after its deadline", async () => {
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const jobId = randomUUID();
    const requestId = randomUUID();
    const at = new Date(Date.now() + 5_000);
    const attemptDeadline = new Date(at.getTime() + 10_000);
    const jobDeadline = new Date(at.getTime() + 120_000);
    const leaseToken = randomUUID();
    await firstDb.insert(outboundSchema.outboundJobs).values({
      id: jobId,
      workspaceId,
      actorId,
      prospectId: randomUUID(),
      requestId,
      kind: "context_review",
      state: "running",
      cycle: 1,
      attemptCount: 1,
      fence: 1,
      leaseToken,
      leaseUntil: new Date(at.getTime() - 1),
      deadline: jobDeadline,
      availableAt: new Date(at.getTime() - 1_000),
    });
    await firstDb.insert(outboundSchema.outboundAttempts).values({
      workspaceId,
      actorId,
      jobId,
      ordinal: 1,
      fence: 1,
      attemptKey: requestId,
      state: "dispatched",
      deadline: attemptDeadline,
      providerEvidence: {
        requestKey: requestId,
        providerRequestId: "persisted-provider-request",
        modelVersion: "review-v1",
        settingsVersion: "settings-v1",
      },
    });
    const jobs = outboundJobRepository();
    const calls: string[] = [];
    const context = {
      id: "context-1",
      workspaceId,
      prospectId: "prospect-1",
      facts: [],
      conflicts: [],
    };
    const runAt = async (db: AppDb, now: Date) =>
      runOutboundJobs(
        {
          discoverRunnableIds: (limit, time) =>
            db.transaction((tx) => jobs.runnableIds(tx as AppTx, limit, time)),
          transactions: {
            serviceMutation: async <T>(
              id: string,
              run: (
                tx: AppTx,
                scope: { workspaceId: string; actorId: string },
              ) => Promise<T>,
            ) =>
              db.transaction((tx) =>
                run(tx as AppTx, { workspaceId, actorId }),
              ),
          },
          jobs,
          worker: (tx, lease) =>
            ({
              loadWork: async () => ({
                kind: "context_review" as const,
                context,
                contentDigest: "content-digest",
              }),
              readStagedGeneration: async () => null,
              completeContextReviewUnavailable: async () => {
                calls.push("unavailable");
                await tx
                  .update(outboundSchema.outboundJobs)
                  .set({ state: "failed", leaseToken: null, leaseUntil: null })
                  .where(eq(outboundSchema.outboundJobs.id, lease.jobId));
              },
            }) as never,
          generationProvider: {
            generate: vi.fn(),
            reconcile: vi.fn(),
            cancel: vi.fn(),
          } as never,
          semanticReviewer: {
            review: vi.fn(async () => {
              calls.push("review");
              throw new Error("must not redispatch");
            }),
            reconcile: vi.fn(async () => "unknown" as const),
          } as never,
          billing: {} as never,
          clock: { now: () => now },
          config: {
            generationEnabled: false,
            generatorVersion: "generator-v1",
            generationModelVersion: "generation-v1",
            reviewerModelVersion: "review-v1",
            settingsVersion: "settings-v1",
            promptVersion: "prompt-v1",
            schemaVersion: "schema-v1",
            validatorVersion: "validator-v1",
          },
        },
        1,
      );

    const firstRun = await runAt(firstDb, at);
    expect(firstRun).toMatchObject({ claimed: 1, deferred: 1 });
    expect(calls).toEqual([]);
    const deadlineRun = await runAt(
      secondDb,
      new Date(attemptDeadline.getTime() + 1),
    );
    expect(deadlineRun).toMatchObject({ claimed: 1, needsAttention: 1 });
    expect(calls).toEqual(["unavailable"]);
    const persisted = await secondDb
      .select()
      .from(outboundSchema.outboundAttempts);
    expect(persisted).toMatchObject([
      {
        state: "expired",
        providerEvidence: { providerRequestId: "persisted-provider-request" },
      },
    ]);
    const [job] = await secondDb.select().from(outboundSchema.outboundJobs);
    expect(job).toMatchObject({ state: "failed", fence: 3, leaseToken: null });
  });
});
