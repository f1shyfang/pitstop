import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import {
  createMediaRecoveryRunner as createScopedMediaRecoveryRunner,
  type MediaRecoveryAction,
  type MediaRecoveryRepository,
} from "../../application/media-recovery";
import type {
  MediaInspection,
  MediaProbePort,
  MediaQuotaPort,
  PrivateObjectStoragePort,
  RecoverableMediaUpload,
  UploadContext,
} from "../../application/media-service";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "../postgres-creative-repository";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import {
  createPostgresMediaRecoveryRepository,
  type MediaQuotaTerminalReconciler,
} from "./postgres-media-recovery-repository";
import {
  createPostgresMediaUploadRepository,
  type MediaSqlTx,
} from "./postgres-media-repository";

vi.mock("server-only", () => ({}));

const databases = setupPgliteTestPool();

const migrationPath = fileURLToPath(
  new URL("../../../../../drizzle/0006_creative.sql", import.meta.url),
);
const workspaceId = "00000000-0000-4000-8000-000000000101";
const actorId = "00000000-0000-4000-8000-000000000102";
const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

function createMediaRecoveryRunner(
  input: Parameters<typeof createScopedMediaRecoveryRunner>[0] & {
    quota: MediaQuotaPort;
  },
) {
  const repository = input.repository;
  return createScopedMediaRecoveryRunner({
    ...input,
    repository: {
      ...repository,
      lookupQuota: (row) =>
        repository.authorize(row, "lookup_quota").then(() =>
          input.quota.lookup({
            workspaceId: row.workspaceId,
            reservationId: row.reservationId ?? undefined,
            reservationKey: row.reservationKey,
          }),
        ),
      commitQuota: (row, bytes) =>
        repository
          .authorize(row, "commit_quota")
          .then(() => input.quota.commit(row.reservationId!, bytes)),
      commitAndMarkReady: async (row, media) => {
        await repository.authorize(row, "commit_quota");
        const quota = await input.quota.lookup({
          workspaceId: row.workspaceId,
          reservationId: row.reservationId ?? undefined,
          reservationKey: row.reservationKey,
        });
        if (quota.state === "held")
          await input.quota.commit(row.reservationId!, media.byteSize);
        await repository.withEffect(row, "mark_ready", (upload) =>
          upload.markReady({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            ...media,
          }),
        );
      },
      releaseQuota: async (row) => {
        await repository.authorize(row, "release_quota");
        await input.quota.release(row.reservationId!);
        await repository.withEffect(row, "finish_cleanup", async (upload) => {
          await upload.markQuotaState({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            state: "released",
            lease: {
              token: row.recoveryLeaseToken!,
              fence: row.recoveryFence!,
              leaseUntil: row.recoveryLeaseUntil!,
            },
          });
          await upload.finishCleanup({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            state: "released",
            lease: {
              token: row.recoveryLeaseToken!,
              fence: row.recoveryFence!,
              leaseUntil: row.recoveryLeaseUntil!,
            },
          });
        });
      },
    },
  });
}

async function applyRecoveryMigration(db: PGlite) {
  await db.exec(await readFile(migrationPath, "utf8"));
  await db.exec("CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)");
  await db.query("INSERT INTO identity_workspaces (id) VALUES ($1)", [
    workspaceId,
  ]);
}

function adapters(input: {
  quotaState?: "held" | "committed" | "released" | "absent" | "unknown";
  storageState?: "complete" | "incomplete";
  recovered?: { bytes: Uint8Array; inspection: MediaInspection };
}) {
  let state = input.quotaState ?? "held";
  const quota: MediaQuotaPort = {
    reserve: vi.fn(async () => ({ id: "quota-id" })),
    commit: vi.fn(async () => {
      state = "committed";
    }),
    release: vi.fn(async () => {
      state = "released";
    }),
    lookup: vi.fn(async () => ({ state, reservationId: "quota-id" })),
  };
  const storage: PrivateObjectStoragePort = {
    uploadKey: vi.fn(() => ""),
    begin: vi.fn(async () => {
      throw new Error("unused");
    }),
    sealAndReadForVerification: vi.fn(async () => {
      throw new Error("unused");
    }),
    remove: vi.fn(async () => ({})),
    issueRead: vi.fn(async () => ""),
    putImmutable: vi.fn(async () => ({ objectKey: "", objectVersion: "" })),
    immutableKey: vi.fn(() => ""),
    readImmutable: vi.fn(async () => new Uint8Array()),
    readRange: vi.fn(async () => ({
      bytes: new Uint8Array(),
      start: 0,
      endInclusive: 0,
      totalBytes: 0,
      objectVersion: "",
      checksumSha256: "",
    })),
    readRangeImmutable: vi.fn(async () => ({
      bytes: new Uint8Array(),
      start: 0,
      endInclusive: 0,
      totalBytes: 0,
      objectVersion: "",
      checksumSha256: "",
    })),
    recoverMultipart: vi.fn(async () =>
      input.storageState === "incomplete"
        ? { state: "incomplete" as const }
        : {
            state: "complete" as const,
            bytes: input.recovered?.bytes ?? imageBytes,
            objectVersion: "immutable-v1",
          },
    ),
  };
  const probe: MediaProbePort = {
    inspect: vi.fn(
      async () =>
        input.recovered?.inspection ?? {
          kind: "image" as const,
          mime: "image/png" as const,
          width: 2,
          height: 2,
        },
    ),
  };
  return { quota, storage, probe };
}

function testRecoveryRepository(tx: MediaSqlTx): MediaRecoveryRepository {
  const upload = createPostgresMediaUploadRepository(tx);
  return {
    lookupQuota: async () => {
      throw new Error("Test quota not bound");
    },
    commitQuota: async () => {
      throw new Error("Test quota not bound");
    },
    commitAndMarkReady: async () => {
      throw new Error("Test quota not bound");
    },
    releaseQuota: async () => {
      throw new Error("Test quota not bound");
    },
    async listRecoverable(input) {
      const rows = await upload.listRecoverable({ limit: input.limit });
      const claimed: RecoverableMediaUpload[] = [];
      for (const row of rows) {
        const [lease] = await tx.unsafe<{ recovery_fence: number }>(
          `UPDATE creative_media SET recovery_lease_token=$3,recovery_lease_until=$4,recovery_fence=recovery_fence+1
            WHERE workspace_id=$1 AND id=$2 AND created_by=$5 AND object_key=$6
              AND (recovery_lease_token IS NULL OR recovery_lease_until<=now()) RETURNING recovery_fence`,
          [
            row.workspaceId,
            row.id,
            "00000000-0000-4000-8000-000000000199",
            input.leaseUntil,
            row.actorId,
            row.objectKey,
          ],
        );
        if (lease)
          claimed.push({
            ...row,
            recoveryLeaseToken: "00000000-0000-4000-8000-000000000199",
            recoveryLeaseUntil: input.leaseUntil,
            recoveryFence: Number(lease.recovery_fence),
          });
      }
      return claimed;
    },
    async authorize() {
      return true;
    },
    async withEffect<T>(
      row: RecoverableMediaUpload,
      _action: MediaRecoveryAction,
      run: (repository: typeof upload) => Promise<T>,
    ) {
      if (!row.recoveryLeaseToken || !row.recoveryFence)
        throw new Error("Missing test lease.");
      const [claim] = await tx.unsafe<{ id: string }>(
        `SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3
          AND recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>now()`,
        [
          row.workspaceId,
          row.id,
          row.actorId,
          row.recoveryLeaseToken,
          row.recoveryFence,
        ],
      );
      if (!claim) throw new Error("Test lease expired.");
      return run(upload);
    },
  };
}

async function applyProductionRecoverySchema(db: PGlite) {
  for (const migration of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0006_creative.sql",
  ]) {
    await db.exec(await readFile(`drizzle/${migration}`, "utf8"));
  }
  await db.exec(
    "ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8); CREATE TABLE billing_pilot_grants(id uuid PRIMARY KEY,workspace_id uuid NOT NULL);",
  );
}

async function addWorkspace(
  db: PGlite,
  input: { workspaceId: string; actorId: string },
) {
  await db.transaction(async (tx) => {
    await tx.query("INSERT INTO users (id,email) VALUES ($1,$2)", [
      input.actorId,
      `${input.actorId}@creative-recovery.example.test`,
    ]);
    await tx.query(
      "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Recovery',$2)",
      [input.workspaceId, input.actorId],
    );
    await tx.query(
      "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
      [input.workspaceId, input.actorId],
    );
  });
}

function productionRecoveryBindings(
  db: PGlite,
  terminalReconcile?: MediaQuotaTerminalReconciler,
) {
  const sql: CreativeSql = {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      return (await db.query<T>(query, [...values])).rows;
    },
    async begin<T>(run: (transaction: CreativeSqlTransaction) => Promise<T>) {
      return db.transaction(async (tx) =>
        run({
          async unsafe<R extends Record<string, unknown>>(
            query: string,
            values: readonly unknown[] = [],
          ) {
            return (await tx.query<R>(query, [...values])).rows;
          },
        }),
      );
    },
  };
  const access = createAppMediaRecoverySql({
    database: drizzle(db, { schema }) as unknown as AppDb,
    authorizeCapability: () => serviceCapabilityForCli("creative.jobs.run"),
  });
  return {
    repository: createPostgresMediaRecoveryRepository(
      sql,
      access,
      terminalReconcile,
    ),
    access,
  };
}

async function insertRecoveryMedia(
  db: PGlite,
  input: {
    id: string;
    workspaceId: string;
    actorId: string;
    objectKey?: string;
    status?: "staging" | "validating" | "ready" | "rejected" | "archived";
    uploadState?: string;
    quotaState?: string;
    recoveryFence?: string | number;
    updatedAt?: Date;
    expiresAt?: Date;
    storageVersion?: string | null;
    byteSize?: number | null;
  },
) {
  const canonicalKey = `creative/private/${input.workspaceId}/uploads/${input.id}`;
  const ready = input.status === "ready";
  await db.query(
    `INSERT INTO creative_media
       (workspace_id,created_by,id,object_key,context,declared_bytes,expires_at,status,upload_state,quota_state,
        updated_at,recovery_fence,storage_version,byte_size,mime,checksum_sha256)
     VALUES ($1,$2,$3,$4,'library',100,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      input.workspaceId,
      input.actorId,
      input.id,
      input.objectKey ?? canonicalKey,
      input.expiresAt ?? new Date(Date.now() - 60_000),
      input.status ?? "rejected",
      input.uploadState ?? "cleanup_pending",
      input.quotaState ?? "unknown",
      input.updatedAt ?? new Date(Date.now() - 24 * 60 * 60_000),
      input.recoveryFence ?? 0,
      input.storageVersion ?? (ready ? "ready-version" : null),
      input.byteSize ?? (ready ? 1 : null),
      ready ? "image/png" : null,
      ready ? "a".repeat(64) : null,
    ],
  );
}

async function persistedMediaRow(db: PGlite, workspaceId: string, id: string) {
  const result = await db.query<{ row_data: Record<string, unknown> }>(
    "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id],
  );
  return result.rows[0]?.row_data;
}

function withoutRecoveryClaim(row: Record<string, unknown> | undefined) {
  if (!row) return row;
  const domain = { ...row };
  delete domain.recovery_lease_token;
  delete domain.recovery_lease_until;
  delete domain.recovery_fence;
  delete domain.updated_at;
  return domain;
}

describe("persisted media upload recovery", () => {
  it("does not claim or expire an active multipart session while its owner is uploading", async () => {
    const db = await databases.acquire();
    try {
      await applyRecoveryMigration(db);
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000115";
      await repo.createIntent({
        workspaceId,
        actorId,
        uploadId: id,
        objectKey: `creative/private/${workspaceId}/uploads/${id}`,
        context: "library",
        declaredBytes: 100,
        reservationKey: `creative:upload:${id}`,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await repo.markReserved({
        workspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "b".repeat(64),
        multipartUploadId: "mpu-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      const external = adapters({
        quotaState: "held",
        storageState: "incomplete",
      });
      const runner = createMediaRecoveryRunner({
        repository: testRecoveryRepository(tx),
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 0,
        cleaned: 0,
        deferred: 0,
      });
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(
        await repo.getStaging({ workspaceId, uploadId: id }),
      ).toMatchObject({ uploadState: "multipart_uploading" });
    } finally {
      databases.release(db);
    }
  });

  it("recovers completion plus quota commit from a fresh runner and repository", async () => {
    const db = await databases.acquire();
    try {
      await applyRecoveryMigration(db);
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000111";
      await repo.createIntent({
        workspaceId,
        actorId,
        uploadId: id,
        objectKey: `creative/private/${workspaceId}/uploads/${id}`,
        context: "persona_base",
        declaredBytes: imageBytes.length,
        reservationKey: `creative:upload:${id}`,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await repo.markReserved({
        workspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "d".repeat(64),
        multipartUploadId: "mpu-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      const finalizeLease = await repo.claimFinalize({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "d".repeat(64),
        leaseToken: "00000000-0000-4000-8000-000000000188",
        leaseUntil: new Date(Date.now() + 60_000),
      });
      if (!finalizeLease) throw new Error("Expected finalize lease.");
      await repo.releaseFinalizeClaim({
        workspaceId,
        uploadId: id,
        lease: finalizeLease,
      });

      const external = adapters({
        quotaState: "held",
        storageState: "complete",
      });
      const freshRepo = createPostgresMediaUploadRepository(tx);
      const runner = createMediaRecoveryRunner({
        repository: testRecoveryRepository(tx),
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 1,
        cleaned: 0,
        deferred: 0,
      });
      expect(external.quota.commit).toHaveBeenCalledWith(
        "quota-id",
        imageBytes.length,
      );
      expect(
        await freshRepo.getStaging({ workspaceId, uploadId: id }),
      ).toMatchObject({
        status: "ready",
        uploadState: "complete",
        quotaState: "committed",
        storageVersion: "immutable-v1",
      });
    } finally {
      databases.release(db);
    }
  });

  it("holds an expired incomplete observation while a synthetic late completion resolves", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const currentActorId = randomUUID();
      await addWorkspace(db, {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
      });
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = randomUUID();
      const expiresAt = new Date(Date.now() + 60_000);
      await repo.createIntent({
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        uploadId: id,
        objectKey: `creative/private/${currentWorkspaceId}/uploads/${id}`,
        context: "library",
        declaredBytes: 100,
        reservationKey: `creative:upload:${id}`,
        expiresAt,
      });
      await repo.markReserved({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({
        workspaceId: currentWorkspaceId,
        uploadId: id,
      });
      await repo.markUploadStaging({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        uploadTokenHash: "e".repeat(64),
        multipartUploadId: "mpu-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      const finalizeLease = await repo.claimFinalize({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        uploadTokenHash: "e".repeat(64),
        leaseToken: randomUUID(),
        leaseUntil: new Date(Date.now() + 60_000),
      });
      if (!finalizeLease) throw new Error("Expected finalize lease.");
      await repo.releaseFinalizeClaim({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        lease: finalizeLease,
      });

      let resolveLateProviderEffect!: () => void;
      const lateProviderEffect = new Promise<void>((resolve) => {
        resolveLateProviderEffect = resolve;
      });
      let lateObjectExists = false;
      void lateProviderEffect.then(() => {
        lateObjectExists = true;
      });
      const external = adapters({
        quotaState: "held",
        storageState: "incomplete",
      });
      const runner = createMediaRecoveryRunner({
        repository: productionRecoveryBindings(db).repository,
        ...external,
        now: () => new Date(Date.now() + 120_000),
      });
      const beforeRecovery = await persistedMediaRow(
        db,
        currentWorkspaceId,
        id,
      );
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        cleaned: 0,
        deferred: 1,
      });
      expect(external.storage.recoverMultipart).toHaveBeenCalledOnce();
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(external.quota.release).not.toHaveBeenCalled();
      expect(external.quota.commit).not.toHaveBeenCalled();
      const beforeLateEffect = await createPostgresMediaUploadRepository(
        tx,
      ).getStaging({ workspaceId: currentWorkspaceId, uploadId: id });
      expect(beforeLateEffect).toMatchObject({
        status: "validating",
        uploadState: "multipart_completing",
        multipartState: "complete_pending",
        quotaState: "reserved",
        reservationId: "quota-id",
      });
      expect(
        withoutRecoveryClaim(
          await persistedMediaRow(db, currentWorkspaceId, id),
        ),
      ).toEqual(withoutRecoveryClaim(beforeRecovery));

      resolveLateProviderEffect();
      await lateProviderEffect;
      expect(lateObjectExists).toBe(true);
      await db.query(
        "UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
        [currentWorkspaceId, id],
      );
      const reconstructedBindings = productionRecoveryBindings(db);
      const reconstructedRunner = createMediaRecoveryRunner({
        repository: reconstructedBindings.repository,
        ...external,
        now: () => new Date(Date.now() + 120_000),
      });
      expect(await reconstructedRunner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        cleaned: 0,
        deferred: 1,
      });
      const reconstructedRepo = createPostgresMediaUploadRepository(tx);
      const afterLateEffect = await reconstructedRepo.getStaging({
        workspaceId: currentWorkspaceId,
        uploadId: id,
      });
      expect(afterLateEffect).toMatchObject({
        status: "validating",
        uploadState: "multipart_completing",
        multipartState: "complete_pending",
        quotaState: "reserved",
        reservationId: "quota-id",
      });
      expect(
        withoutRecoveryClaim(
          await persistedMediaRow(db, currentWorkspaceId, id),
        ),
      ).toEqual(withoutRecoveryClaim(beforeRecovery));
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("rolls back an eligible cleanup mutation and audit when the lease expires before the same-AppTx final fence", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN =
      "creative-recovery-final-fence-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const currentActorId = randomUUID();
      await addWorkspace(db, {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
      });
      const id = randomUUID();
      await insertRecoveryMedia(db, {
        id,
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        quotaState: "released",
      });
      const access = productionRecoveryBindings(db).access;
      const leaseToken = randomUUID();
      const leaseUntil = new Date(Date.now() + 60_000);
      const fence = await access.claim({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        actorId: currentActorId,
        leaseToken,
        leaseUntil,
      });
      expect(fence).toBe(1);
      const input = {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        uploadId: id,
        objectKey: `creative/private/${currentWorkspaceId}/uploads/${id}`,
        reservationKey: `creative:upload:${id}`,
        reservationId: null,
        leaseToken,
        fence: fence!,
        action: "finish_cleanup" as const,
      };
      const auditCount = async () =>
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.reject'",
            [currentWorkspaceId, id],
          )
        ).rows[0]!.count;
      const beforeAudit = await auditCount();
      const before = await persistedMediaRow(db, currentWorkspaceId, id);

      await expect(
        access.withEffect(input, async (_appTx, tx) => {
          await tx.unsafe(
            `UPDATE creative_media SET upload_state='complete',multipart_state='aborted',recovery_lease_until=clock_timestamp()-interval '1 second'
            WHERE workspace_id=$1 AND id=$2`,
            [currentWorkspaceId, id],
          );
          return "staged";
        }),
      ).rejects.toThrow("lease is stale");

      expect(await auditCount()).toBe(beforeAudit);
      expect(await persistedMediaRow(db, currentWorkspaceId, id)).toEqual(
        before,
      );

      await expect(
        access.withEffect(input, async (_appTx, tx) => {
          await tx.unsafe(
            `UPDATE creative_media SET upload_state='complete',multipart_state='aborted' WHERE workspace_id=$1 AND id=$2`,
            [currentWorkspaceId, id],
          );
          return "committed";
        }),
      ).resolves.toBe("committed");
      expect(await auditCount()).toBe(beforeAudit + 1);
      const [afterSuccess] = (
        await db.query<{ upload_state: string; multipart_state: string }>(
          "SELECT upload_state,multipart_state FROM creative_media WHERE workspace_id=$1 AND id=$2",
          [currentWorkspaceId, id],
        )
      ).rows;
      expect(afterSuccess).toEqual({
        upload_state: "complete",
        multipart_state: "aborted",
      });
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("holds a revoked creator's cleanup without a definitive provider receipt", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const currentActorId = randomUUID();
      await addWorkspace(db, {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
      });
      const successorActorId = randomUUID();
      await db.query("INSERT INTO users (id,email) VALUES ($1,$2)", [
        successorActorId,
        `${successorActorId}@creative-recovery.example.test`,
      ]);
      await db.query(
        "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
        [currentWorkspaceId, successorActorId],
      );
      await db.query(
        "UPDATE identity_workspaces SET owner_user_id=$2 WHERE id=$1",
        [currentWorkspaceId, successorActorId],
      );
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = randomUUID();
      await repo.createIntent({
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        uploadId: id,
        objectKey: `creative/private/${currentWorkspaceId}/uploads/${id}`,
        context: "library",
        declaredBytes: 100,
        reservationKey: `creative:upload:${id}`,
        expiresAt: new Date(Date.now() - 1_000),
      });
      await repo.markReserved({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({
        workspaceId: currentWorkspaceId,
        uploadId: id,
      });
      await repo.markUploadStaging({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        uploadTokenHash: "a".repeat(64),
        multipartUploadId: "late-create-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      await repo.markCleanupPending({
        workspaceId: currentWorkspaceId,
        uploadId: id,
        code: "expired",
      });
      await db.query(
        "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
        [currentWorkspaceId, currentActorId],
      );

      const external = adapters({ quotaState: "held" });
      const runner = createMediaRecoveryRunner({
        repository: productionRecoveryBindings(db).repository,
        ...external,
      });
      const beforeRecovery = await persistedMediaRow(
        db,
        currentWorkspaceId,
        id,
      );
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        cleaned: 0,
        deferred: 1,
      });
      expect(external.storage.remove).toHaveBeenCalledOnce();
      expect(external.storage.recoverMultipart).not.toHaveBeenCalled();
      expect(external.quota.release).not.toHaveBeenCalled();
      expect(external.quota.commit).not.toHaveBeenCalled();
      const persisted = await createPostgresMediaUploadRepository(
        tx,
      ).getStaging({ workspaceId: currentWorkspaceId, uploadId: id });
      expect(persisted).toMatchObject({
        status: "rejected",
        uploadState: "cleanup_pending",
        multipartState: "abort_pending",
        quotaState: "release_pending",
        reservationId: "quota-id",
      });
      expect(persisted?.storageVersion).toBeUndefined();
      expect(
        withoutRecoveryClaim(
          await persistedMediaRow(db, currentWorkspaceId, id),
        ),
      ).toEqual(withoutRecoveryClaim(beforeRecovery));
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("keeps committed quota held when no terminal deletion reconciler is supplied", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const currentActorId = randomUUID();
      await addWorkspace(db, {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
      });
      const id = randomUUID();
      await insertRecoveryMedia(db, {
        id,
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        status: "rejected",
        uploadState: "cleanup_pending",
        quotaState: "committed",
        storageVersion: "persisted-object-version",
        byteSize: 123,
      });

      const external = adapters({ quotaState: "committed" });
      const runner = createMediaRecoveryRunner({
        repository: productionRecoveryBindings(db).repository,
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        cleaned: 0,
        deferred: 1,
      });
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(external.quota.release).not.toHaveBeenCalled();
      expect(external.quota.commit).not.toHaveBeenCalled();
      const persisted = await db.query<{
        status: string;
        upload_state: string;
        quota_state: string;
        storage_version: string;
        byte_size: number;
      }>(
        "SELECT status,upload_state,quota_state,storage_version,byte_size FROM creative_media WHERE workspace_id=$1 AND id=$2",
        [currentWorkspaceId, id],
      );
      expect(persisted.rows[0]).toMatchObject({
        status: "rejected",
        upload_state: "cleanup_pending",
        quota_state: "committed",
        storage_version: "persisted-object-version",
        byte_size: 123,
      });
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("rolls back cleanup when a synthetic terminal reconciler does not settle quota", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const currentActorId = randomUUID();
      await addWorkspace(db, {
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
      });
      const id = randomUUID();
      await insertRecoveryMedia(db, {
        id,
        workspaceId: currentWorkspaceId,
        actorId: currentActorId,
        status: "rejected",
        uploadState: "cleanup_pending",
        quotaState: "committed",
        storageVersion: "persisted-object-version",
        byteSize: 123,
      });

      const external = adapters({ quotaState: "committed" });
      vi.mocked(external.storage.remove).mockResolvedValue({
        providerRequestId: "synthetic-delete-request",
      });
      const terminalReconcile = vi.fn(
        async (
          _tx: Parameters<MediaQuotaTerminalReconciler>[0],
          facts: Parameters<MediaQuotaTerminalReconciler>[1],
        ) => {
          expect(facts).toMatchObject({
            providerRequestId: "synthetic-delete-request",
            actualBytes: 123,
            outcome: "deleted",
          });
          throw new Error(
            "Synthetic reconciler intentionally does not settle quota.",
          );
        },
      );
      const bindings = productionRecoveryBindings(db, terminalReconcile);
      const runner = createMediaRecoveryRunner({
        repository: bindings.repository,
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        cleaned: 0,
        deferred: 0,
        failed: 1,
      });
      expect(external.storage.remove).toHaveBeenCalledOnce();
      expect(external.storage.remove).toHaveBeenCalledWith(
        expect.objectContaining({ objectVersion: "persisted-object-version" }),
      );
      expect(external.quota.release).not.toHaveBeenCalled();
      expect(external.quota.commit).not.toHaveBeenCalled();
      expect(terminalReconcile).toHaveBeenCalledOnce();
      const persisted = await db.query<{
        status: string;
        upload_state: string;
        quota_state: string;
      }>(
        "SELECT status,upload_state,quota_state FROM creative_media WHERE workspace_id=$1 AND id=$2",
        [currentWorkspaceId, id],
      );
      expect(persisted.rows[0]).toMatchObject({
        status: "rejected",
        upload_state: "cleanup_pending",
        quota_state: "committed",
      });
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("leaves an ambiguous quota outcome pending without marking the row ready", async () => {
    const db = await databases.acquire();
    try {
      await applyRecoveryMigration(db);
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000113";
      await repo.createIntent({
        workspaceId,
        actorId,
        uploadId: id,
        objectKey: `creative/private/${workspaceId}/uploads/${id}`,
        context: "persona_base",
        declaredBytes: imageBytes.length,
        reservationKey: `creative:upload:${id}`,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await repo.markReserved({
        workspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "f".repeat(64),
        multipartUploadId: "mpu-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      const finalizeLease = await repo.claimFinalize({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "f".repeat(64),
        leaseToken: "00000000-0000-4000-8000-000000000189",
        leaseUntil: new Date(Date.now() + 60_000),
      });
      if (!finalizeLease) throw new Error("Expected finalize lease.");
      await repo.recordVerified({
        workspaceId,
        uploadId: id,
        byteSize: imageBytes.length,
        mime: "image/png",
        checksumSha256: "a".repeat(64),
        width: 2,
        height: 2,
        storageVersion: "immutable-v1",
        lease: finalizeLease,
      });
      await repo.releaseFinalizeClaim({
        workspaceId,
        uploadId: id,
        lease: finalizeLease,
      });
      const external = adapters({ quotaState: "unknown" });
      const runner = createMediaRecoveryRunner({
        repository: testRecoveryRepository(tx),
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 1,
        ready: 0,
        deferred: 1,
      });
      expect(
        await createPostgresMediaUploadRepository(tx).getStaging({
          workspaceId,
          uploadId: id,
        }),
      ).toMatchObject({
        status: "validating",
        uploadState: "quota_commit_pending",
        quotaState: "unknown",
      });
    } finally {
      databases.release(db);
    }
  });

  it("keeps a committed quota cleanup durable without deleting bytes or claiming completion", async () => {
    const db = await databases.acquire();
    try {
      await applyRecoveryMigration(db);
      const tx: MediaSqlTx = {
        async unsafe<R extends Record<string, unknown>>(
          query: string,
          values?: readonly unknown[],
        ) {
          return (await db.query<R>(query, values ? [...values] : undefined))
            .rows;
        },
      };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000114";
      await repo.createIntent({
        workspaceId,
        actorId,
        uploadId: id,
        objectKey: `creative/private/${workspaceId}/uploads/${id}`,
        context: "library",
        declaredBytes: 100,
        reservationKey: `creative:upload:${id}`,
        expiresAt: new Date(Date.now() - 1_000),
      });
      await repo.markReserved({
        workspaceId,
        uploadId: id,
        reservationId: "quota-id",
      });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({
        workspaceId,
        uploadId: id,
        uploadTokenHash: "a".repeat(64),
        multipartUploadId: "mpu-id",
        partSize: 8_388_608,
        expectedParts: 1,
      });
      const external = adapters({
        quotaState: "committed",
        storageState: "incomplete",
      });
      const runner = createMediaRecoveryRunner({
        repository: testRecoveryRepository(tx),
        ...external,
      });
      expect(await runner.run()).toMatchObject({
        visited: 1,
        cleaned: 0,
        deferred: 1,
      });
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(
        await createPostgresMediaUploadRepository(tx).getStaging({
          workspaceId,
          uploadId: id,
        }),
      ).toMatchObject({
        status: "staging",
        uploadState: "multipart_uploading",
      });
    } finally {
      databases.release(db);
    }
  });

  it("uses the production selector and service claim to progress past invalid prefixes", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const currentWorkspaceId = randomUUID();
      const actorId = randomUUID();
      await addWorkspace(db, { workspaceId: currentWorkspaceId, actorId });

      const invalidIds: string[] = [];
      const invalidUpdatedAt = new Date(Date.now() - 30 * 24 * 60 * 60_000);
      for (let index = 0; index < 24; index++) {
        const archivedId = randomUUID();
        const malformedKeyId = randomUUID();
        const orphanId = randomUUID();
        const unsafeFenceId = randomUUID();
        for (const id of [archivedId, malformedKeyId, orphanId, unsafeFenceId])
          invalidIds.push(id);
        await insertRecoveryMedia(db, {
          id: archivedId,
          workspaceId: currentWorkspaceId,
          actorId,
          status: "archived",
          updatedAt: invalidUpdatedAt,
        });
        await insertRecoveryMedia(db, {
          id: malformedKeyId,
          workspaceId: currentWorkspaceId,
          actorId,
          objectKey: `creative/private/${currentWorkspaceId}/wrong/${malformedKeyId}`,
          updatedAt: invalidUpdatedAt,
        });
        await insertRecoveryMedia(db, {
          id: orphanId,
          workspaceId: randomUUID(),
          actorId,
          updatedAt: invalidUpdatedAt,
        });
        await insertRecoveryMedia(db, {
          id: unsafeFenceId,
          workspaceId: currentWorkspaceId,
          actorId,
          recoveryFence: "9007199254740991",
          updatedAt: invalidUpdatedAt,
        });
      }
      const readyId = randomUUID();
      invalidIds.push(readyId);
      await insertRecoveryMedia(db, {
        id: readyId,
        workspaceId: currentWorkspaceId,
        actorId,
        status: "ready",
        uploadState: "complete",
        quotaState: "committed",
        updatedAt: invalidUpdatedAt,
      });

      const unknownQuotaId = "00000000-0000-4000-8000-000000000202";
      const committedQuotaId = "00000000-0000-4000-8000-000000000203";
      const unknownUpdatedAt = new Date(Date.now() - 10 * 24 * 60 * 60_000);
      const committedUpdatedAt = new Date(Date.now() - 9 * 24 * 60 * 60_000);
      await insertRecoveryMedia(db, {
        id: unknownQuotaId,
        workspaceId: currentWorkspaceId,
        actorId,
        status: "rejected",
        uploadState: "cleanup_pending",
        quotaState: "unknown",
        recoveryFence: 0,
        updatedAt: unknownUpdatedAt,
      });
      await insertRecoveryMedia(db, {
        id: committedQuotaId,
        workspaceId: currentWorkspaceId,
        actorId,
        status: "rejected",
        uploadState: "cleanup_pending",
        quotaState: "committed",
        updatedAt: committedUpdatedAt,
      });

      const excludedBefore = await db.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(m) AS row_data FROM creative_media m
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [invalidIds],
      );
      const unknownBefore = await db.query<{
        recovery_lease_token: string | null;
        recovery_fence: string | number;
        updated_at: Date;
      }>(
        `SELECT recovery_lease_token,recovery_fence,updated_at
           FROM creative_media WHERE id=$1`,
        [unknownQuotaId],
      );
      const committedBefore = await db.query<{ updated_at: Date }>(
        `SELECT updated_at FROM creative_media WHERE id=$1`,
        [committedQuotaId],
      );

      const unknownExternal = adapters({ quotaState: "unknown" });
      const firstRunner = createMediaRecoveryRunner({
        repository: productionRecoveryBindings(db).repository,
        ...unknownExternal,
      });
      await expect(firstRunner.run({ limit: 1 })).resolves.toMatchObject({
        visited: 1,
        deferred: 1,
        cleaned: 0,
      });
      expect(unknownExternal.quota.lookup).toHaveBeenCalledTimes(1);
      expect(unknownExternal.quota.release).not.toHaveBeenCalled();
      expect(unknownExternal.quota.commit).not.toHaveBeenCalled();
      expect(unknownExternal.storage.remove).not.toHaveBeenCalled();
      expect(unknownExternal.storage.recoverMultipart).not.toHaveBeenCalled();

      const afterUnknown = await db.query<{
        recovery_lease_token: string | null;
        recovery_fence: string | number;
        updated_at: Date;
      }>(
        `SELECT recovery_lease_token,recovery_fence,updated_at
           FROM creative_media WHERE id=$1`,
        [unknownQuotaId],
      );
      expect(afterUnknown.rows[0]?.recovery_lease_token).toBeTruthy();
      expect(String(afterUnknown.rows[0]?.recovery_fence)).toBe("1");
      expect(afterUnknown.rows[0]?.updated_at.getTime()).toBeGreaterThan(
        unknownBefore.rows[0]?.updated_at.getTime() ?? 0,
      );
      const { access } = productionRecoveryBindings(db);
      await expect(
        access.claim({
          workspaceId: currentWorkspaceId,
          uploadId: unknownQuotaId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 120_000),
        }),
      ).resolves.toBeNull();
      await db.query(
        `UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second'
          WHERE id=$1`,
        [unknownQuotaId],
      );

      const committedExternal = adapters({ quotaState: "committed" });
      const nextRunner = createMediaRecoveryRunner({
        repository: productionRecoveryBindings(db).repository,
        ...committedExternal,
      });
      await expect(nextRunner.run({ limit: 1 })).resolves.toMatchObject({
        visited: 1,
        deferred: 1,
        cleaned: 0,
      });
      expect(committedExternal.quota.lookup).toHaveBeenCalledTimes(1);
      expect(committedExternal.quota.release).not.toHaveBeenCalled();
      expect(committedExternal.quota.commit).not.toHaveBeenCalled();
      expect(committedExternal.storage.remove).not.toHaveBeenCalled();
      expect(committedExternal.storage.recoverMultipart).not.toHaveBeenCalled();
      const committedAfter = await db.query<{
        recovery_lease_token: string | null;
        recovery_fence: string | number;
        updated_at: Date;
      }>(
        `SELECT recovery_lease_token,recovery_fence,updated_at
           FROM creative_media WHERE id=$1`,
        [committedQuotaId],
      );
      expect(committedAfter.rows[0]?.recovery_lease_token).toBeTruthy();
      expect(String(committedAfter.rows[0]?.recovery_fence)).toBe("1");
      expect(committedAfter.rows[0]?.updated_at.getTime()).toBeGreaterThan(
        committedBefore.rows[0]?.updated_at.getTime() ?? 0,
      );

      const resumed = await productionRecoveryBindings(
        db,
      ).repository.listRecoverable({
        limit: 1,
        leaseUntil: new Date(Date.now() + 120_000),
      });
      expect(resumed.map((row) => row.id)).toEqual([unknownQuotaId]);
      expect(resumed[0]?.recoveryFence).toBe(2);

      const excludedAfter = await db.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(m) AS row_data FROM creative_media m
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [invalidIds],
      );
      expect(excludedAfter.rows).toEqual(excludedBefore.rows);
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("bounds final media claims at the safe fence and leaves stale eligibility untouched", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-recovery-pglite-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      await addWorkspace(db, { workspaceId, actorId });
      const boundaryId = "00000000-0000-4000-8000-000000000204";
      await insertRecoveryMedia(db, {
        id: boundaryId,
        workspaceId,
        actorId,
        status: "rejected",
        uploadState: "cleanup_pending",
        quotaState: "unknown",
        recoveryFence: "9007199254740990",
      });
      const { access } = productionRecoveryBindings(db);
      const leaseUntil = new Date(Date.now() + 120_000);
      const beforeExpiredProposal = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [boundaryId],
      );
      await expect(
        access.claim({
          workspaceId,
          uploadId: boundaryId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() - 1_000),
        }),
      ).resolves.toBeNull();
      const afterExpiredProposal = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [boundaryId],
      );
      expect(afterExpiredProposal.rows).toEqual(beforeExpiredProposal.rows);

      await expect(
        access.claim({
          workspaceId,
          uploadId: boundaryId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil,
        }),
      ).resolves.toBe(Number.MAX_SAFE_INTEGER);
      await db.query(
        `UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second'
          WHERE id=$1`,
        [boundaryId],
      );
      const atExhaustedFence = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [boundaryId],
      );
      await expect(
        access.claim({
          workspaceId,
          uploadId: boundaryId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil,
        }),
      ).resolves.toBeNull();
      const afterExhaustedFence = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [boundaryId],
      );
      expect(afterExhaustedFence.rows).toEqual(atExhaustedFence.rows);

      const malformedKeyId = randomUUID();
      await insertRecoveryMedia(db, {
        id: malformedKeyId,
        workspaceId,
        actorId,
        objectKey: `creative/private/${workspaceId}/bad/${malformedKeyId}`,
      });
      const malformedBefore = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [malformedKeyId],
      );
      await expect(
        access.claim({
          workspaceId,
          uploadId: malformedKeyId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil,
        }),
      ).resolves.toBeNull();
      const malformedAfter = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [malformedKeyId],
      );
      expect(malformedAfter.rows).toEqual(malformedBefore.rows);

      const orphanWorkspaceId = randomUUID();
      const orphanId = randomUUID();
      await insertRecoveryMedia(db, {
        id: orphanId,
        workspaceId: orphanWorkspaceId,
        actorId,
      });
      const orphanBefore = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [orphanId],
      );
      await expect(
        access.claim({
          workspaceId: orphanWorkspaceId,
          uploadId: orphanId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil,
        }),
      ).resolves.toBeNull();
      const orphanAfter = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [orphanId],
      );
      expect(orphanAfter.rows).toEqual(orphanBefore.rows);

      const changedEligibilityId = randomUUID();
      await insertRecoveryMedia(db, {
        id: changedEligibilityId,
        workspaceId,
        actorId,
      });
      await db.query(
        "UPDATE creative_media SET status='archived' WHERE id=$1",
        [changedEligibilityId],
      );
      const changedBefore = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [changedEligibilityId],
      );
      await expect(
        access.claim({
          workspaceId,
          uploadId: changedEligibilityId,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil,
        }),
      ).resolves.toBeNull();
      const changedAfter = await db.query<{ row_data: unknown }>(
        "SELECT to_jsonb(m) AS row_data FROM creative_media m WHERE id=$1",
        [changedEligibilityId],
      );
      expect(changedAfter.rows).toEqual(changedBefore.rows);
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });

  it("accepts canonical lexical UUIDs without RFC version or variant bits", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN =
      "creative-recovery-nil-uuid-synthetic-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const db = await databases.acquire();
    try {
      await applyProductionRecoverySchema(db);
      const nil = "00000000-0000-0000-0000-000000000000";
      await addWorkspace(db, { workspaceId: nil, actorId: nil });
      await insertRecoveryMedia(db, {
        id: nil,
        workspaceId: nil,
        actorId: nil,
      });
      const { access } = productionRecoveryBindings(db);
      await expect(
        access.claim({
          workspaceId: nil,
          uploadId: nil,
          actorId: nil,
          leaseToken: nil,
          leaseUntil: new Date(Date.now() + 60_000),
        }),
      ).resolves.toBe(1);
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      databases.release(db);
    }
  });
});

const mp4HeaderBytes = new Uint8Array([
  0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0,
]);
const mp3HeaderBytes = new Uint8Array([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]);

const imageInspection: MediaInspection = {
  kind: "image",
  mime: "image/png",
  width: 2,
  height: 2,
};

type SourceClassFixture = {
  context: UploadContext;
  maxBytes: number;
  bytes: Uint8Array;
  inspection: MediaInspection;
};

/**
 * Recovery sizes multipart completion and validates bytes per upload source
 * class. `library` and `persona_base` already run above; `generated_output` is
 * excluded because migration 0006 requires its job lineage and committed
 * reservation, so it never enters the multipart recovery path.
 */
const untestedSourceClasses: SourceClassFixture[] = [
  {
    context: "composer",
    maxBytes: 52_428_800,
    bytes: imageBytes,
    inspection: imageInspection,
  },
  {
    context: "custom",
    maxBytes: 52_428_800,
    bytes: imageBytes,
    inspection: imageInspection,
  },
  {
    context: "ai_reference",
    maxBytes: 10_485_760,
    bytes: imageBytes,
    inspection: imageInspection,
  },
  {
    context: "product_image",
    maxBytes: 10_485_760,
    bytes: imageBytes,
    inspection: imageInspection,
  },
  {
    context: "slideshow_member",
    maxBytes: 10_485_760,
    bytes: imageBytes,
    inspection: imageInspection,
  },
  {
    context: "demo_video",
    maxBytes: 104_857_600,
    bytes: mp4HeaderBytes,
    inspection: {
      kind: "video",
      mime: "video/mp4",
      width: 2,
      height: 2,
      durationMs: 1_000,
    },
  },
  {
    context: "pronunciation_audio",
    maxBytes: 10_485_760,
    bytes: mp3HeaderBytes,
    inspection: { kind: "audio", mime: "audio/mpeg", durationMs: 1_000 },
  },
];

function mediaSql(db: PGlite): MediaSqlTx {
  return {
    async unsafe<R extends Record<string, unknown>>(
      query: string,
      values?: readonly unknown[],
    ) {
      return (await db.query<R>(query, values ? [...values] : undefined)).rows;
    },
  };
}

/**
 * Local stand-in for the Publishing retention table: production binds it to
 * Publishing placements, snapshots and approvals, while recovery only reads
 * workspace_id, media_id and released_at.
 */
async function applyRetentionHoldSchema(db: PGlite) {
  await db.exec(`CREATE TABLE creative_instagram_copy_retentions (
    workspace_id uuid NOT NULL,
    media_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    released_at timestamptz,
    PRIMARY KEY (workspace_id, media_id)
  )`);
}

async function holdRetainedCopy(
  db: PGlite,
  input: { workspaceId: string; mediaId: string },
) {
  await db.query(
    "INSERT INTO creative_instagram_copy_retentions (workspace_id,media_id) VALUES ($1,$2)",
    [input.workspaceId, input.mediaId],
  );
}

async function releaseRetainedCopy(
  db: PGlite,
  input: { workspaceId: string; mediaId: string },
) {
  await db.query(
    "UPDATE creative_instagram_copy_retentions SET released_at=clock_timestamp() WHERE workspace_id=$1 AND media_id=$2 AND released_at IS NULL",
    [input.workspaceId, input.mediaId],
  );
}

async function expireRecoveryLease(
  db: PGlite,
  input: { workspaceId: string; mediaId: string },
) {
  await db.query(
    "UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
    [input.workspaceId, input.mediaId],
  );
}

async function cleanupAuditCount(
  db: PGlite,
  input: { workspaceId: string; mediaId: string },
) {
  const result = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.reject'",
    [input.workspaceId, input.mediaId],
  );
  return result.rows[0]!.count;
}

async function deleteEffectRows(
  db: PGlite,
  input: { workspaceId: string; mediaId: string },
) {
  const result = await db.query<{
    outcome: string;
    provider_request_id: string | null;
    object_version: string | null;
    multipart_upload_id: string | null;
  }>(
    "SELECT outcome,provider_request_id,object_version,multipart_upload_id FROM creative_media_effects WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'",
    [input.workspaceId, input.mediaId],
  );
  return result.rows;
}

async function createMultipartUpload(
  db: PGlite,
  input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    context: UploadContext;
    declaredBytes: number;
    expiresAt: Date;
    finalize: boolean;
  },
) {
  const { workspaceId, actorId, uploadId } = input;
  const repository = createPostgresMediaUploadRepository(mediaSql(db));
  const uploadTokenHash = "7".repeat(64);
  const objectKey = `creative/private/${workspaceId}/uploads/${uploadId}`;
  await repository.createIntent({
    workspaceId,
    actorId,
    uploadId,
    objectKey,
    context: input.context,
    declaredBytes: input.declaredBytes,
    reservationKey: `creative:upload:${uploadId}`,
    expiresAt: input.expiresAt,
  });
  await repository.markReserved({
    workspaceId,
    uploadId,
    reservationId: "quota-id",
  });
  await repository.markMultipartCreating({ workspaceId, uploadId });
  await repository.markUploadStaging({
    workspaceId,
    uploadId,
    uploadTokenHash,
    multipartUploadId: `mpu-${uploadId}`,
    partSize: 8_388_608,
    expectedParts: 1,
  });
  if (input.finalize) {
    const lease = await repository.claimFinalize({
      workspaceId,
      uploadId,
      uploadTokenHash,
      leaseToken: randomUUID(),
      leaseUntil: new Date(Date.now() + 60_000),
    });
    if (!lease) throw new Error("Expected finalize lease.");
    await repository.releaseFinalizeClaim({ workspaceId, uploadId, lease });
  }
  // Billing records the ledger family with the reservation; recovery refuses a
  // reservation id that has no resolved family.
  await db.query(
    "UPDATE creative_media SET quota_ledger_family='legacy' WHERE workspace_id=$1 AND id=$2",
    [workspaceId, uploadId],
  );
}

async function withRecoveryCapability<T>(run: () => Promise<T>) {
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  process.env.INTERNAL_JOB_TOKEN =
    "creative-recovery-retention-synthetic-token";
  process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
  try {
    return await run();
  } finally {
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  }
}

describe("multipart recovery across untested source classes", () => {
  it.each(untestedSourceClasses)(
    "recovers a late multipart completion for the $context source class",
    async (fixture) => {
      await withRecoveryCapability(async () => {
        const db = await databases.acquire();
        try {
          await applyProductionRecoverySchema(db);
          const currentWorkspaceId = randomUUID();
          const currentActorId = randomUUID();
          await addWorkspace(db, {
            workspaceId: currentWorkspaceId,
            actorId: currentActorId,
          });
          const id = randomUUID();
          await createMultipartUpload(db, {
            workspaceId: currentWorkspaceId,
            actorId: currentActorId,
            uploadId: id,
            context: fixture.context,
            declaredBytes: fixture.bytes.byteLength,
            expiresAt: new Date(Date.now() + 60_000),
            finalize: true,
          });

          const external = adapters({
            quotaState: "held",
            storageState: "complete",
            recovered: {
              bytes: fixture.bytes,
              inspection: fixture.inspection,
            },
          });
          const runner = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 180_000),
          });
          expect(await runner.run()).toMatchObject({
            visited: 1,
            ready: 1,
            cleaned: 0,
            deferred: 0,
            failed: 0,
          });
          expect(external.storage.recoverMultipart).toHaveBeenCalledOnce();
          expect(external.storage.recoverMultipart).toHaveBeenCalledWith(
            expect.objectContaining({
              uploadId: id,
              multipartUploadId: `mpu-${id}`,
              declaredBytes: fixture.bytes.byteLength,
              expectedParts: 1,
              maxBytes: fixture.maxBytes,
            }),
          );
          expect(external.quota.commit).toHaveBeenCalledOnce();
          expect(external.quota.commit).toHaveBeenCalledWith(
            "quota-id",
            fixture.bytes.byteLength,
          );
          expect(external.quota.release).not.toHaveBeenCalled();
          expect(external.storage.remove).not.toHaveBeenCalled();
          expect(
            await createPostgresMediaUploadRepository(mediaSql(db)).getStaging({
              workspaceId: currentWorkspaceId,
              uploadId: id,
            }),
          ).toMatchObject({
            context: fixture.context,
            status: "ready",
            uploadState: "complete",
            quotaState: "committed",
            storageVersion: "immutable-v1",
            byteSize: fixture.bytes.byteLength,
          });

          await expireRecoveryLease(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          const replayed = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 240_000),
          });
          expect(await replayed.run()).toMatchObject({
            visited: 0,
            ready: 0,
            cleaned: 0,
            deferred: 0,
            failed: 0,
          });
          expect(external.storage.recoverMultipart).toHaveBeenCalledOnce();
          expect(external.quota.commit).toHaveBeenCalledOnce();
          expect(external.quota.release).not.toHaveBeenCalled();
          expect(external.storage.remove).not.toHaveBeenCalled();
        } finally {
          databases.release(db);
        }
      });
    },
  );

  it.each(untestedSourceClasses)(
    "reclaims an abandoned $context upload and releases it after the hold",
    async (fixture) => {
      await withRecoveryCapability(async () => {
        const db = await databases.acquire();
        try {
          await applyProductionRecoverySchema(db);
          await applyRetentionHoldSchema(db);
          const currentWorkspaceId = randomUUID();
          const currentActorId = randomUUID();
          await addWorkspace(db, {
            workspaceId: currentWorkspaceId,
            actorId: currentActorId,
          });
          const id = randomUUID();
          await createMultipartUpload(db, {
            workspaceId: currentWorkspaceId,
            actorId: currentActorId,
            uploadId: id,
            context: fixture.context,
            declaredBytes: fixture.bytes.byteLength,
            expiresAt: new Date(Date.now() - 1_000),
            finalize: false,
          });
          const objectKey = `creative/private/${currentWorkspaceId}/uploads/${id}`;
          const external = adapters({
            quotaState: "held",
            storageState: "incomplete",
          });

          const uncertain = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
          });
          expect(await uncertain.run()).toMatchObject({
            visited: 1,
            ready: 0,
            cleaned: 0,
            deferred: 1,
            failed: 0,
          });
          expect(external.storage.recoverMultipart).not.toHaveBeenCalled();
          expect(external.storage.remove).toHaveBeenCalledOnce();
          expect(external.storage.remove).toHaveBeenCalledWith(
            expect.objectContaining({
              workspaceId: currentWorkspaceId,
              objectKey,
              multipartUploadId: `mpu-${id}`,
            }),
          );
          expect(external.quota.release).not.toHaveBeenCalled();
          expect(external.quota.commit).not.toHaveBeenCalled();
          expect(
            await deleteEffectRows(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toEqual([
            {
              outcome: "intent",
              provider_request_id: null,
              object_version: null,
              multipart_upload_id: `mpu-${id}`,
            },
          ]);
          expect(
            await cleanupAuditCount(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toBe(0);

          await holdRetainedCopy(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          await expireRecoveryLease(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          const retained = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 240_000),
          });
          expect(await retained.run()).toMatchObject({
            visited: 1,
            ready: 0,
            cleaned: 0,
            deferred: 0,
            failed: 1,
          });
          expect(external.storage.remove).toHaveBeenCalledOnce();
          expect(external.quota.release).not.toHaveBeenCalled();
          expect(
            await deleteEffectRows(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toHaveLength(1);

          await expireRecoveryLease(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          const repeated = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 300_000),
          });
          expect(await repeated.run()).toMatchObject({
            visited: 1,
            ready: 0,
            cleaned: 0,
            deferred: 0,
            failed: 1,
          });
          expect(external.storage.remove).toHaveBeenCalledOnce();
          expect(external.quota.release).not.toHaveBeenCalled();
          expect(
            await persistedMediaRow(db, currentWorkspaceId, id),
          ).toMatchObject({
            status: "rejected",
            upload_state: "cleanup_pending",
            multipart_state: "abort_pending",
            quota_state: "release_pending",
            storage_version: null,
            byte_size: null,
          });
          const [claimed] = (
            await db.query<{ recovery_fence: string | number }>(
              "SELECT recovery_fence FROM creative_media WHERE workspace_id=$1 AND id=$2",
              [currentWorkspaceId, id],
            )
          ).rows;
          expect(String(claimed?.recovery_fence)).toBe("3");
          expect(
            await cleanupAuditCount(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toBe(0);

          await releaseRetainedCopy(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          await expireRecoveryLease(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          vi.mocked(external.storage.remove).mockResolvedValue({
            providerRequestId: "synthetic-retention-release",
          });
          const released = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 360_000),
          });
          expect(await released.run()).toMatchObject({
            visited: 1,
            ready: 0,
            cleaned: 1,
            deferred: 0,
            failed: 0,
          });
          expect(external.storage.remove).toHaveBeenCalledTimes(2);
          expect(external.quota.release).toHaveBeenCalledOnce();
          expect(external.quota.release).toHaveBeenCalledWith("quota-id");
          expect(external.quota.commit).not.toHaveBeenCalled();
          expect(
            await deleteEffectRows(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toEqual([
            {
              outcome: "deleted",
              provider_request_id: "synthetic-retention-release",
              object_version: null,
              multipart_upload_id: `mpu-${id}`,
            },
          ]);
          expect(
            await cleanupAuditCount(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toBe(1);
          expect(
            await persistedMediaRow(db, currentWorkspaceId, id),
          ).toMatchObject({
            status: "rejected",
            upload_state: "complete",
            multipart_state: "aborted",
            quota_state: "released",
          });

          await expireRecoveryLease(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          });
          const settled = createMediaRecoveryRunner({
            repository: productionRecoveryBindings(db).repository,
            ...external,
            now: () => new Date(Date.now() + 420_000),
          });
          expect(await settled.run()).toMatchObject({
            visited: 0,
            ready: 0,
            cleaned: 0,
            deferred: 0,
            failed: 0,
          });
          expect(external.storage.remove).toHaveBeenCalledTimes(2);
          expect(external.quota.release).toHaveBeenCalledOnce();
          expect(
            await cleanupAuditCount(db, {
              workspaceId: currentWorkspaceId,
              mediaId: id,
            }),
          ).toBe(1);
        } finally {
          databases.release(db);
        }
      });
    },
  );

  it("releases held bytes once when a durable delete receipt outlives a failed quota release", async () => {
    await withRecoveryCapability(async () => {
      const db = await databases.acquire();
      try {
        await applyProductionRecoverySchema(db);
        const currentWorkspaceId = randomUUID();
        const currentActorId = randomUUID();
        await addWorkspace(db, {
          workspaceId: currentWorkspaceId,
          actorId: currentActorId,
        });
        const id = randomUUID();
        await createMultipartUpload(db, {
          workspaceId: currentWorkspaceId,
          actorId: currentActorId,
          uploadId: id,
          context: "custom",
          declaredBytes: imageBytes.byteLength,
          expiresAt: new Date(Date.now() - 1_000),
          finalize: false,
        });
        const external = adapters({
          quotaState: "held",
          storageState: "incomplete",
        });
        vi.mocked(external.storage.remove).mockResolvedValue({
          providerRequestId: "synthetic-durable-receipt",
        });
        vi.mocked(external.quota.release).mockRejectedValueOnce(
          new Error("Synthetic quota release failure."),
        );

        const failedRelease = createMediaRecoveryRunner({
          repository: productionRecoveryBindings(db).repository,
          ...external,
        });
        expect(await failedRelease.run()).toMatchObject({
          visited: 1,
          ready: 0,
          cleaned: 0,
          deferred: 0,
          failed: 1,
        });
        expect(external.storage.remove).toHaveBeenCalledOnce();
        expect(external.quota.release).toHaveBeenCalledOnce();
        expect(
          await deleteEffectRows(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          }),
        ).toEqual([
          {
            outcome: "deleted",
            provider_request_id: "synthetic-durable-receipt",
            object_version: null,
            multipart_upload_id: `mpu-${id}`,
          },
        ]);
        expect(
          await cleanupAuditCount(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          }),
        ).toBe(0);
        expect(
          await persistedMediaRow(db, currentWorkspaceId, id),
        ).toMatchObject({
          status: "rejected",
          upload_state: "cleanup_pending",
          quota_state: "release_pending",
        });

        await expireRecoveryLease(db, {
          workspaceId: currentWorkspaceId,
          mediaId: id,
        });
        const recovered = createMediaRecoveryRunner({
          repository: productionRecoveryBindings(db).repository,
          ...external,
          now: () => new Date(Date.now() + 120_000),
        });
        expect(await recovered.run()).toMatchObject({
          visited: 1,
          ready: 0,
          cleaned: 1,
          deferred: 0,
          failed: 0,
        });
        expect(external.storage.remove).toHaveBeenCalledOnce();
        // The failed attempt settled nothing, so the durable receipt lets the
        // retry release quota without repeating the provider delete.
        expect(external.quota.release).toHaveBeenCalledTimes(2);
        expect(
          await cleanupAuditCount(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          }),
        ).toBe(1);
        expect(
          await persistedMediaRow(db, currentWorkspaceId, id),
        ).toMatchObject({
          status: "rejected",
          upload_state: "complete",
          multipart_state: "aborted",
          quota_state: "released",
        });

        await expireRecoveryLease(db, {
          workspaceId: currentWorkspaceId,
          mediaId: id,
        });
        const settled = createMediaRecoveryRunner({
          repository: productionRecoveryBindings(db).repository,
          ...external,
          now: () => new Date(Date.now() + 180_000),
        });
        expect(await settled.run()).toMatchObject({
          visited: 0,
          ready: 0,
          cleaned: 0,
          deferred: 0,
          failed: 0,
        });
        expect(external.storage.remove).toHaveBeenCalledOnce();
        expect(
          await cleanupAuditCount(db, {
            workspaceId: currentWorkspaceId,
            mediaId: id,
          }),
        ).toBe(1);
      } finally {
        databases.release(db);
      }
    });
  });
});
