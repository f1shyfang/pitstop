import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import { installPilotPolicyInTransaction } from "@/modules/billing/application/pilot-service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import type { PrivateObjectStoragePort } from "../../application/media-service";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { sharedCreativeIdentity } from "../shared-identity";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { createCreativeMediaQuotaTerminalReconciler } from "./media-storage-quota-facade";
import { createPostgresMediaRecoveryRepository } from "./postgres-media-recovery-repository";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createRequestMediaQuota } from "./request-media-quota";

const fixture = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkId: "",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  getDb: () => {
    if (!fixture.db) throw new Error("fixture database unavailable");
    return fixture.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkId,
    sessionId: "native-pilot-session",
  }),
}));
const nativeUrl = process.env.PILOT_CREATIVE_TEST_DATABASE_URL;

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe.skipIf(!nativeUrl)(
  "native pilot Creative default binding and real Identity",
  () => {
    const namespace = `creative_pilot_${randomUUID().replaceAll("-", "")}`;
    const requestApplicationName = `${namespace}_request`;
    let client: ReturnType<typeof postgres>;
    let db: AppDb;
    const oldEnv = {
      origin: process.env.APP_ORIGIN,
      token: process.env.INTERNAL_JOB_TOKEN,
      scopes: process.env.INTERNAL_JOB_SCOPES,
    };
    let billing: ReturnType<typeof createBillingConsumerRuntime>;
    beforeAll(async () => {
      if (!nativeUrl) throw new Error("Native fixture URL is missing.");
      const url = new URL(nativeUrl);
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        !/^\/test_[a-zA-Z0-9_]+$/.test(url.pathname)
      )
        throw new Error(
          "Only the allocated local Creative pilot fixture is allowed.",
        );
      client = postgres(nativeUrl, {
        max: 2,
        connection: {
          search_path: `${namespace},public`,
          application_name: requestApplicationName,
        },
        onnotice: () => {},
      });
      await client.unsafe(`CREATE SCHEMA ${namespace}`);
      await client.unsafe(
        "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
      );
      const journal = JSON.parse(
        await readFile("drizzle/meta/_journal.json", "utf8"),
      ) as { entries: { tag: string }[] };
      if (!journal.entries.some((entry) => entry.tag.startsWith("0014_")))
        throw new Error(
          "Canonical pilot storage migration must be installed before this native proof.",
        );
      for (const entry of journal.entries) {
        const source = (await readFile(`drizzle/${entry.tag}.sql`, "utf8"))
          .replaceAll('"public".', `"${namespace}".`)
          .replaceAll("public.", `${namespace}.`);
        try {
          await client.unsafe(source);
        } catch (error) {
          const detail = error as {
            position?: string;
            message?: string;
            where?: string;
          };
          const offset = Number(detail.position);
          throw new Error(
            `${entry.tag} ${detail.message} ${detail.where ?? ""} ${source.slice(Math.max(0, offset - 160), offset + 160)}`,
            { cause: error },
          );
        }
      }
      db = drizzle(client, { schema });
      fixture.db = db;
      billing = createBillingConsumerRuntime({});
      process.env.APP_ORIGIN = "https://pilot.test.invalid";
      process.env.INTERNAL_JOB_TOKEN =
        "native-creative-pilot-service-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
      await db.transaction((tx) => installPilotPolicyInTransaction(tx));
    }, 60000);
    afterAll(async () => {
      if (client) {
        await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
        await client.end();
      }
      fixture.db = undefined;
      for (const [key, value] of Object.entries({
        APP_ORIGIN: oldEnv.origin,
        INTERNAL_JOB_TOKEN: oldEnv.token,
        INTERNAL_JOB_SCOPES: oldEnv.scopes,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    async function workspace(enroll = true) {
      const actorId = randomUUID(),
        id = randomUUID();
      fixture.clerkId = `native-${randomUUID()}`;
      await client`INSERT INTO users(id,email,clerk_user_id) VALUES(${actorId},${`${actorId}@fixture.invalid`},${fixture.clerkId})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${id},'Pilot fixture',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${id},${actorId})`;
      });
      const actor = await requireActor();
      if (enroll) {
        const result = await enrollWorkspaceOwnerInFreePilot(
          actor,
          id,
          randomUUID(),
        );
        expect(result.meters["storage.bytes"].limit).toBe("1073741824");
      }
      const request = (
        path: string,
        body?: unknown,
        extraHeaders: Record<string, string> = {},
      ) =>
        new Request(
          `https://pilot.test.invalid/api/workspaces/${id}/creative/${path}`,
          {
            method: body === undefined ? "GET" : "POST",
            headers: {
              origin: "https://pilot.test.invalid",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              ...extraHeaders,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
        );
      const quota = createRequestMediaQuota({
        request: request("uploads"),
        identity: sharedCreativeIdentity,
        billing,
      });
      return { id, actor, actorId, quota, request };
    }
    async function intent(
      scope: Awaited<ReturnType<typeof workspace>>,
      bytes = 10,
    ) {
      const id = randomUUID();
      await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES(${id},${scope.id},${scope.actorId},${`creative/private/${scope.id}/uploads/${id}`},'library',${bytes},clock_timestamp()-interval '1 second')`;
      const held = await scope.quota.reserve({
        workspaceId: scope.id,
        actorId: scope.actorId,
        reservationKey: `creative:upload:${id}`,
        bytes,
      });
      return { id, reservationId: held.id };
    }
    function storage(receipt?: string): PrivateObjectStoragePort {
      const unused = async (): Promise<never> => {
        throw new Error("Unused deterministic storage fixture operation.");
      };
      const token = "native-pilot-upload-token";
      return {
        issueRead: unused,
        putImmutable: unused,
        immutableKey() {
          throw new Error("unused");
        },
        readImmutable: unused,
        readRange: unused,
        readRangeImmutable: unused,
        recoverMultipart: unused,
        async remove() {
          return { providerRequestId: receipt };
        },
        uploadKey: ({ workspaceId, uploadId }) =>
          `creative/private/${workspaceId}/uploads/${uploadId}`,
        async begin({ workspaceId, uploadId }) {
          return {
            objectKey: `creative/private/${workspaceId}/uploads/${uploadId}`,
            multipartUploadId: "fixture-multipart",
            partSize: 8388608,
            expectedParts: 1,
            parts: [
              {
                partNumber: 1,
                url: "https://storage.test.invalid/part",
                headers: {},
              },
            ],
            storageOrigin: "https://storage.test.invalid",
            uploadToken: token,
            uploadTokenHash: createHash("sha256").update(token).digest("hex"),
          };
        },
        async sealAndReadForVerification() {
          return {
            bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
            objectVersion: "fixture-object-version",
          };
        },
      };
    }
    const probe = {
      async inspect() {
        return {
          kind: "image" as const,
          mime: "image/png" as const,
          width: 2,
          height: 2,
        };
      },
    };
    function recovery() {
      const access = createAppMediaRecoverySql({
        database: db,
        authorizeCapability: () => serviceCapabilityForCli("creative.jobs.run"),
      });
      const sql = {
        unsafe: <T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) => client.unsafe<T[]>(query, values as never),
        begin: <T>(
          run: (tx: {
            unsafe: <R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) => Promise<R[]>;
          }) => Promise<T>,
        ) =>
          client.begin(async (tx) =>
            run({
              unsafe: <R extends Record<string, unknown>>(
                query: string,
                values: readonly unknown[] = [],
              ) => tx.unsafe<R[]>(query, values as never),
            }),
          ) as Promise<T>,
      };
      const repository = createPostgresMediaRecoveryRepository(
        sql,
        access,
        createCreativeMediaQuotaTerminalReconciler(billing),
        billing,
      );
      return repository;
    }
    it("pins the actual opening source and runs public upload/finalize without commercial rows", async () => {
      const expected = JSON.parse(
        await readFile(
          new URL("./pilot-storage-opening-source.json", import.meta.url),
          "utf8",
        ),
      ) as { sha256: string };
      expect(
        createHash("sha256")
          .update(
            await readFile(
              new URL("./pilot-storage-opening.ts", import.meta.url),
            ),
          )
          .digest("hex"),
      ).toBe(expected.sha256);
      const scope = await workspace();
      expect(await client`SELECT id FROM billing_accounts`).toHaveLength(0);
      const handlers = createMediaHandlers({
        logError(error) {
          throw error;
        },
        identity: sharedCreativeIdentity,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        media: { storage: storage(), probe },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
      const idempotencyKey = randomUUID();
      const begin = await handlers.uploads.POST(
        scope.request(
          "uploads",
          {
            context: "product_image",
            declaredBytes: 10,
          },
          { "Idempotency-Key": idempotencyKey },
        ),
      );
      expect(begin.status).toBe(201);
      const session = (await begin.json()).data;
      const finalize = await handlers.finalize.POST(
        scope.request(`media/${session.uploadId}/finalize`, {
          uploadToken: session.uploadToken,
          parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
        }),
        { params: Promise.resolve({ mediaId: session.uploadId }) },
      );
      expect(finalize.status).toBe(200);
      expect(
        await client`SELECT quota_ledger_family,status,quota_state FROM creative_media WHERE id=${session.uploadId}`,
      ).toEqual([
        {
          quota_ledger_family: "pilot",
          status: "ready",
          quota_state: "committed",
        },
      ]);
      expect(
        await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ used: "10", held: "0" }]);
    });
    it("preflights the pilot prefix before locking existing upload evidence on same-key replay", async () => {
      const scope = await workspace();
      const idempotencyKey = randomUUID();
      const resumedToken = "native-pilot-upload-token-resumed";
      const resume = vi.fn(
        async (
          input: Parameters<PrivateObjectStoragePort["begin"]>[0] & {
            objectKey: string;
            multipartUploadId: string;
          },
        ) => ({
          objectKey: input.objectKey,
          multipartUploadId: input.multipartUploadId,
          partSize: 8388608,
          expectedParts: 1,
          parts: [
            {
              partNumber: 1,
              url: "https://storage.test.invalid/part",
              headers: {},
            },
          ],
          storageOrigin: "https://storage.test.invalid",
          uploadToken: resumedToken,
          uploadTokenHash: createHash("sha256")
            .update(resumedToken)
            .digest("hex"),
        }),
      );
      const uploadStorage = Object.assign(storage(), { resume });
      const beginStorage = vi.spyOn(uploadStorage, "begin");
      const handlers = createMediaHandlers({
        logError(error) {
          throw error;
        },
        identity: sharedCreativeIdentity,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        media: { storage: uploadStorage, probe },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
      const firstResponse = await handlers.uploads.POST(
        scope.request(
          "uploads",
          { context: "product_image", declaredBytes: 10 },
          { "Idempotency-Key": idempotencyKey },
        ),
      );
      expect(firstResponse.status).toBe(201);
      const firstSession = (await firstResponse.json()).data;

      const observer = postgres(nativeUrl!, {
        max: 1,
        connection: {
          search_path: `${namespace},public`,
          application_name: `${namespace}_observer`,
        },
      });
      const prefixLocker = postgres(nativeUrl!, {
        max: 1,
        connection: {
          search_path: `${namespace},public`,
          application_name: `${namespace}_prefix_locker`,
        },
      });
      let releasePrefix!: () => void;
      let markPrefixAcquired!: () => void;
      const prefixHeld = new Promise<void>((resolve) => {
        releasePrefix = resolve;
      });
      const prefixAcquired = new Promise<void>((resolve) => {
        markPrefixAcquired = resolve;
      });
      let lockerTransaction: Promise<unknown> | undefined;
      let retryPromise: Promise<Response> | undefined;
      let scenarioFailure: unknown;
      let cleanupFailure: unknown;
      let scenarioFailed = false;
      let cleanupFailed = false;
      try {
        const [lockerIdentity] = await prefixLocker.unsafe<{ pid: number }[]>(
          "SELECT pg_backend_pid()::int AS pid",
        );
        const lockerPid = lockerIdentity.pid;
        const activeLockerTransaction = prefixLocker.begin(async (tx) => {
          const [grant] = await tx.unsafe<{ id: string }[]>(
            "SELECT id FROM billing_pilot_grants WHERE workspace_id=$1",
            [scope.id],
          );
          if (!grant) throw new Error("The enrolled pilot grant disappeared.");
          await tx.unsafe(
            "SELECT id FROM billing_pilot_grants WHERE id=$1 FOR UPDATE",
            [grant.id],
          );
          await tx.unsafe(
            "SELECT grant_id,meter FROM billing_pilot_usage WHERE grant_id=$1 AND workspace_id=$2 ORDER BY meter FOR UPDATE",
            [grant.id, scope.id],
          );
          markPrefixAcquired();
          await prefixHeld;
        });
        lockerTransaction = activeLockerTransaction;
        await withTimeout(
          Promise.race([
            prefixAcquired,
            activeLockerTransaction.then(() => {
              throw new Error(
                "Native pilot prefix transaction exited before acquiring its lock.",
              );
            }),
          ]),
          5_000,
          "Native fixture did not acquire the pilot grant and usage locks.",
        );

        const activeRetry = handlers.uploads.POST(
          scope.request(
            "uploads",
            { context: "product_image", declaredBytes: 10 },
            { "Idempotency-Key": idempotencyKey },
          ),
        );
        retryPromise = activeRetry;
        void activeRetry.catch(() => undefined);
        const deadline = Date.now() + 5_000;
        let blockedPid: number | undefined;
        while (Date.now() < deadline && blockedPid === undefined) {
          const waiters = await observer.unsafe<
            { pid: number; query: string; blocking_pids: number[] }[]
          >(
            "SELECT pid,query,pg_blocking_pids(pid) AS blocking_pids FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'",
            [requestApplicationName],
          );
          const blocked = waiters.find((waiter) =>
            waiter.blocking_pids.includes(lockerPid),
          );
          if (blocked) {
            expect(blocked.query.toLowerCase()).toContain(
              "billing_pilot_grants",
            );
            blockedPid = blocked.pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blockedPid).toBeDefined();

        await observer.begin(async (tx) => {
          await tx`SELECT id FROM creative_media WHERE id=${firstSession.uploadId} FOR UPDATE NOWAIT`;
        });
        releasePrefix();
        await withTimeout(
          activeLockerTransaction,
          5_000,
          "Native pilot prefix lock did not release.",
        );
        const resumedResponse = await withTimeout(
          activeRetry,
          5_000,
          "Same-key pilot retry did not resume.",
        );
        expect(resumedResponse.status).toBe(200);
        const resumedSession = (await resumedResponse.json()).data;
        expect(resumedSession.uploadId).toBe(firstSession.uploadId);
        expect(resumedSession.uploadToken).toBe(resumedToken);
        expect(resumedSession.uploadToken).not.toBe(firstSession.uploadToken);
        expect(beginStorage).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalledWith(
          expect.objectContaining({
            objectKey: `creative/private/${scope.id}/uploads/${firstSession.uploadId}`,
            multipartUploadId: "fixture-multipart",
          }),
        );
        const mediaRows =
          await client`SELECT id,reservation_id,quota_ledger_family,multipart_upload_id FROM creative_media WHERE workspace_id=${scope.id}`;
        expect(mediaRows).toMatchObject([
          {
            id: firstSession.uploadId,
            reservation_id: expect.any(String),
            quota_ledger_family: "pilot",
            multipart_upload_id: "fixture-multipart",
          },
        ]);
        expect(
          await client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${scope.id} AND idempotency_key=${`creative:upload:${firstSession.uploadId}`}`,
        ).toHaveLength(1);
        expect(
          await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ used: "0", held: "10" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.media.upload.begin' AND target_id=${firstSession.uploadId}`,
        ).toHaveLength(1);
      } catch (error: unknown) {
        scenarioFailure = error;
        scenarioFailed = true;
      } finally {
        releasePrefix();
        try {
          const cleanup = await Promise.allSettled([
            ...(lockerTransaction
              ? [
                  withTimeout(
                    lockerTransaction.catch(() => undefined),
                    5_000,
                    "Native pilot prefix locker cleanup timed out.",
                  ),
                ]
              : []),
            ...(retryPromise
              ? [
                  withTimeout(
                    retryPromise.catch(() => undefined),
                    5_000,
                    "Native pilot retry cleanup timed out.",
                  ),
                ]
              : []),
          ]);
          const failure = cleanup.find(
            (result) => result.status === "rejected",
          );
          if (failure?.status === "rejected") {
            cleanupFailure = failure.reason;
            cleanupFailed = true;
          }
        } catch (error: unknown) {
          cleanupFailure = error;
          cleanupFailed = true;
        }
        try {
          const closed = await Promise.allSettled([
            prefixLocker.end({ timeout: 2 }),
            observer.end({ timeout: 2 }),
          ]);
          const closeFailure = closed.find(
            (result) => result.status === "rejected",
          );
          if (!cleanupFailed && closeFailure?.status === "rejected") {
            cleanupFailure = closeFailure.reason;
            cleanupFailed = true;
          }
        } catch (error: unknown) {
          if (!cleanupFailed) {
            cleanupFailure = error;
            cleanupFailed = true;
          }
        }
      }
      if (scenarioFailed && cleanupFailed) {
        throw new AggregateError(
          [scenarioFailure, cleanupFailure],
          "Native pilot replay failed and cleanup also failed.",
        );
      }
      if (scenarioFailed) throw scenarioFailure;
      if (cleanupFailed) throw cleanupFailure;
    });

    it("does not turn missing commercial authority into a pilot grant or fallback hold", async () => {
      const scope = await workspace(false),
        id = randomUUID();
      await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES(${id},${scope.id},${scope.actorId},${`creative/private/${scope.id}/uploads/${id}`},'library',10,now()+interval '1 day')`;
      await expect(
        scope.quota.reserve({
          workspaceId: scope.id,
          actorId: scope.actorId,
          reservationKey: `creative:upload:${id}`,
          bytes: 10,
        }),
      ).rejects.toThrow();
      expect(
        await client`SELECT id FROM billing_pilot_grants WHERE workspace_id=${scope.id}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${scope.id}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT quota_ledger_family,reservation_id FROM creative_media WHERE id=${id}`,
      ).toEqual([{ quota_ledger_family: null, reservation_id: null }]);
    });
    it.each([201, 10001])(
      "scans %i real rows and rolls back unresolved opening enrollment",
      async (count) => {
        const scope = await workspace(false);
        await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) SELECT id,${scope.id},${scope.actorId},'creative/private/'||${scope.id}||'/uploads/'||id::text,'library',10,now()+interval '1 day' FROM (SELECT gen_random_uuid() id FROM generate_series(1,${count})) objects`;
        await expect(
          enrollWorkspaceOwnerInFreePilot(scope.actor, scope.id, randomUUID()),
        ).rejects.toThrow();
        expect(
          await client`SELECT id FROM billing_pilot_grants WHERE workspace_id=${scope.id}`,
        ).toHaveLength(0);
        expect(
          await client`SELECT id FROM identity_operations WHERE result_workspace_id=${scope.id}`,
        ).toHaveLength(0);
        expect(
          await client`SELECT workspace_id FROM billing_pilot_actor_slots WHERE workspace_id=${scope.id}`,
        ).toHaveLength(0);
      },
    );
    it("recovers verified capture with fresh Identity and retains unknown-delete bytes after revocation", async () => {
      const scope = await workspace();
      const storageUpdatedAt = "2099-01-01T00:00:00Z";
      await client`UPDATE billing_pilot_usage
        SET updated_at=${storageUpdatedAt}::timestamptz,version=version+1
        WHERE workspace_id=${scope.id} AND meter='storage.bytes'`;
      const upload = await intent(scope);
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='verified-object',multipart_state='complete' WHERE id=${upload.id}`;
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage(),
        probe,
      });
      expect(await runner.run()).toMatchObject({ ready: 1 });
      expect(
        await client`SELECT status FROM creative_media WHERE id=${upload.id}`,
      ).toEqual([{ status: "ready" }]);
      const committed = await intent(scope);
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"b".repeat(64)},storage_version='committed-before-ready',multipart_state='complete' WHERE id=${committed.id}`;
      await scope.quota.commit(committed.reservationId, 10);
      const abandoned = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved' WHERE id=${abandoned.id}`;
      const successor = randomUUID();
      await client`INSERT INTO users(id,email) VALUES(${successor},${`${successor}@fixture.invalid`})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${successor})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor} WHERE id=${scope.id}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${scope.actorId}`;
      });
      await client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${scope.id}`;
      expect(await runner.run()).toMatchObject({ cleaned: 0, deferred: 2 });
      expect(
        await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "10", used: "20" }]);
      await client`UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second' WHERE id IN (${abandoned.id},${committed.id})`;
      await expect(
        scope.quota.commit(committed.reservationId, 10),
      ).rejects.toThrow();
      const cleanup = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-delete-receipt"),
        probe,
      });
      expect(await cleanup.run()).toMatchObject({ cleaned: 2 });
      expect(
        await client`SELECT held::text,used::text,
          updated_at=${storageUpdatedAt}::timestamptz AS timestamp_preserved
          FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "0", used: "10", timestamp_preserved: true }]);
      expect(
        await client`SELECT requested::text,committed::text,held::text,released::text FROM billing_pilot_reservation_lines WHERE reservation_id=${committed.reservationId}`,
      ).toEqual([
        { requested: "10", committed: "10", held: "0", released: "0" },
      ]);
      expect(
        await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${committed.id} ORDER BY created_at,id`,
      ).toHaveLength(3);
      expect(
        await client`SELECT quota_state FROM creative_media WHERE id=${committed.id}`,
      ).toEqual([{ quota_state: "deleted" }]);
    });
    it("rechecks the database lease clock after a real workspace lock wait", async () => {
      const scope = await workspace(),
        upload = await intent(scope),
        leaseToken = randomUUID();
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='verified-object',multipart_state='complete',recovery_lease_token=${leaseToken},recovery_fence=1,recovery_lease_until=clock_timestamp()+interval '300 milliseconds' WHERE id=${upload.id}`;
      await expect(
        db.transaction((tx) =>
          getPilotStorageComposition().storageQuota.captureRecovery(
            tx,
            serviceCapabilityForCli("creative.jobs.run"),
            {
              workspaceId: scope.id,
              mediaId: upload.id,
              leaseToken,
              fenceVersion: 2,
            },
          ),
        ),
      ).rejects.toThrow("evidence is unavailable");
      let release: () => void = () => {};
      let locked: () => void = () => {};
      const waiting = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blocker = client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${scope.id} FOR UPDATE`;
        locked();
        await gate;
      });
      await waiting;
      const attempt = db.transaction((tx) =>
        getPilotStorageComposition().storageQuota.captureRecovery(
          tx,
          serviceCapabilityForCli("creative.jobs.run"),
          {
            workspaceId: scope.id,
            mediaId: upload.id,
            leaseToken,
            fenceVersion: 1,
          },
        ),
      );
      const rejected = expect(attempt).rejects.toThrow(
        "evidence is unavailable",
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      release();
      await blocker;
      await rejected;
      expect(
        await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "10", used: "0" }]);
      expect(
        await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
      ).toEqual([{ kind: "hold" }]);
    });
    it("rolls back terminal ledger effects when the actual database lease expires during the audit", async () => {
      const scope = await workspace(),
        upload = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved',status='rejected',upload_state='cleanup_pending' WHERE id=${upload.id}`;
      await client.unsafe(
        `CREATE FUNCTION ${namespace}.delay_terminal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='creative.media.quota_terminal' AND NEW.target_id='${upload.id}' THEN PERFORM pg_sleep(0.7); END IF; RETURN NEW; END; $$; CREATE TRIGGER delay_terminal_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${namespace}.delay_terminal_audit()`,
      );
      const [clock] = await client<
        { time: string }[]
      >`SELECT clock_timestamp()::text AS time`;
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-delayed-audit-delete"),
        probe,
        now: () => new Date(Date.parse(clock.time) - 119500),
      });
      try {
        expect(await runner.run()).toMatchObject({ cleaned: 0, failed: 1 });
        expect(
          await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ held: "10", used: "0" }]);
        expect(
          await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
        ).toEqual([{ kind: "hold" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE target_id=${upload.id} AND action='creative.media.quota_terminal'`,
        ).toHaveLength(0);
      } finally {
        await client.unsafe(
          `DROP TRIGGER delay_terminal_audit ON identity_audit_events; DROP FUNCTION ${namespace}.delay_terminal_audit()`,
        );
      }
    });
    it("rolls back exact provider cleanup when its final audit loses the lease fence", async () => {
      const scope = await workspace(),
        upload = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved',status='rejected',upload_state='cleanup_pending' WHERE id=${upload.id}`;
      await client.unsafe(
        `CREATE FUNCTION ${namespace}.lose_terminal_fence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='creative.media.quota_terminal' AND NEW.target_id='${upload.id}' THEN UPDATE creative_media SET recovery_fence=recovery_fence+1 WHERE id='${upload.id}'; END IF; RETURN NEW; END; $$; CREATE TRIGGER lose_terminal_fence BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${namespace}.lose_terminal_fence()`,
      );
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-final-fence-delete"),
        probe,
      });
      try {
        expect(await runner.run()).toMatchObject({ failed: 1 });
        expect(
          await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ held: "10", used: "0" }]);
        expect(
          await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
        ).toEqual([{ kind: "hold" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE target_id=${upload.id} AND action='creative.media.quota_terminal'`,
        ).toHaveLength(0);
        expect(
          await client`SELECT outcome FROM creative_media_effects WHERE media_id=${upload.id} AND effect_kind='delete'`,
        ).toEqual([{ outcome: "deleted" }]);
      } finally {
        await client.unsafe(
          `DROP TRIGGER lose_terminal_fence ON identity_audit_events; DROP FUNCTION ${namespace}.lose_terminal_fence()`,
        );
      }
    });
  },
);
