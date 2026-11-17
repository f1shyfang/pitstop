import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import { drizzle as pgDrizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import {
  deriveStableMediaUploadId,
  type PrivateObjectStoragePort,
} from "../../application/media-service";
import type {
  CreativeIdentityPort,
  CreativeTransaction,
} from "../../domain/contracts";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { appendCreativeAudit } from "../audit";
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
const nativeAppName = `media_quota_app_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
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
      let observe: (query: string, values?: unknown[]) => Promise<unknown>;
      let close: () => Promise<void>;
      let quota: ReturnType<typeof createRequestMediaQuota>;
      let billing: ReturnType<typeof createBillingConsumerRuntime>;
      let access: ReturnType<typeof createAppMediaRecoverySql>;
      const bound = (
        tx: AppTx,
        context?: WorkspaceContext,
      ): CreativeTransaction => ({
        appTx: tx,
        ...(context ? { workspaceContext: context } : {}),
        ...(context
          ? {
              audit: (event: {
                action: string;
                targetType: string;
                targetId: string;
                metadata?: Record<string, unknown>;
              }) =>
                appendCreativeAudit(tx, {
                  ...event,
                  workspaceId: context.workspaceId,
                  actorId: context.actor.userId,
                }),
            }
          : {}),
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
              bound(tx, context),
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
          observe = exec;
          close = () => client.close();
        } else {
          const namespace = `media_quota_${randomUUID().replaceAll("-", "")}`;
          const admin = postgres(nativeUrl!, { max: 1 });
          await admin.unsafe(`CREATE SCHEMA ${namespace}`);
          const client = postgres(nativeUrl!, {
            max: 1,
            connection: {
              search_path: namespace,
              application_name: nativeAppName,
            },
          });
          db = pgDrizzle(client, { schema }) as unknown as AppDb;
          const secondClient = postgres(nativeUrl!, {
            max: 1,
            connection: {
              search_path: namespace,
              application_name: "media_quota_blocker",
            },
          });
          secondDb = pgDrizzle(secondClient, { schema }) as unknown as AppDb;
          const observerClient = postgres(nativeUrl!, {
            max: 1,
            connection: {
              search_path: namespace,
              application_name: "media_quota_observer",
            },
          });
          exec = (query, values) =>
            client.unsafe(
              query.replaceAll('"public".', `"${namespace}".`),
              values as never,
            );
          observe = (query, values) =>
            observerClient.unsafe(query, values as never);
          close = async () => {
            await client.end();
            await secondClient.end();
            await observerClient.end();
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
          (tx, facts) => billing.mediaQuota.reconcileVerifiedUpload(tx, facts),
          billing,
        );
      }
      function createUploadHandlers(storage: PrivateObjectStoragePort) {
        return createMediaHandlers({
          identity,
          quotaForRequest: (request) =>
            createRequestMediaQuota({ request, identity, billing }),
          media: {
            storage,
            probe: {
              async inspect() {
                return {
                  kind: "image" as const,
                  mime: "image/png" as const,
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
      }
      async function countRows(query: string, values: unknown[] = []) {
        const [row] = await db.transaction((tx) =>
          bound(tx).unsafe<{ count: string }>(query, values),
        );
        return Number(row?.count ?? 0);
      }
      function controlledStorage(
        options: {
          begin?: PrivateObjectStoragePort["begin"];
          resume?: NonNullable<PrivateObjectStoragePort["resume"]>;
          bytes?: Uint8Array;
        } = {},
      ) {
        const bytes =
          options.bytes ??
          new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
        const unused = async (): Promise<never> => {
          throw new Error("unused external storage operation");
        };
        const begin =
          options.begin ??
          vi.fn(
            async (input: Parameters<PrivateObjectStoragePort["begin"]>[0]) => {
              const uploadToken = `session-${input.uploadId}`;
              return {
                objectKey: `creative/private/${input.workspaceId}/uploads/${input.uploadId}`,
                multipartUploadId: `multipart-${input.uploadId}`,
                partSize: 8_388_608,
                expectedParts: 1,
                parts: [
                  {
                    partNumber: 1,
                    url: "https://storage.test.invalid/part",
                    headers: {},
                  },
                ],
                storageOrigin: "https://storage.test.invalid",
                uploadToken,
                uploadTokenHash: createHash("sha256")
                  .update(uploadToken)
                  .digest("hex"),
              };
            },
          );
        const resume =
          options.resume ??
          vi.fn(
            async (
              input: Parameters<
                NonNullable<PrivateObjectStoragePort["resume"]>
              >[0],
            ) => {
              const uploadToken = `resumed-${input.uploadId}`;
              return {
                objectKey: input.objectKey,
                multipartUploadId: input.multipartUploadId,
                partSize: input.partSize,
                expectedParts: input.expectedParts,
                parts: [
                  {
                    partNumber: 1,
                    url: "https://storage.test.invalid/resumed-part",
                    headers: {},
                  },
                ],
                storageOrigin: "https://storage.test.invalid",
                uploadToken,
                uploadTokenHash: createHash("sha256")
                  .update(uploadToken)
                  .digest("hex"),
              };
            },
          );
        const sealAndReadForVerification = vi.fn(async () => ({
          bytes,
          objectVersion: "integration-immutable-object",
        }));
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
          remove: async () => ({ providerRequestId: "fixture-delete" }),
          uploadKey: ({ workspaceId, uploadId }) =>
            `creative/private/${workspaceId}/uploads/${uploadId}`,
          begin,
          resume,
          sealAndReadForVerification,
        };
        return { storage, begin, resume, sealAndReadForVerification };
      }

      async function claimed(id: string, leaseMs = 120_000) {
        const uploads = await db.transaction((tx) =>
          createPostgresMediaUploadRepository(bound(tx)).listRecoverable({
            limit: 200,
          }),
        );
        const leaseToken = randomUUID(),
          leaseUntil = new Date(Date.now() + leaseMs);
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
        const idempotencyKey = randomUUID();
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
              headers: { "Idempotency-Key": idempotencyKey },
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
                headers: { "Idempotency-Key": randomUUID() },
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
      // Controlled storage and probe exercise transaction behavior only; they do not
      // establish live object-storage or decoder acceptance.
      it("rolls back the intent and Billing hold when the real begin audit insert fails", async () => {
        const idempotencyKey = randomUUID();
        const uploadId = deriveStableMediaUploadId(
          workspaceId,
          actorId,
          idempotencyKey,
        );
        const request = new Request(
          `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
          {
            method: "POST",
            headers: { "Idempotency-Key": idempotencyKey },
            body: JSON.stringify({ context: "library", declaredBytes: 10 }),
          },
        );
        const fixture = controlledStorage();
        const mediaBefore = await countRows(
          "SELECT count(*)::text AS count FROM creative_media WHERE id=$1",
          [uploadId],
        );
        const quotaBefore = await countRows(
          "SELECT count(*)::text AS count FROM billing_media_quota_reservations WHERE reservation_key=$1",
          [`creative:upload:${uploadId}`],
        );
        await exec(
          `ALTER TABLE identity_audit_events ADD CONSTRAINT media_quota_fail_begin_audit CHECK (NOT (action = 'creative.media.upload.begin' AND target_id = '${uploadId}'))`,
        );
        try {
          const response = await createUploadHandlers(
            fixture.storage,
          ).uploads.POST(request);
          expect(response.ok).toBe(false);
        } finally {
          await exec(
            "ALTER TABLE identity_audit_events DROP CONSTRAINT media_quota_fail_begin_audit",
          );
        }
        expect(fixture.begin).not.toHaveBeenCalled();
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM creative_media WHERE id=$1",
            [uploadId],
          ),
        ).toBe(mediaBefore);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM billing_media_quota_reservations WHERE reservation_key=$1",
            [`creative:upload:${uploadId}`],
          ),
        ).toBe(quotaBefore);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.begin'",
            [workspaceId, uploadId],
          ),
        ).toBe(0);
      });

      it("rolls back Billing commit and ready state when the real finalize audit insert fails", async () => {
        const idempotencyKey = randomUUID();
        const fixture = controlledStorage();
        const handlers = createUploadHandlers(fixture.storage);
        const uploadResponse = await handlers.uploads.POST(
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              headers: { "Idempotency-Key": idempotencyKey },
              body: JSON.stringify({
                context: "product_image",
                declaredBytes: 10,
              }),
            },
          ),
        );
        expect(uploadResponse.status).toBe(201);
        const session = (await uploadResponse.json()).data;
        await exec(
          `ALTER TABLE identity_audit_events ADD CONSTRAINT media_quota_fail_finalize_audit CHECK (NOT (action = 'creative.media.upload.finalize' AND target_id = '${session.uploadId}'))`,
        );
        try {
          const response = await handlers.finalize.POST(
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
          expect(response.ok).toBe(false);
        } finally {
          await exec(
            "ALTER TABLE identity_audit_events DROP CONSTRAINT media_quota_fail_finalize_audit",
          );
        }
        expect(fixture.sealAndReadForVerification).toHaveBeenCalledTimes(1);
        const [row] = await db.transaction((tx) =>
          bound(tx).unsafe<{
            status: string;
            reservation_id: string | null;
            quota_state: string;
          }>(
            "SELECT status,reservation_id,quota_state FROM creative_media WHERE id=$1",
            [session.uploadId],
          ),
        );
        expect(row).toBeDefined();
        expect(row?.status).not.toBe("ready");
        if (!row?.reservation_id) {
          throw new Error(
            "Audit rollback lost the persisted quota reservation ID.",
          );
        }
        expect(row.quota_state).toBe("reserved");
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: row.reservation_id,
            reservationKey: `creative:upload:${session.uploadId}`,
          }),
        ).resolves.toMatchObject({ state: "held" });
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.finalize'",
            [workspaceId, session.uploadId],
          ),
        ).toBe(0);
      });

      it("rolls back recovery commit and ready state when its required audit fails", async () => {
        const { row } = await reserve();
        const checksumSha256 = "b".repeat(64);
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',multipart_state='complete',byte_size=10,mime='image/png',checksum_sha256=$2,storage_version='audit-recovery-version' WHERE id=$1",
          [row.id, checksumSha256],
        );
        const claim = await claimed(row.id);
        if (!claim.reservationId) {
          throw new Error(
            "Recovery fixture lost its persisted quota reservation ID.",
          );
        }
        await exec(
          `ALTER TABLE identity_audit_events ADD CONSTRAINT fail_recovery_ready_audit CHECK (NOT (action = 'creative.media.upload.finalize' AND target_id = '${row.id}'))`,
        );
        try {
          await expect(
            repository().commitAndMarkReady(claim, {
              byteSize: 10,
              mime: "image/png",
              checksumSha256,
              width: 2,
              height: 2,
              storageVersion: "audit-recovery-version",
            }),
          ).rejects.toThrow();
        } finally {
          await exec(
            "ALTER TABLE identity_audit_events DROP CONSTRAINT fail_recovery_ready_audit",
          );
        }
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: claim.reservationId,
            reservationKey: row.reservationKey,
          }),
        ).resolves.toMatchObject({ state: "held" });
        const [current] = await db.transaction((tx) =>
          bound(tx).unsafe<{ status: string; quota_state: string }>(
            "SELECT status,quota_state FROM creative_media WHERE id=$1",
            [row.id],
          ),
        );
        expect(current?.status).not.toBe("ready");
        expect(current?.quota_state).toBe("commit_pending");
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2",
            [workspaceId, row.id],
          ),
        ).toBe(0);
      });
      it("rolls back the Billing commit when the finalize lease expires after the quota mutation", async () => {
        const idempotencyKey = randomUUID();
        const fixture = controlledStorage();
        const handlers = createUploadHandlers(fixture.storage);
        const created = await handlers.uploads.POST(
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              headers: { "Idempotency-Key": idempotencyKey },
              body: JSON.stringify({
                context: "product_image",
                declaredBytes: 10,
              }),
            },
          ),
        );
        expect(created.status).toBe(201);
        const session = (await created.json()).data;
        await exec(`CREATE FUNCTION expire_media_finalize_lease_after_quota_commit()
          RETURNS trigger LANGUAGE plpgsql AS $mediaquota$
          BEGIN
            IF NEW.state = 'committed' AND OLD.state <> 'committed' THEN
              UPDATE creative_media
                SET recovery_lease_until = clock_timestamp() - interval '1 second'
                WHERE workspace_id = NEW.workspace_id AND reservation_id = NEW.id::text;
            END IF;
            RETURN NEW;
          END;
          $mediaquota$`);
        await exec(`CREATE TRIGGER expire_media_finalize_lease_after_quota_commit
          AFTER UPDATE OF state ON billing_media_quota_reservations
          FOR EACH ROW EXECUTE FUNCTION expire_media_finalize_lease_after_quota_commit()`);
        try {
          const response = await handlers.finalize.POST(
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
          expect(response.ok).toBe(false);
        } finally {
          await exec(
            "DROP TRIGGER expire_media_finalize_lease_after_quota_commit ON billing_media_quota_reservations",
          );
          await exec(
            "DROP FUNCTION expire_media_finalize_lease_after_quota_commit()",
          );
        }
        const [row] = await db.transaction((tx) =>
          bound(tx).unsafe<{
            status: string;
            reservation_id: string | null;
            quota_state: string;
          }>(
            "SELECT status,reservation_id,quota_state FROM creative_media WHERE id=$1",
            [session.uploadId],
          ),
        );
        expect(row?.status).not.toBe("ready");
        expect(row?.quota_state).toBe("reserved");
        if (!row?.reservation_id) {
          throw new Error(
            "Finalize rollback lost its persisted quota reservation ID.",
          );
        }
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: row.reservation_id,
            reservationKey: `creative:upload:${session.uploadId}`,
          }),
        ).resolves.toMatchObject({ state: "held" });
        expect(fixture.sealAndReadForVerification).toHaveBeenCalledTimes(1);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.finalize'",
            [workspaceId, session.uploadId],
          ),
        ).toBe(0);
      });
      it("replays a UUID upload idempotency key through the same MPU and rejects changed bindings", async () => {
        const idempotencyKey = randomUUID();
        const fixture = controlledStorage();
        const handlers = createUploadHandlers(fixture.storage);
        const request = (context: string, declaredBytes: number) =>
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              headers: { "Idempotency-Key": idempotencyKey },
              body: JSON.stringify({ context, declaredBytes }),
            },
          );
        const firstResponse = await handlers.uploads.POST(
          request("product_image", 10),
        );
        expect(firstResponse.status).toBe(201);
        const first = (await firstResponse.json()).data;
        const replayResponse = await handlers.uploads.POST(
          request("product_image", 10),
        );
        expect(replayResponse.status).toBe(200);
        const replay = (await replayResponse.json()).data;
        expect(replay.uploadId).toBe(first.uploadId);
        expect(replay.uploadToken).not.toBe(first.uploadToken);
        expect(fixture.begin).toHaveBeenCalledTimes(1);
        expect(fixture.resume).toHaveBeenCalledTimes(1);
        const [row] = await db.transaction((tx) =>
          bound(tx).unsafe<{ multipart_upload_id: string | null }>(
            "SELECT multipart_upload_id FROM creative_media WHERE id=$1",
            [first.uploadId],
          ),
        );
        expect(row?.multipart_upload_id).toBe(`multipart-${first.uploadId}`);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM creative_media WHERE id=$1",
            [first.uploadId],
          ),
        ).toBe(1);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM billing_media_quota_reservations WHERE reservation_key=$1",
            [`creative:upload:${first.uploadId}`],
          ),
        ).toBe(1);
        await expect(
          handlers.uploads.POST(request("library", 10)),
        ).resolves.toMatchObject({
          status: 409,
        });
        await expect(
          handlers.uploads.POST(request("product_image", 11)),
        ).resolves.toMatchObject({
          status: 409,
        });
        expect(fixture.begin).toHaveBeenCalledTimes(1);
        expect(fixture.resume).toHaveBeenCalledTimes(1);
        const finalized = await handlers.finalize.POST(
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/media/${first.uploadId}/finalize`,
            {
              method: "POST",
              body: JSON.stringify({
                uploadToken: replay.uploadToken,
                parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
              }),
            },
          ),
          { params: Promise.resolve({ mediaId: first.uploadId }) },
        );
        expect(finalized.status).toBe(200);
        const readyReplay = await handlers.uploads.POST(
          request("product_image", 10),
        );
        expect(readyReplay.status).toBe(200);
        expect((await readyReplay.json()).data).toMatchObject({
          status: "ready",
          media: { id: first.uploadId, status: "ready" },
        });
        expect(fixture.begin).toHaveBeenCalledTimes(1);
        expect(fixture.resume).toHaveBeenCalledTimes(1);
      });

      it("ends an expired intent only after provider cleanup and quota release are confirmed", async () => {
        const oldKey = randomUUID();
        const fixture = controlledStorage();
        const handlers = createUploadHandlers(fixture.storage);
        const request = (key = oldKey) =>
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              headers: { "Idempotency-Key": key },
              body: JSON.stringify({ context: "library", declaredBytes: 10 }),
            },
          );
        const started = await handlers.uploads.POST(request());
        expect(started.status).toBe(201);
        const session = (await started.json()).data;
        await exec(
          "UPDATE creative_media SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [session.uploadId],
        );
        const pending = await handlers.uploads.POST(request());
        expect(pending.status).toBe(409);
        expect((await pending.json()).error.code).toBe(
          "UPLOAD_SESSION_PENDING",
        );
        // A terminal media projection alone cannot authorize a new hold while
        // Billing still accounts for the old upload.
        await exec(
          "UPDATE creative_media SET status='rejected',upload_state='complete',quota_state='released' WHERE id=$1",
          [session.uploadId],
        );
        const unconfirmed = await handlers.uploads.POST(request());
        expect(unconfirmed.status).toBe(409);
        expect((await unconfirmed.json()).error.code).toBe(
          "UPLOAD_SESSION_PENDING",
        );
        await exec(
          "UPDATE creative_media SET status='staging',upload_state='multipart_uploading',quota_state='reserved' WHERE id=$1",
          [session.uploadId],
        );
        const row = await claimed(session.uploadId);
        const recovery = repository();
        const runner = createMediaRecoveryRunner({
          repository: { ...recovery, listRecoverable: async () => [row] },
          storage: fixture.storage,
        });
        await expect(runner.run()).resolves.toMatchObject({
          cleaned: 1,
          failed: 0,
        });
        const ended = await handlers.uploads.POST(request());
        expect(ended.status).toBe(409);
        expect((await ended.json()).error.code).toBe("UPLOAD_SESSION_ENDED");
        expect(fixture.begin).toHaveBeenCalledTimes(1);
        expect(fixture.resume).not.toHaveBeenCalled();
        await expect(
          quota.lookup({
            workspaceId,
            reservationId: row.reservationId!,
            reservationKey: row.reservationKey,
          }),
        ).resolves.toMatchObject({ state: "released" });
        const restarted = await handlers.uploads.POST(request(randomUUID()));
        expect(restarted.status).toBe(201);
        expect((await restarted.json()).data.uploadId).not.toBe(
          session.uploadId,
        );
        expect(fixture.begin).toHaveBeenCalledTimes(2);
      });

      it("does not start a second MPU while the first idempotent begin is initializing", async () => {
        const idempotencyKey = randomUUID();
        let signalStarted!: () => void;
        let releaseBegin!: () => void;
        const beginStarted = new Promise<void>((resolve) => {
          signalStarted = resolve;
        });
        const beginGate = new Promise<void>((resolve) => {
          releaseBegin = resolve;
        });
        const base = controlledStorage();
        const blockedBegin = vi.fn(
          async (input: Parameters<PrivateObjectStoragePort["begin"]>[0]) => {
            const [persisted] = await db.transaction((tx) =>
              bound(tx).unsafe<{
                upload_state: string;
                quota_state: string;
                reservation_id: string | null;
              }>(
                "SELECT upload_state,quota_state,reservation_id FROM creative_media WHERE id=$1",
                [input.uploadId],
              ),
            );
            expect(persisted).toMatchObject({
              upload_state: "multipart_creating",
              quota_state: "reserved",
            });
            expect(persisted?.reservation_id).toBeTruthy();
            signalStarted();
            await beginGate;
            return base.begin(input);
          },
        );
        const storage: PrivateObjectStoragePort = {
          ...base.storage,
          begin: blockedBegin,
        };
        const handlers = createUploadHandlers(storage);
        const request = () =>
          new Request(
            `https://test.invalid/api/workspaces/${workspaceId}/creative/uploads`,
            {
              method: "POST",
              headers: { "Idempotency-Key": idempotencyKey },
              body: JSON.stringify({ context: "library", declaredBytes: 10 }),
            },
          );
        const firstPromise = handlers.uploads.POST(request());
        try {
          await beginStarted;
          const replay = await handlers.uploads.POST(request());
          expect(replay.status).toBe(409);
          expect(blockedBegin).toHaveBeenCalledTimes(1);
          expect(base.resume).not.toHaveBeenCalled();
        } finally {
          releaseBegin();
        }
        const first = await firstPromise;
        expect(first.status).toBe(201);
        const session = (await first.json()).data;
        expect(blockedBegin).toHaveBeenCalledTimes(1);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM creative_media WHERE id=$1",
            [session.uploadId],
          ),
        ).toBe(1);
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM billing_media_quota_reservations WHERE reservation_key=$1",
            [`creative:upload:${session.uploadId}`],
          ),
        ).toBe(1);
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
      it("rolls back terminal deletion accounting when its required audit fails", async () => {
        const { row, reservation } = await reserve();
        const storageVersion = "immutable-delete-audit-version";
        await exec(
          "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=10,storage_version=$2 WHERE id=$1",
          [row.id, storageVersion],
        );
        await quota.commit(reservation.id, 10);
        const claim = await claimed(row.id);
        await repository().withEffect(claim, "mark_cleanup_pending", (repo) =>
          repo.markCleanupPending({
            workspaceId,
            uploadId: row.id,
            code: "late-materialization",
            storageVersion,
          }),
        );
        const effect = {
          workspaceId,
          actorId,
          uploadId: row.id,
          effectKind: "delete" as const,
          reservationKey: row.reservationKey,
          objectKey: claim.objectKey,
          objectVersion: storageVersion,
          commandBindingSha256: mediaDeleteBindingSha256({
            workspaceId,
            actorId,
            uploadId: row.id,
            reservationKey: row.reservationKey,
            objectKey: claim.objectKey,
            objectVersion: storageVersion,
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
            providerRequestId: "provider-audit-delete",
            outcome: "deleted",
          }),
        );
        await exec(
          `ALTER TABLE identity_audit_events ADD CONSTRAINT fail_terminal_delete_audit CHECK (NOT (action = 'creative.media.upload.reject' AND target_id = '${row.id}'))`,
        );
        try {
          await expect(
            repository().reconcileDeleted!(claim, {
              actualBytes: 10,
              providerRequestId: "provider-audit-delete",
            }),
          ).rejects.toThrow();
        } finally {
          await exec(
            "ALTER TABLE identity_audit_events DROP CONSTRAINT fail_terminal_delete_audit",
          );
        }
        expect(await repository().lookupQuota(claim)).toMatchObject({
          state: "committed",
          actualBytes: "10",
        });
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM billing_media_quota_deletions WHERE reservation_id=$1",
            [reservation.id],
          ),
        ).toBe(0);
        const [current] = await db.transaction((tx) =>
          bound(tx).unsafe<{ quota_state: string }>(
            "SELECT quota_state FROM creative_media WHERE id=$1",
            [row.id],
          ),
        );
        expect(current?.quota_state).not.toBe("deleted");
        expect(
          await countRows(
            "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2",
            [workspaceId, row.id],
          ),
        ).toBe(0);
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
            actualBytes: 11,
            providerRequestId: "provider-immutable-delete",
          }),
        ).rejects.toThrow();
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
          const claim = await claimed(row.id, 200);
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
        "observes a real workspace lock wait and rolls back final commit after lease expiry",
        async () => {
          const { row } = await reserve();
          const checksumSha256 = "a".repeat(64);
          await exec(
            "UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',multipart_state='complete',byte_size=10,mime='image/png',checksum_sha256=$2,storage_version='native-expiry-version' WHERE id=$1",
            [row.id, checksumSha256],
          );
          const claim = await claimed(row.id, 1_000);

          let releaseBlocker!: () => void;
          let signalBlocker!: (pid: number) => void;
          const blockerReady = new Promise<number>((resolve) => {
            signalBlocker = resolve;
          });
          const blockerGate = new Promise<void>((resolve) => {
            releaseBlocker = resolve;
          });
          const blocker = secondDb!.transaction(async (tx) => {
            const [backend] = await bound(tx).unsafe<{ pid: number }>(
              "SELECT pg_backend_pid() AS pid",
            );
            await tx.execute(
              drizzleSql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
            );
            signalBlocker(Number(backend?.pid));
            await blockerGate;
          });
          const blockerPid = await blockerReady;
          const recovery = repository();
          if (!recovery.commitAndMarkReady) {
            releaseBlocker();
            await blocker;
            throw new Error("Atomic media recovery commit is unavailable.");
          }
          const operation = recovery.commitAndMarkReady(claim, {
            byteSize: 10,
            mime: "image/png",
            checksumSha256,
            width: 2,
            height: 2,
            storageVersion: "native-expiry-version",
          });

          let observed = false;
          const deadline = Date.now() + 10_000;
          try {
            while (Date.now() < deadline) {
              const activityRows = (await observe(
                "SELECT pid,pg_blocking_pids(pid) AS blockers,wait_event_type FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1",
                [nativeAppName],
              )) as Array<{
                pid: number;
                blockers: number[];
                wait_event_type: string | null;
              }>;
              if (
                activityRows.some(
                  (activity) =>
                    activity.blockers.map(Number).includes(blockerPid) &&
                    activity.wait_event_type === "Lock",
                )
              ) {
                observed = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(observed).toBe(true);
            await new Promise((resolve) => setTimeout(resolve, 1_100));
          } finally {
            releaseBlocker();
          }
          await blocker;
          await expect(operation).rejects.toThrow(/lease.*stale|stale.*lease/i);
          const [persisted] = await db.transaction((tx) =>
            bound(tx).unsafe<{ reservation_id: string | null }>(
              "SELECT reservation_id FROM creative_media WHERE id=$1",
              [row.id],
            ),
          );
          if (!persisted?.reservation_id) {
            throw new Error(
              "Native quota fixture lost its persisted reservation ID.",
            );
          }
          const lookup = await quota.lookup({
            workspaceId,
            reservationId: persisted.reservation_id,
            reservationKey: row.reservationKey,
          });
          expect(lookup).toMatchObject({ state: "held" });
          const [media] = await db.transaction((tx) =>
            bound(tx).unsafe<{ status: string; quota_state: string }>(
              "SELECT status,quota_state FROM creative_media WHERE id=$1",
              [row.id],
            ),
          );
          expect(media?.status).not.toBe("ready");
          expect(media?.quota_state).toBe("commit_pending");
          expect(
            await countRows(
              "SELECT count(*)::text AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.finalize'",
              [workspaceId, row.id],
            ),
          ).toBe(0);
        },
        30_000,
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
