import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";
import { createMediaRecoveryRunner, type MediaRecoveryAction, type MediaRecoveryRepository } from "../../application/media-recovery";
import type { MediaQuotaPort, MediaProbePort, PrivateObjectStoragePort, RecoverableMediaUpload } from "../../application/media-service";
import { createPostgresMediaUploadRepository, type MediaSqlTx } from "./postgres-media-repository";

const migrationPath = fileURLToPath(new URL("../../../../../drizzle/0006_creative.sql", import.meta.url));
const workspaceId = "00000000-0000-4000-8000-000000000101";
const actorId = "00000000-0000-4000-8000-000000000102";
const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

function adapters(input: { quotaState?: "held" | "committed" | "released" | "absent" | "unknown"; storageState?: "complete" | "incomplete" }) {
  let state = input.quotaState ?? "held";
  const quota: MediaQuotaPort = {
    reserve: vi.fn(async () => ({ id: "quota-id" })),
    commit: vi.fn(async () => { state = "committed"; }),
    release: vi.fn(async () => { state = "released"; }),
    lookup: vi.fn(async () => ({ state, reservationId: "quota-id" })),
  };
  const storage: PrivateObjectStoragePort = {
    uploadKey: vi.fn(() => ""),
    begin: vi.fn(async () => { throw new Error("unused"); }),
    sealAndReadForVerification: vi.fn(async () => { throw new Error("unused"); }),
    remove: vi.fn(async () => ({})),
    issueRead: vi.fn(async () => ""),
    putImmutable: vi.fn(async () => ({ objectKey: "", objectVersion: "" })),
    immutableKey: vi.fn(() => ""),
    readImmutable: vi.fn(async () => new Uint8Array()),
    readRange: vi.fn(async () => ({ bytes: new Uint8Array(), start: 0, endInclusive: 0, totalBytes: 0, objectVersion: "", checksumSha256: "" })),
    readRangeImmutable: vi.fn(async () => ({ bytes: new Uint8Array(), start: 0, endInclusive: 0, totalBytes: 0, objectVersion: "", checksumSha256: "" })),
    recoverMultipart: vi.fn(async () => input.storageState === "incomplete" ? { state: "incomplete" as const } : { state: "complete" as const, bytes: imageBytes, objectVersion: "immutable-v1" }),
  };
  const probe: MediaProbePort = { inspect: vi.fn(async () => ({ kind: "image" as const, mime: "image/png" as const, width: 2, height: 2 })) };
  return { quota, storage, probe };
}

function testRecoveryRepository(tx: MediaSqlTx): MediaRecoveryRepository {
  const upload = createPostgresMediaUploadRepository(tx);
  return {
    async listRecoverable(input) {
      const rows = await upload.listRecoverable({ limit: input.limit });
      const claimed: RecoverableMediaUpload[] = [];
      for (const row of rows) {
        const [lease] = await tx.unsafe<{ recovery_fence: number }>(
          `UPDATE creative_media SET recovery_lease_token=$3,recovery_lease_until=$4,recovery_fence=recovery_fence+1
            WHERE workspace_id=$1 AND id=$2 AND created_by=$5 AND object_key=$6
              AND (recovery_lease_token IS NULL OR recovery_lease_until<=now()) RETURNING recovery_fence`,
          [row.workspaceId, row.id, "00000000-0000-4000-8000-000000000199", input.leaseUntil, row.actorId, row.objectKey],
        );
        if (lease) claimed.push({ ...row, recoveryLeaseToken: "00000000-0000-4000-8000-000000000199", recoveryLeaseUntil: input.leaseUntil, recoveryFence: Number(lease.recovery_fence) });
      }
      return claimed;
    },
    async authorize() { return true; },
    async withEffect<T>(row: RecoverableMediaUpload, _action: MediaRecoveryAction, run: (repository: typeof upload) => Promise<T>) {
      if (!row.recoveryLeaseToken || !row.recoveryFence) throw new Error("Missing test lease.");
      const [claim] = await tx.unsafe<{ id: string }>(
        `SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3
          AND recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>now()`,
        [row.workspaceId, row.id, row.actorId, row.recoveryLeaseToken, row.recoveryFence],
      );
      if (!claim) throw new Error("Test lease expired.");
      return run(upload);
    },
  };
}

describe("persisted media upload recovery", () => {
  it("does not claim or expire an active multipart session while its owner is uploading", async () => {
    const db = new PGlite();
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      const tx: MediaSqlTx = { async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) { return (await db.query<R>(query, values ? [...values] : undefined)).rows; } };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000115";
      await repo.createIntent({ workspaceId, actorId, uploadId: id, objectKey: `creative/private/${workspaceId}/uploads/${id}`, context: "library", declaredBytes: 100, reservationKey: `creative:upload:${id}`, expiresAt: new Date(Date.now() + 60_000) });
      await repo.markReserved({ workspaceId, uploadId: id, reservationId: "quota-id" });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({ workspaceId, uploadId: id, uploadTokenHash: "b".repeat(64), multipartUploadId: "mpu-id", partSize: 8_388_608, expectedParts: 1 });
      const external = adapters({ quotaState: "held", storageState: "incomplete" });
      const runner = createMediaRecoveryRunner({ repository: testRecoveryRepository(tx), ...external });
      expect(await runner.run()).toMatchObject({ visited: 0, cleaned: 0, deferred: 0 });
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(await repo.getStaging({ workspaceId, uploadId: id })).toMatchObject({ uploadState: "multipart_uploading" });
    } finally { await db.close(); }
  });

  it("recovers completion plus quota commit from a fresh runner and repository", async () => {
    const db = new PGlite();
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      const tx: MediaSqlTx = { async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) { return (await db.query<R>(query, values ? [...values] : undefined)).rows; } };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000111";
      await repo.createIntent({ workspaceId, actorId, uploadId: id, objectKey: `creative/private/${workspaceId}/uploads/${id}`, context: "persona_base", declaredBytes: imageBytes.length, reservationKey: `creative:upload:${id}`, expiresAt: new Date(Date.now() + 60_000) });
      await repo.markReserved({ workspaceId, uploadId: id, reservationId: "quota-id" });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({ workspaceId, uploadId: id, uploadTokenHash: "d".repeat(64), multipartUploadId: "mpu-id", partSize: 8_388_608, expectedParts: 1 });
      const finalizeLease = await repo.claimFinalize({ workspaceId, uploadId: id, uploadTokenHash: "d".repeat(64), leaseToken: "00000000-0000-4000-8000-000000000188", leaseUntil: new Date(Date.now() + 60_000) });
      if (!finalizeLease) throw new Error("Expected finalize lease.");
      await repo.releaseFinalizeClaim({ workspaceId, uploadId: id, lease: finalizeLease });

      const external = adapters({ quotaState: "held", storageState: "complete" });
      const freshRepo = createPostgresMediaUploadRepository(tx);
      const runner = createMediaRecoveryRunner({ repository: testRecoveryRepository(tx), ...external });
      expect(await runner.run()).toMatchObject({ visited: 1, ready: 1, cleaned: 0, deferred: 0 });
      expect(external.quota.commit).toHaveBeenCalledWith("quota-id", imageBytes.length);
      expect(await freshRepo.getStaging({ workspaceId, uploadId: id })).toMatchObject({ status: "ready", uploadState: "complete", quotaState: "committed", storageVersion: "immutable-v1" });
    } finally { await db.close(); }
  });

  it("aborts expired multipart parts before releasing reserved quota", async () => {
    const db = new PGlite();
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      const tx: MediaSqlTx = { async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) { return (await db.query<R>(query, values ? [...values] : undefined)).rows; } };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000112";
      await repo.createIntent({ workspaceId, actorId, uploadId: id, objectKey: `creative/private/${workspaceId}/uploads/${id}`, context: "library", declaredBytes: 100, reservationKey: `creative:upload:${id}`, expiresAt: new Date(Date.now() - 1_000) });
      await repo.markReserved({ workspaceId, uploadId: id, reservationId: "quota-id" });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({ workspaceId, uploadId: id, uploadTokenHash: "e".repeat(64), multipartUploadId: "mpu-id", partSize: 8_388_608, expectedParts: 1 });
      const external = adapters({ quotaState: "held", storageState: "incomplete" });
      const runner = createMediaRecoveryRunner({ repository: testRecoveryRepository(tx), ...external });
      expect(await runner.run()).toMatchObject({ visited: 1, cleaned: 1, deferred: 0 });
      expect(vi.mocked(external.storage.remove).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(external.quota.release).mock.invocationCallOrder[0]!);
      expect(await createPostgresMediaUploadRepository(tx).getStaging({ workspaceId, uploadId: id })).toMatchObject({ status: "rejected", uploadState: "complete", quotaState: "released" });
    } finally { await db.close(); }
  });

  it("leaves an ambiguous quota outcome pending without marking the row ready", async () => {
    const db = new PGlite();
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      const tx: MediaSqlTx = { async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) { return (await db.query<R>(query, values ? [...values] : undefined)).rows; } };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000113";
      await repo.createIntent({ workspaceId, actorId, uploadId: id, objectKey: `creative/private/${workspaceId}/uploads/${id}`, context: "persona_base", declaredBytes: imageBytes.length, reservationKey: `creative:upload:${id}`, expiresAt: new Date(Date.now() + 60_000) });
      await repo.markReserved({ workspaceId, uploadId: id, reservationId: "quota-id" });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({ workspaceId, uploadId: id, uploadTokenHash: "f".repeat(64), multipartUploadId: "mpu-id", partSize: 8_388_608, expectedParts: 1 });
      const finalizeLease = await repo.claimFinalize({ workspaceId, uploadId: id, uploadTokenHash: "f".repeat(64), leaseToken: "00000000-0000-4000-8000-000000000189", leaseUntil: new Date(Date.now() + 60_000) });
      if (!finalizeLease) throw new Error("Expected finalize lease.");
      await repo.recordVerified({ workspaceId, uploadId: id, byteSize: imageBytes.length, mime: "image/png", checksumSha256: "a".repeat(64), width: 2, height: 2, storageVersion: "immutable-v1", lease: finalizeLease });
      await repo.releaseFinalizeClaim({ workspaceId, uploadId: id, lease: finalizeLease });
      const external = adapters({ quotaState: "unknown" });
      const runner = createMediaRecoveryRunner({ repository: testRecoveryRepository(tx), ...external });
      expect(await runner.run()).toMatchObject({ visited: 1, ready: 0, deferred: 1 });
      expect(await createPostgresMediaUploadRepository(tx).getStaging({ workspaceId, uploadId: id })).toMatchObject({ status: "validating", uploadState: "quota_commit_pending", quotaState: "unknown" });
    } finally { await db.close(); }
  });

  it("keeps a committed quota cleanup durable without deleting bytes or claiming completion", async () => {
    const db = new PGlite();
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      const tx: MediaSqlTx = { async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) { return (await db.query<R>(query, values ? [...values] : undefined)).rows; } };
      const repo = createPostgresMediaUploadRepository(tx);
      const id = "00000000-0000-4000-8000-000000000114";
      await repo.createIntent({ workspaceId, actorId, uploadId: id, objectKey: `creative/private/${workspaceId}/uploads/${id}`, context: "library", declaredBytes: 100, reservationKey: `creative:upload:${id}`, expiresAt: new Date(Date.now() - 1_000) });
      await repo.markReserved({ workspaceId, uploadId: id, reservationId: "quota-id" });
      await repo.markMultipartCreating({ workspaceId, uploadId: id });
      await repo.markUploadStaging({ workspaceId, uploadId: id, uploadTokenHash: "a".repeat(64), multipartUploadId: "mpu-id", partSize: 8_388_608, expectedParts: 1 });
      const external = adapters({ quotaState: "committed", storageState: "incomplete" });
      const runner = createMediaRecoveryRunner({ repository: testRecoveryRepository(tx), ...external });
      expect(await runner.run()).toMatchObject({ visited: 1, cleaned: 0, deferred: 1 });
      expect(external.storage.remove).not.toHaveBeenCalled();
      expect(await createPostgresMediaUploadRepository(tx).getStaging({ workspaceId, uploadId: id })).toMatchObject({ status: "staging", uploadState: "multipart_uploading" });
    } finally { await db.close(); }
  });
});
