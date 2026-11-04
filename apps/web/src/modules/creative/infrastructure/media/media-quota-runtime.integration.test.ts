import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import { drizzle as pgDrizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import type { PrivateObjectStoragePort } from "../../application/media-service";
import type {
  CreativeIdentityPort,
  CreativeTransaction,
} from "../../domain/contracts";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { creativeSqlRows, creativeSqlStatement } from "../drizzle-sql-bridge";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import {
  createCreativeMediaQuotaEvidencePort,
  mediaDeleteBindingSha256,
  verifyCreativeMediaRecoveryScope,
} from "./media-quota-evidence";
import { createPostgresMediaRecoveryRepository } from "./postgres-media-recovery-repository";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createRequestMediaQuota } from "./request-media-quota";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));

const nativeUrl =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
function nativeAllowed() {
  if (!nativeUrl) return false;
  const url = new URL(nativeUrl);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/test_[a-zA-Z0-9_]+$/.test(url.pathname)
  )
    throw new Error(
      "Media quota native suite requires a loopback test_ database.",
    );
  return true;
}

for (const backend of ["pglite", "native"] as const) {
  describe.skipIf(backend === "native" && !nativeAllowed())(
    `Creative request and recovery with real Billing (${backend})`,
    () => {
      const actorId = randomUUID(),
        ownerId = randomUUID(),
        workspaceId = randomUUID(),
        accountId = randomUUID();
      const actor = { userId: actorId } as Actor;
      const oldToken = process.env.INTERNAL_JOB_TOKEN,
        oldScopes = process.env.INTERNAL_JOB_SCOPES;
      let db: AppDb;
      let secondDb: AppDb | undefined;
      let exec: (query: string, values?: unknown[]) => Promise<unknown>;
      let close: () => Promise<void>;
      let quota: ReturnType<typeof createRequestMediaQuota>;
      let billing: ReturnType<typeof createBillingConsumerRuntime>;
      let access: ReturnType<typeof createAppMediaRecoverySql>;
      const bound = (tx: AppTx): CreativeTransaction => ({
        appTx: tx,
        async unsafe<T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) {
          return creativeSqlRows<T>(
            await tx.execute(creativeSqlStatement(query, values)),
          );
        },
      });
      let currentActor = actor;
      const currentWorkspace = workspaceId;
      const identity: CreativeIdentityPort = {
        guardMutation() {},
        withWorkspaceRead: (_request, run) =>
          identity.withWorkspaceMutation(
            new Request("https://test.invalid"),
            "member",
            run,
          ),
        withWorkspaceMutation: (_request, required, run) =>
          db.transaction(async (tx) => {
            const context = await requireWorkspaceInTransaction(
              tx,
              currentActor,
              currentWorkspace,
              required,
            );
            return run(
              {
                actorId: context.actor.userId,
                workspaceId: context.workspaceId,
                permissions: new Set(["read", "write"]),
              },
              { ...bound(tx), workspaceContext: context },
            );
          }),
      };
      beforeAll(async () => {
        process.env.INTERNAL_JOB_TOKEN =
          "media-quota-integration-token-012345678901234567890";
        process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
        if (backend === "pglite") {
          const client = new PGlite();
          db = pgliteDrizzle(client, { schema }) as unknown as AppDb;
          exec = (query, values) =>
            values ? client.query(query, values) : client.exec(query);
          close = () => client.close();
        } else {
          const namespace = `media_quota_${randomUUID().replaceAll("-", "")}`;
          const admin = postgres(nativeUrl!, { max: 1 });
          await admin.unsafe(`CREATE SCHEMA ${namespace}`);
          const client = postgres(nativeUrl!, {
            max: 1,
            connection: { search_path: namespace },
          });
          db = pgDrizzle(client, { schema }) as unknown as AppDb;
          const secondClient = postgres(nativeUrl!, {
            max: 1,
            connection: { search_path: namespace },
          });
          secondDb = pgDrizzle(secondClient, { schema }) as unknown as AppDb;
          exec = (query, values) =>
            client.unsafe(
              query.replaceAll('"public".', `"${namespace}".`),
              values as never,
            );
          close = async () => {
            await client.end();
            await secondClient.end();
            await admin.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
            await admin.end();
          };
        }
        for (const migration of [
          "0000_create_users.sql",
          "0001_sudden_salo.sql",
          "0002_identity_foundation.sql",
          "0006_creative.sql",
        ])
          await exec(await readFile(`drizzle/${migration}`, "utf8"));
        await exec(
          "ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8); CREATE TABLE billing_pilot_grants(id uuid PRIMARY KEY,workspace_id uuid NOT NULL);",
        );
        await exec(`CREATE TABLE billing_accounts (id uuid PRIMARY KEY,owner_actor_id text NOT NULL);
        CREATE TABLE billing_workspace_links (id uuid PRIMARY KEY,account_id uuid NOT NULL,workspace_id text NOT NULL,ownership_version text NOT NULL,state text NOT NULL,created_at timestamptz DEFAULT now());
        CREATE TABLE billing_occupancy (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id text NOT NULL,account_id uuid,meter text NOT NULL,used bigint NOT NULL DEFAULT 0,reserved bigint NOT NULL DEFAULT 0,version integer NOT NULL DEFAULT 1,UNIQUE(workspace_id,meter));`);
        await exec(
          await readFile(
            "src/modules/billing/infrastructure/media-quota.sql",
            "utf8",
          ),
        );
        await exec("INSERT INTO users(id,email) VALUES($1,$2)", [
          actorId,
          `${actorId}@test.invalid`,
        ]);
        await exec("INSERT INTO users(id,email) VALUES($1,$2)", [
          ownerId,
          `${ownerId}@test.invalid`,
        ]);
        await db.transaction(async (tx) => {
          const sql = bound(tx);
          await sql.unsafe(
            "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Quota integration',$2)",
            [workspaceId, ownerId],
          );
          await sql.unsafe(
            "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
            [workspaceId, ownerId, actorId],
          );
        });
        await exec("INSERT INTO billing_accounts VALUES($1,$2)", [
          accountId,
          ownerId,
        ]);
        await exec(
          "INSERT INTO billing_workspace_links(id,account_id,workspace_id,ownership_version,state) VALUES($1,$2,$3,$4,'active')",
          [randomUUID(), accountId, workspaceId, ownerId],
        );
        const billingIdentity = createBillingIdentityRuntime({
          actor: async () => currentActor,
        });
        billing = createBillingConsumerRuntime({
          identity: billingIdentity.consumer,
          mediaQuotaEntitlements: {
            resolveStorageCap: async () => BigInt(10000),
          },
          ...createCreativeMediaQuotaEvidencePort(),
          verifyMediaRecoveryScope: verifyCreativeMediaRecoveryScope,
        });
        quota = createRequestMediaQuota({
          request: new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
          ),
          identity,
          billing,
        });
        access = createAppMediaRecoverySql({
          database: db,
          authorizeCapability: () =>
            serviceCapabilityForCli("creative.jobs.run"),
        });
      }, 30000);
      afterAll(async () => {
        await close?.();
        if (oldToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = oldToken;
        if (oldScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = oldScopes;
      });
      async function intent() {
        const id = randomUUID();
        await db.transaction((tx) =>
          createPostgresMediaUploadRepository(bound(tx)).createIntent({
            workspaceId,
            actorId,
            uploadId: id,
            objectKey: `creative/private/${workspaceId}/uploads/${id}`,
            reservationKey: `creative:upload:${id}`,
            context: "library",
            declaredBytes: 10,
            expiresAt: new Date(Date.now() - 1000),
          }),
        );
        return {
          id,
          workspaceId,
          actorId,
          bytes: 10,
          reservationKey: `creative:upload:${id}`,
        };
      }
      async function reserve() {
        const row = await intent();
        const reservation = await quota.reserve(row);
        await db.transaction((tx) =>
          createPostgresMediaUploadRepository(bound(tx)).markReserved({
            workspaceId,
            uploadId: row.id,
            reservationId: reservation.id,
          }),
        );
        return { row, reservation };
      }
      function repository(scopedAccess = access) {
        return createPostgresMediaRecoveryRepository(
          {
            unsafe: (query, values) =>
              db.transaction((tx) => bound(tx).unsafe(query, values)),
            begin: (run) => db.transaction((tx) => run(bound(tx))),
          },
          scopedAccess,
          (tx, facts) =>
            billing.mediaQuota.reconcileVerifiedUpload(tx as AppTx, facts),
          billing,
        );
      }
      async function claimed(id: string) {
        const uploads = await db.transaction((tx) =>
          createPostgresMediaUploadRepository(bound(tx)).listRecoverable({
            limit: 200,
          }),
        );
        const leaseToken = randomUUID(),
          leaseUntil = new Date(Date.now() + 120000);
        const fence = await access.claim({
          workspaceId,
          actorId,
          uploadId: id,
          leaseToken,
          leaseUntil,
        });
        expect(fence).not.toBeNull();
        return {
          ...uploads.find((row) => row.id === id)!,
          recoveryLeaseToken: leaseToken,
          recoveryFence: fence!,
          recoveryLeaseUntil: leaseUntil,
        };
      }
      it("reserves and commits as the genuine request actor; immutable replay and scope/byte mismatches are denied", async () => {
        const { row, reservation } = await reserve();
        expect(await quota.reserve(row)).toEqual(reservation);
        for (const wrong of [
          { ...row, bytes: 11 },
          { ...row, actorId: randomUUID() },
          { ...row, workspaceId: randomUUID() },
          { ...row, reservationKey: `creative:upload:${randomUUID()}` },
        ])
          await expect(quota.reserve(wrong)).rejects.toThrow();
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=10,storage_version='version-1' WHERE id=$1",
          [row.id],
        );
        await expect(quota.commit(reservation.id, 9)).rejects.toThrow();
        await quota.commit(reservation.id, 10);
        expect(
          await quota.lookup({
            workspaceId,
            reservationKey: row.reservationKey,
          }),
        ).toMatchObject({
          state: "committed",
          reservationId: reservation.id,
          actualBytes: "10",
        });
        await expect(quota.release(reservation.id)).rejects.toThrow();
      });
      it("composes request handlers through persisted begin and finalize with the real Billing facade", async () => {
        const token = "integration-upload-session";
        const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
        let sealedBytes = bytes;
        let cleanupReceipt: string | undefined;
        const unused = async (): Promise<never> => {
          throw new Error("unused external storage operation");
        };
        const storage: PrivateObjectStoragePort = {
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
            return { providerRequestId: cleanupReceipt };
          },
          uploadKey: ({
            workspaceId,
            uploadId,
          }: {
            workspaceId: string;
            uploadId: string;
          }) => `creative/private/${workspaceId}/uploads/${uploadId}`,
          async begin(input: { workspaceId: string; uploadId: string }) {
            return {
              objectKey: `creative/private/${input.workspaceId}/uploads/${input.uploadId}`,
              multipartUploadId: "integration-multipart",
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
              bytes: sealedBytes,
              objectVersion: "integration-immutable-object",
            };
          },
        };
        const handlers = createMediaHandlers({
          identity,
          quotaForRequest: (request) =>
            createRequestMediaQuota({ request, identity, billing }),
          media: {
            storage,
            probe: {
              async inspect() {
                return {
                  kind: "image",
                  mime: "image/png",
                  width: 2,
                  height: 2,
                };
              },
            },
          },
          mediaRepository: createPostgresMediaUploadRepository,
          setRepository: () => {
            throw new Error("unused");
          },
          personaRepository: () => {
            throw new Error("unused");
          },
        });
        const upload = await handlers.uploads.POST(
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              body: JSON.stringify({
                context: "product_image",
                declaredBytes: bytes.length,
              }),
            },
          ),
        );
        expect(upload.status).toBe(201);
        const session = (await upload.json()).data;
        const finalized = await handlers.finalize.POST(
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/media/${session.uploadId}/finalize`,
            {
              method: "POST",
              body: JSON.stringify({
                uploadToken: session.uploadToken,
                parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
              }),
            },
          ),
          { params: Promise.resolve({ mediaId: session.uploadId }) },
        );
        expect(finalized.status).toBe(200);
        expect((await finalized.json()).data.media).toMatchObject({
          id: session.uploadId,
          status: "ready",
          bytes: bytes.length,
        });
        expect(
          await quota.lookup({
            workspaceId,
            reservationKey: `creative:upload:${session.uploadId}`,
          }),
        ).toMatchObject({
          state: "committed",
          actualBytes: String(bytes.length),
        });
        sealedBytes = new Uint8Array(bytes.length);
        for (const confirmed of [false, true]) {
          cleanupReceipt = confirmed
            ? "fixture-provider-delete-confirmed"
            : undefined;
          const rejectedUpload = await handlers.uploads.POST(
            new Request(
              `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
              {
                method: "POST",
                body: JSON.stringify({
                  context: "product_image",
                  declaredBytes: bytes.length,
                }),
              },
            ),
          );
          expect(rejectedUpload.status).toBe(201);
          const rejectedSession = (await rejectedUpload.json()).data;
          const rejectedFinalize = await handlers.finalize.POST(
            new Request(
              `https://test.invalid/api/workspaces/${workspaceId}/creative/media/${rejectedSession.uploadId}/finalize`,
              {
                method: "POST",
                body: JSON.stringify({
                  uploadToken: rejectedSession.uploadToken,
                  parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
                }),
              },
            ),
            { params: Promise.resolve({ mediaId: rejectedSession.uploadId }) },
          );
          expect(rejectedFinalize.status).toBe(400);
          expect(
            await quota.lookup({
              workspaceId,
              reservationKey: `creative:upload:${rejectedSession.uploadId}`,
            }),
          ).toMatchObject({ state: confirmed ? "released" : "held" });
          const [effect] = await db.transaction((tx) =>
            bound(tx).unsafe<{ outcome: string }>(
              "SELECT outcome FROM creative_media_effects WHERE media_id=$1 AND effect_kind='delete'",
              [rejectedSession.uploadId],
            ),
          );
          expect(effect.outcome).toBe(confirmed ? "deleted" : "intent");
        }
      });
      it("denies cross-actor, cross-key, object-key and persisted byte binding substitutions", async () => {
        const { row, reservation } = await reserve();
        const otherActorId = randomUUID();
        await exec("INSERT INTO users(id,email) VALUES($1,$2)", [
          otherActorId,
          `${otherActorId}@test.invalid`,
        ]);
        await exec(
          "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
          [workspaceId, otherActorId],
        );
        currentActor = { userId: otherActorId } as Actor;
        try {
          await expect(
            quota.lookup({
              workspaceId,
              reservationId: reservation.id,
              reservationKey: row.reservationKey,
            }),
          ).rejects.toThrow();
          await expect(quota.commit(reservation.id, 10)).rejects.toThrow();
          await expect(quota.release(reservation.id)).rejects.toThrow();
        } finally {
          currentActor = actor;
        }
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: reservation.id,
            reservationKey: `creative:upload:${randomUUID()}`,
          }),
        ).rejects.toThrow();
        await exec("UPDATE creative_media SET declared_bytes=11 WHERE id=$1", [
          row.id,
        ]);
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: reservation.id,
            reservationKey: row.reservationKey,
          }),
        ).rejects.toThrow();
        await exec(
          "UPDATE creative_media SET declared_bytes=10,object_key='substituted-key' WHERE id=$1",
          [row.id],
        );
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: reservation.id,
            reservationKey: row.reservationKey,
          }),
        ).rejects.toThrow();
      });
      it("distinguishes absent from unknown and atomically attaches a legacy reservation before recovery", async () => {
        const row = await intent();
        expect(
          await quota.lookup({
            workspaceId,
            reservationKey: row.reservationKey,
          }),
        ).toEqual({ state: "absent" });
        const reservation = await quota.reserve(row);
        const claim = await claimed(row.id);
        expect(claim.reservationId).toBe(reservation.id);
        expect(await repository().lookupQuota(claim)).toMatchObject({
          state: "held",
          reservationId: reservation.id,
        });
        expect(claim.reservationId).toBe(reservation.id);
        const failed = createRequestMediaQuota({
          request: new Request("https://test.invalid"),
          identity: {
            ...identity,
            withWorkspaceMutation: async () => {
              throw new Error("database unavailable");
            },
          },
          billing,
        });
        await expect(
          failed.lookup({ workspaceId, reservationKey: row.reservationKey }),
        ).resolves.toEqual({ state: "unknown" });
        await expect(
          repository().lookupQuota({
            ...claim,
            recoveryFence: claim.recoveryFence + 1,
          }),
        ).rejects.toThrow();
      });
      it("revocation blocks request and recovery commit, while only a matching durable cleanup receipt releases held bytes", async () => {
        const { row, reservation } = await reserve();
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=10,storage_version='version-2' WHERE id=$1",
          [row.id],
        );
        const claim = await claimed(row.id);
        await exec(
          "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
          [workspaceId, actorId],
        );
        try {
          await expect(quota.commit(reservation.id, 10)).rejects.toThrow();
          await expect(repository().commitQuota(claim, 10)).rejects.toThrow();
          await repository().withEffect(claim, "mark_cleanup_pending", (repo) =>
            repo.markCleanupPending({
              workspaceId,
              uploadId: row.id,
              code: "revoked",
              storageVersion: "version-2",
            }),
          );
          await expect(
            repository().releaseQuota(claim, "missing-provider-receipt"),
          ).rejects.toThrow();
          const effect = {
            workspaceId,
            actorId,
            uploadId: row.id,
            effectKind: "delete" as const,
            reservationKey: row.reservationKey,
            objectKey: claim.objectKey,
            objectVersion: "version-2",
            commandBindingSha256: mediaDeleteBindingSha256({
              workspaceId,
              actorId,
              uploadId: row.id,
              reservationKey: row.reservationKey,
              objectKey: claim.objectKey,
              objectVersion: "version-2",
            }),
            lease: {
              token: claim.recoveryLeaseToken,
              fence: claim.recoveryFence,
              leaseUntil: claim.recoveryLeaseUntil,
            },
          };
          await repository().withEffect(claim, "record_delete_intent", (repo) =>
            repo.recordEffectIntent(effect),
          );
          await expect(
            repository().releaseQuota(claim, "provider-confirmed-delete"),
          ).rejects.toThrow();
          await repository().withEffect(
            claim,
            "record_delete_receipt",
            (repo) =>
              repo.recordEffectReceipt({
                ...effect,
                providerRequestId: "provider-confirmed-delete",
                outcome: "deleted",
              }),
          );
          await expect(
            repository().releaseQuota(
              { ...claim, recoveryFence: claim.recoveryFence + 1 },
              "provider-confirmed-delete",
            ),
          ).rejects.toThrow();
          await expect(
            repository().releaseQuota(claim, "substituted-request"),
          ).rejects.toThrow();
          await repository().releaseQuota(claim, "provider-confirmed-delete");
          expect(await repository().lookupQuota(claim)).toMatchObject({
            state: "released",
          });
        } finally {
          await exec(
            "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
            [workspaceId, actorId],
          );
        }
      });
      it("uses nullable-version provider cleanup proof for held bytes and never substitutes a different reservation", async () => {
        const { row, reservation } = await reserve();
        const other = await reserve();
        const claim = await claimed(row.id);
        await repository().withEffect(claim, "mark_cleanup_pending", (repo) =>
          repo.markCleanupPending({
            workspaceId,
            uploadId: row.id,
            code: "multipart-abandoned",
          }),
        );
        const effect = {
          workspaceId,
          actorId,
          uploadId: row.id,
          effectKind: "delete" as const,
          reservationKey: row.reservationKey,
          objectKey: claim.objectKey,
          objectVersion: null,
          commandBindingSha256: mediaDeleteBindingSha256({
            workspaceId,
            actorId,
            uploadId: row.id,
            reservationKey: row.reservationKey,
            objectKey: claim.objectKey,
            objectVersion: null,
          }),
          lease: {
            token: claim.recoveryLeaseToken,
            fence: claim.recoveryFence,
            leaseUntil: claim.recoveryLeaseUntil,
          },
        };
        await repository().withEffect(claim, "record_delete_intent", (repo) =>
          repo.recordEffectIntent(effect),
        );
        await repository().withEffect(claim, "record_delete_receipt", (repo) =>
          repo.recordEffectReceipt({
            ...effect,
            providerRequestId: "provider-delete-and-abort-confirmed",
            outcome: "deleted",
          }),
        );
        await expect(
          repository().releaseQuota(
            { ...claim, reservationId: other.reservation.id },
            "provider-delete-and-abort-confirmed",
          ),
        ).rejects.toThrow();
        await repository().releaseQuota(
          claim,
          "provider-delete-and-abort-confirmed",
        );
        expect(
          await quota.lookup({
            workspaceId,
            reservationId: reservation.id,
            reservationKey: row.reservationKey,
          }),
        ).toMatchObject({ state: "released" });
        expect(
          await quota.lookup({
            workspaceId,
            reservationId: other.reservation.id,
            reservationKey: other.row.reservationKey,
          }),
        ).toMatchObject({ state: "held" });
      });
      it("reconciles committed deletion exactly once and rejects replay against a different receipt", async () => {
        const { row, reservation } = await reserve();
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=10,storage_version='immutable-delete-version' WHERE id=$1",
          [row.id],
        );
        await quota.commit(reservation.id, 10);
        const claim = await claimed(row.id);
        await repository().withEffect(claim, "mark_cleanup_pending", (repo) =>
          repo.markCleanupPending({
            workspaceId,
            uploadId: row.id,
            code: "late-materialization",
            storageVersion: "immutable-delete-version",
          }),
        );
        const effect = {
          workspaceId,
          actorId,
          uploadId: row.id,
          effectKind: "delete" as const,
          reservationKey: row.reservationKey,
          objectKey: claim.objectKey,
          objectVersion: "immutable-delete-version",
          commandBindingSha256: mediaDeleteBindingSha256({
            workspaceId,
            actorId,
            uploadId: row.id,
            reservationKey: row.reservationKey,
            objectKey: claim.objectKey,
            objectVersion: "immutable-delete-version",
          }),
          lease: {
            token: claim.recoveryLeaseToken,
            fence: claim.recoveryFence,
            leaseUntil: claim.recoveryLeaseUntil,
          },
        };
        await repository().withEffect(claim, "record_delete_intent", (repo) =>
          repo.recordEffectIntent(effect),
        );
        await repository().withEffect(claim, "record_delete_receipt", (repo) =>
          repo.recordEffectReceipt({
            ...effect,
            providerRequestId: "provider-immutable-delete",
            outcome: "deleted",
          }),
        );
        await repository().reconcileDeleted!(claim, {
          actualBytes: 10,
          providerRequestId: "provider-immutable-delete",
        });
        await repository().reconcileDeleted!(claim, {
          actualBytes: 10,
          providerRequestId: "provider-immutable-delete",
        });
        await expect(
          repository().reconcileDeleted!(claim, {
            actualBytes: 10,
            providerRequestId: "different-delete",
          }),
        ).rejects.toThrow();
        expect(await repository().lookupQuota(claim)).toMatchObject({
          state: "deleted",
          actualBytes: "10",
        });
        await expect(
          repository().releaseQuota(claim, "provider-immutable-delete"),
        ).rejects.toThrow();
        const counts = await db.transaction((tx) =>
          bound(tx).unsafe<{ count: string }>(
            "SELECT count(*)::text AS count FROM billing_media_quota_deletions WHERE reservation_id=$1",
            [reservation.id],
          ),
        );
        expect(counts[0].count).toBe("1");
      });
      it("cleans held uploads without a decoder and defers multipart completion without touching its storage", async () => {
        const cleanup = await reserve();
        const completion = await reserve();
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='multipart_completing',multipart_state='complete_pending',multipart_upload_id='no-decoder-multipart' WHERE id=$1",
          [completion.row.id],
        );
        const unused = async (): Promise<never> => {
          throw new Error("unused");
        };
        const recoverMultipart = vi.fn(unused);
        const storage: PrivateObjectStoragePort = {
          uploadKey() {
            throw new Error("unused");
          },
          begin: unused,
          sealAndReadForVerification: unused,
          remove: vi.fn(async () => ({
            providerRequestId: "fixture-no-decoder-delete",
          })),
          issueRead: unused,
          putImmutable: unused,
          immutableKey() {
            throw new Error("unused");
          },
          readImmutable: unused,
          readRange: unused,
          readRangeImmutable: unused,
          recoverMultipart,
        };
        const result = await createMediaRecoveryRunner({
          repository: repository(),
          storage,
          probe: null,
        }).run({ limit: 200 });
        expect(result.cleaned).toBeGreaterThanOrEqual(1);
        expect(result.deferred).toBeGreaterThanOrEqual(1);
        expect(result.ready).toBe(0);
        expect(recoverMultipart).not.toHaveBeenCalled();
        expect(
          await quota.lookup({
            workspaceId,
            reservationKey: cleanup.row.reservationKey,
          }),
        ).toMatchObject({ state: "released" });
        expect(
          await quota.lookup({
            workspaceId,
            reservationKey: completion.row.reservationKey,
          }),
        ).toMatchObject({ state: "held" });
      });
      it.skipIf(backend !== "native")(
        "rechecks the volatile lease after a real PostgreSQL workspace lock wait",
        async () => {
          const { row } = await reserve();
          const claim = await claimed(row.id);
          await exec(
            "UPDATE creative_media SET recovery_lease_until=clock_timestamp()+interval '200 milliseconds' WHERE id=$1",
            [row.id],
          );
          let acquired!: () => void;
          const ready = new Promise<void>((resolve) => {
            acquired = resolve;
          });
          const blocker = secondDb!.transaction(async (tx) => {
            await tx.execute(
              drizzleSql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
            );
            acquired();
            await tx.execute(drizzleSql`SELECT pg_sleep(0.4)`);
          });
          await ready;
          await expect(repository().lookupQuota(claim)).rejects.toThrow(
            "lease is stale",
          );
          await blocker;
        },
      );
      it.skipIf(backend !== "native")(
        "serializes request and service commits across PostgreSQL sessions without double charging",
        async () => {
          const { row, reservation } = await reserve();
          await exec(
            "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=10,storage_version='concurrent-version' WHERE id=$1",
            [row.id],
          );
          const claim = await claimed(row.id);
          const secondAccess = createAppMediaRecoverySql({
            database: secondDb!,
            authorizeCapability: () =>
              serviceCapabilityForCli("creative.jobs.run"),
          });
          await Promise.all([
            quota.commit(reservation.id, 10),
            repository(secondAccess).commitQuota(claim, 10),
          ]);
          expect(
            await quota.lookup({
              workspaceId,
              reservationId: reservation.id,
              reservationKey: row.reservationKey,
            }),
          ).toMatchObject({ state: "committed", actualBytes: "10" });
        },
      );
    },
  );
}
