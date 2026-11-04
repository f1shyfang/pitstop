import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DatasetAnswer, Intelligence } from "@repo/datasets";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatasetHandler } from "../../../apps/web/src/modules/datasets/handler";
import { corpusStats } from "./corpus";
import { connect, type Database } from "./db";
import { updateMembership } from "./operations";
import { DatasetService } from "./service";
import type { ObjectStore } from "./storage";

const connectionString = process.env.DATASETS_HISTORY_TEST_DATABASE_URL;
const testDatabase = "slowlane_test_history";
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

describe.skipIf(!connectionString)(
  "Dataset history on native PostgreSQL",
  () => {
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    let app: ReturnType<typeof connect>;
    const schema = `dataset_history_${randomUUID().replaceAll("-", "")}`;
    const appName = `dataset-history-${schema.slice(-16)}`;

    beforeAll(async () => {
      if (!connectionString)
        throw new Error("DATASETS_HISTORY_TEST_DATABASE_URL is required.");
      const url = new URL(connectionString);
      if (
        !loopbackHosts.has(url.hostname) ||
        url.pathname !== `/${testDatabase}`
      )
        throw new Error(
          `Dataset history tests require the local ${testDatabase} database.`,
        );

      admin = postgres(connectionString, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: { application_name: appName },
        onnotice: () => {},
      });
      await admin.unsafe(
        "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public",
      );
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      const testOptions = {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `${schema},public`,
          application_name: appName,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      } as const;
      db = postgres(connectionString, testOptions);
      observer = postgres(connectionString, {
        ...testOptions,
        max: 1,
        connection: {
          ...testOptions.connection,
          application_name: `${appName}-observer`,
        },
        onnotice: () => {},
      });
      const migration = (
        await readFile(
          new URL(
            "../../../apps/web/drizzle/0002_wakeful_mongu.sql",
            import.meta.url,
          ),
          "utf8",
        )
      ).replaceAll('"public".', `"${schema}".`);
      for (const statement of migration
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await db.unsafe(statement);
      for (const name of [
        "0017_relay_spending.sql",
        "0018_relay_pricing_validation.sql",
      ]) {
        const migration = (
          await readFile(
            new URL(`../../../apps/web/drizzle/${name}`, import.meta.url),
            "utf8",
          )
        ).replaceAll('"public".', `"${schema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await db.unsafe(statement);
      }

      const appUrl = new URL(connectionString);
      appUrl.searchParams.set("options", `-c search_path=${schema},public`);
      appUrl.searchParams.set("application_name", appName);
      app = connect(appUrl.toString());
    }, 30_000);

    afterAll(async () => {
      if (app) await app.close();
      if (observer) await observer.end({ timeout: 5 });
      if (db) await db.end({ timeout: 5 });
      if (admin) {
        await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await admin.end({ timeout: 5 });
      }
    }, 30_000);

    function deferred<T = void>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((complete) => (resolve = complete));
      return { promise, resolve };
    }

    function intercept(
      base: Database,
      hooks: {
        beforeQuery?: (query: string) => Promise<void>;
        afterQuery?: (query: string) => Promise<void>;
      },
    ): Database {
      return {
        query: async <T extends Record<string, unknown>>(
          query: string,
          params?: unknown[],
        ) => {
          await hooks.beforeQuery?.(query);
          const rows = await base.query<T>(query, params);
          await hooks.afterQuery?.(query);
          return rows;
        },
        transaction: (fn) => base.transaction((tx) => fn(intercept(tx, hooks))),
      };
    }

    function service(database: Database = app.db) {
      return new DatasetService(
        database,
        {} as ObjectStore,
        {} as Intelligence,
        "unused",
        10,
      );
    }

    async function waitForSignal<T>(promise: Promise<T>, label: string) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out waiting for ${label}.`)),
              8_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function seed() {
      const workspaceId = randomUUID();
      const adminId = `admin_${randomUUID()}`;
      const consumerId = `consumer_${randomUUID()}`;
      const postId = randomUUID();
      const recordingId = randomUUID();
      const revisionId = randomUUID();
      await db.begin(async (tx) => {
        await tx`INSERT INTO dataset_workspaces(id,name) VALUES(${workspaceId},'History fixture')`;
        await tx`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES
        (${workspaceId},${adminId},'administrator'),(${workspaceId},${consumerId},'consumer')`;
        await tx`INSERT INTO dataset_recordings
        (id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions,metadata)
        VALUES(${recordingId},${workspaceId},${adminId},'source.json','application/json',1,'fixture/source','approved','ready',
          '{"internalReview":"allowed","externalModel":"allowed","downstreamUse":"allowed"}'::jsonb,
          '{"kind":"jsonl-corpus","sourceRef":"fixture:history","key":"fixture","count":1}'::jsonb)`;
        await tx`INSERT INTO dataset_posts(id,workspace_id) VALUES(${postId},${workspaceId})`;
        await tx`INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
        VALUES(${revisionId},${workspaceId},${postId},
          '{"completeness":"complete","body":"An approved source body","platform":"linkedin","author":"Fixture","handle":"fixture"}'::jsonb,
          '{"topic":"fixture"}'::jsonb,'approved',${adminId})`;
        await tx`UPDATE dataset_posts SET current_revision_id=${revisionId} WHERE id=${postId}`;
        await tx`INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
        VALUES(${workspaceId},${postId},${recordingId},1,'fixture','[]'::jsonb,'[]'::jsonb)`;
      });
      return {
        workspaceId,
        adminId,
        consumerId,
        postId,
        recordingId,
        revisionId,
      };
    }

    function answer(fixture: Awaited<ReturnType<typeof seed>>): DatasetAnswer {
      return {
        status: "answered",
        statements: [{ text: "Fixture answer", sourceIds: ["S1"] }],
        sources: [
          {
            sourceId: "S1",
            postId: fixture.postId,
            revisionId: fixture.revisionId,
            platform: "linkedin",
            author: "stale value",
            body: "stale value",
            truncated: false,
          },
        ],
        model: "fixture",
        promptVersion: "fixture",
        usage: null,
      };
    }

    async function waitForActivity(queryPattern: string) {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const [row] = await observer`
        SELECT pid, pg_blocking_pids(pid) AS blockers
        FROM pg_stat_activity
        WHERE application_name=${appName} AND state='active'
          AND query ILIKE ${`%${queryPattern}%`}
          AND cardinality(pg_blocking_pids(pid)) > 0
        LIMIT 1
      `;
        if (row) return row;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(
        `Timed out waiting for a blocked ${queryPattern} statement.`,
      );
    }

    async function drain(operations: Promise<unknown>[]) {
      await Promise.allSettled(operations);
    }

    it("lets citation hydration overlap corpus statistics while permission writers still wait", async () => {
      const fixture = await seed();
      await db`UPDATE dataset_recordings SET metadata='{"kind":"jsonl-corpus","sourceRef":"fixture"}'::jsonb WHERE id=${fixture.recordingId}`;
      const started = deferred(),
        release = deferred();
      const operations: Promise<unknown>[] = [];
      try {
        const statistics = corpusStats(
          service(
            intercept(app.db, {
              beforeQuery: async (query) => {
                if (query.includes("AS index_busy")) {
                  started.resolve();
                  await release.promise;
                }
              },
            }),
          ),
          fixture.consumerId,
          fixture.workspaceId,
          fixture.recordingId,
        );
        operations.push(statistics);
        await waitForSignal(
          started.promise,
          "statistics after its workspace lock",
        );
        const hydration = service().readAnswer(
          fixture.consumerId,
          fixture.workspaceId,
          answer(fixture),
        );
        operations.push(hydration);
        await waitForSignal(
          hydration,
          "citation hydration overlapping statistics",
        );
        const revoke = service().permissions(
          fixture.adminId,
          fixture.recordingId,
          {
            expectedVersion: 1,
            permissions: {
              internalReview: "allowed",
              externalModel: "allowed",
              downstreamUse: "denied",
            },
            reason: "Source use withdrawn",
          },
        );
        operations.push(revoke);
        await waitForActivity("FOR UPDATE");
        release.resolve();
        expect((await statistics).imported).toBe(1);
        await revoke;
        await expect(
          service().readAnswer(
            fixture.consumerId,
            fixture.workspaceId,
            answer(fixture),
          ),
        ).rejects.toMatchObject({ code: "ANSWER_STALE" });
      } finally {
        release.resolve();
        await drain(operations);
      }
    }, 15000);

    it("allows concurrent authorized hydration, waits for revocation, then rejects the revoked source", async () => {
      const fixture = await seed();
      const barriers = [deferred(), deferred()];
      const reached = [deferred(), deferred()];
      const operations: Promise<unknown>[] = [];
      const reader = (index: number) => {
        const database = intercept(app.db, {
          beforeQuery: async (query) => {
            if (
              query.includes("SELECT * FROM eligible WHERE workspace_id=$1")
            ) {
              reached[index].resolve();
              await barriers[index].promise;
            }
          },
        });
        return service(database).readAnswer(
          fixture.consumerId,
          fixture.workspaceId,
          answer(fixture),
        );
      };
      try {
        const first = reader(0);
        const second = reader(1);
        operations.push(first, second);
        await Promise.all(
          reached.map(({ promise }) =>
            waitForSignal(promise, "both readers at source hydration"),
          ),
        );
        const revoke = service().permissions(
          fixture.adminId,
          fixture.recordingId,
          {
            expectedVersion: 1,
            permissions: {
              internalReview: "allowed",
              externalModel: "allowed",
              downstreamUse: "denied",
            },
            reason: "Source use withdrawn",
          },
        );
        operations.push(revoke);
        await waitForActivity("FOR UPDATE");
        for (const barrier of barriers) barrier.resolve();
        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(firstResult.sources[0].body).toBe("An approved source body");
        expect(secondResult.sources[0].body).toBe("An approved source body");
        await revoke;
        await expect(
          service().readAnswer(
            fixture.consumerId,
            fixture.workspaceId,
            answer(fixture),
          ),
        ).rejects.toMatchObject({ code: "ANSWER_STALE" });
      } finally {
        for (const barrier of barriers) barrier.resolve();
        await drain(operations);
      }
    }, 30_000);

    it("lets saved history finish while usage and corpus pollers are held in their reads", async () => {
      const fixture = await seed();
      const barriers = [deferred(), deferred()];
      const reached = [deferred(), deferred()];
      const operations: Promise<unknown>[] = [];
      const pollerDatabase = (index: number) =>
        intercept(app.db, {
          beforeQuery: async (query) => {
            const target =
              index === 0
                ? query.includes("SELECT calls,call_limit FROM dataset_budget")
                : query.includes("SELECT *, COALESCE((metadata->'indexLease'");
            if (target) {
              reached[index].resolve();
              await barriers[index].promise;
            }
          },
        });
      try {
        const usage = service(pollerDatabase(0)).usage(
          fixture.consumerId,
          fixture.workspaceId,
        );
        const stats = corpusStats(
          service(pollerDatabase(1)),
          fixture.consumerId,
          fixture.workspaceId,
          fixture.recordingId,
        );
        operations.push(usage, stats);
        await Promise.all(
          reached.map(({ promise }) =>
            waitForSignal(promise, "both pollers at their reads"),
          ),
        );

        const history = service().readAnswer(
          fixture.consumerId,
          fixture.workspaceId,
          answer(fixture),
        );
        operations.push(history);
        const result = await waitForSignal(
          history,
          "saved history with both pollers held",
        );
        expect(result.sources[0].body).toBe("An approved source body");
      } finally {
        for (const barrier of barriers) barrier.resolve();
        await drain(operations);
      }
    }, 30_000);

    it("lets saved history finish while GET corpora holds source enumeration", async () => {
      const fixture = await seed();
      const reached = deferred();
      const release = deferred();
      const operations: Promise<unknown>[] = [];
      const handler = createDatasetHandler({
        service: () =>
          service(
            intercept(app.db, {
              beforeQuery: async (query) => {
                if (
                  query.includes(
                    "SELECT id FROM dataset_recordings WHERE workspace_id=$1 AND deleted_at IS NULL",
                  )
                ) {
                  reached.resolve();
                  await release.promise;
                }
              },
            }),
          ),
        user: async () => fixture.consumerId,
      });
      try {
        const response = handler(
          new Request(
            `https://app.test/api/datasets/corpora?workspaceId=${fixture.workspaceId}`,
          ),
          ["corpora"],
        );
        operations.push(response);
        await waitForSignal(reached.promise, "GET corpora source enumeration");

        const history = service().readAnswer(
          fixture.consumerId,
          fixture.workspaceId,
          answer(fixture),
        );
        operations.push(history);
        const result = await waitForSignal(
          history,
          "saved history while GET corpora is held",
        );
        expect(result.sources[0].body).toBe("An approved source body");
        release.resolve();
        const completedResponse = await response;
        expect(completedResponse.status).toBe(200);
        expect((await completedResponse.json()).items).toHaveLength(1);
      } finally {
        release.resolve();
        await drain(operations);
      }
    }, 30_000);

    it("checks membership after a writer-first revocation commits", async () => {
      const fixture = await seed();
      const locked = deferred();
      const releaseWriter = deferred();
      const readerStarted = deferred();
      const operations: Promise<unknown>[] = [];
      const writerService = service(
        intercept(app.db, {
          afterQuery: async (query) => {
            if (query.includes("FOR UPDATE") && !lockedDone) {
              lockedDone = true;
              locked.resolve();
              await releaseWriter.promise;
            }
          },
        }),
      );
      let lockedDone = false;
      try {
        const revoke = updateMembership(
          writerService,
          fixture.adminId,
          fixture.workspaceId,
          fixture.consumerId,
          {
            role: "consumer",
            enabled: false,
            expectedVersion: 1,
          },
        );
        operations.push(revoke);
        await waitForSignal(locked.promise, "writer workspace lock");
        const read = service(
          intercept(app.db, {
            beforeQuery: async (query) => {
              if (query.includes("FOR SHARE")) readerStarted.resolve();
            },
          }),
        ).readAnswer(fixture.consumerId, fixture.workspaceId, answer(fixture));
        operations.push(read);
        await waitForSignal(
          readerStarted.promise,
          "reader workspace lock attempt",
        );
        await waitForActivity("FOR SHARE");
        releaseWriter.resolve();
        await revoke;
        await expect(read).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        releaseWriter.resolve();
        await drain(operations);
      }
    }, 30_000);

    it("keeps generic scope mutations exclusive", async () => {
      const fixture = await seed();
      const firstLocked = deferred();
      const releaseFirst = deferred();
      const secondStarted = deferred();
      const operations: Promise<unknown>[] = [];
      let firstLock = true;
      const firstService = service(
        intercept(app.db, {
          afterQuery: async (query) => {
            if (query.includes("FOR UPDATE") && firstLock) {
              firstLock = false;
              firstLocked.resolve();
              await releaseFirst.promise;
            }
          },
        }),
      );
      const secondService = service(
        intercept(app.db, {
          beforeQuery: async (query) => {
            if (query.includes("FOR UPDATE")) secondStarted.resolve();
          },
        }),
      );
      try {
        const mutate = (target: DatasetService, suffix: string) =>
          target.scope(
            fixture.consumerId,
            fixture.workspaceId,
            "consumer",
            async (tx) => {
              await tx.query(
                "UPDATE dataset_workspaces SET epoch=epoch+1 WHERE id=$1",
                [fixture.workspaceId],
              );
              return suffix;
            },
          );
        const first = mutate(firstService, "first");
        operations.push(first);
        await waitForSignal(
          firstLocked.promise,
          "first mutation workspace lock",
        );
        const second = mutate(secondService, "second");
        operations.push(second);
        await waitForSignal(
          secondStarted.promise,
          "second mutation workspace lock attempt",
        );
        await waitForActivity("FOR UPDATE");
        releaseFirst.resolve();
        expect(await Promise.all([first, second])).toEqual(["first", "second"]);
        const [row] =
          await db`SELECT epoch FROM dataset_workspaces WHERE id=${fixture.workspaceId}`;
        expect(row.epoch).toBe(2);
      } finally {
        releaseFirst.resolve();
        await drain(operations);
      }
    }, 30_000);
  },
);
