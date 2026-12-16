import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";

vi.mock("server-only", () => ({}));

import { creativeSqlStatement } from "../drizzle-sql-bridge";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";
import {
  createPostgresMediaUploadRepository,
  type MediaSqlTx,
} from "./postgres-media-repository";

const migrationPath = fileURLToPath(
  new URL("../../../../../drizzle/0006_creative.sql", import.meta.url),
);

describe("persisted media external effect receipts", () => {
  it("stores delete intent before receipt and binds the real request ID to the recovery fence", async () => {
    const db = new PGlite();
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "creative-effects-synthetic-test-token";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    try {
      await db.exec(await readFile(migrationPath, "utf8"));
      await db.exec(
        "ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);",
      );
      await db.exec("CREATE TABLE identity_workspaces (id uuid PRIMARY KEY);");
      await db.exec(
        "CREATE TABLE identity_memberships (workspace_id uuid NOT NULL, user_id uuid NOT NULL);",
      );
      const appDb = drizzle(db);
      const access = createAppMediaRecoverySql({
        database: appDb as never,
        authorizeCapability: () => serviceCapabilityForCli("creative.jobs.run"),
      });
      const inTransaction = async <T>(run: (tx: MediaSqlTx) => Promise<T>) =>
        appDb.transaction(async (tx) =>
          run({
            async unsafe<R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) {
              const result = await tx.execute(
                creativeSqlStatement(query, values ?? []),
              );
              return Array.isArray(result)
                ? (result as R[])
                : (result as unknown as { rows: R[] }).rows;
            },
          }),
        );
      const workspaceId = "00000000-0000-4000-8000-000000000101";
      const actorId = "00000000-0000-4000-8000-000000000102";
      const uploadId = "00000000-0000-4000-8000-000000000103";
      const objectKey = `creative/private/${workspaceId}/uploads/${uploadId}`;
      const reservationKey = `creative:upload:${uploadId}`;
      const lease = {
        token: "00000000-0000-4000-8000-000000000104",
        fence: 3,
        leaseUntil: new Date(Date.now() + 60_000),
      };
      await db.query("INSERT INTO identity_workspaces(id) VALUES ($1)", [
        workspaceId,
      ]);
      await db.query(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, actorId],
      );
      await inTransaction(async (tx) =>
        createPostgresMediaUploadRepository(tx).createIntent({
          workspaceId,
          actorId,
          uploadId,
          objectKey,
          context: "library",
          declaredBytes: 9,
          reservationKey,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      );
      await inTransaction((tx) =>
        tx.unsafe(
          `UPDATE creative_media SET reservation_id='storage-reservation',status='rejected',upload_state='cleanup_pending',quota_state='release_pending',
          storage_version='s3-version-1',byte_size=9,recovery_lease_token=$3,recovery_lease_until=$4,recovery_fence=3
         WHERE workspace_id=$1 AND id=$2`,
          [workspaceId, uploadId, lease.token, lease.leaseUntil],
        ),
      );
      const commandBindingSha256 = mediaDeleteBindingSha256({
        workspaceId,
        uploadId,
        actorId,
        reservationKey,
        objectKey,
        objectVersion: "s3-version-1",
      });
      const scope = {
        workspaceId,
        actorId,
        uploadId,
        reservationKey,
        reservationId: "storage-reservation",
        objectKey,
        multipartUploadId: undefined,
        leaseToken: lease.token,
        fence: lease.fence,
      };
      const {
        rows: [binding],
      } = await db.query<Record<string, unknown>>(
        `SELECT workspace_id,id,created_by,object_key,reservation_id,multipart_upload_id,recovery_lease_token,recovery_lease_until,recovery_fence FROM creative_media WHERE id=$1`,
        [uploadId],
      );
      expect(binding).toMatchObject({
        workspace_id: workspaceId,
        id: uploadId,
        created_by: actorId,
        object_key: objectKey,
        reservation_id: "storage-reservation",
        recovery_lease_token: lease.token,
        recovery_fence: 3,
      });
      const intent = await access.withEffect(
        { ...scope, action: "record_delete_intent" },
        async (_appTx, tx) =>
          createPostgresMediaUploadRepository({
            async unsafe<R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) {
              const result = await _appTx.execute(
                creativeSqlStatement(query, values ?? []),
              );
              return Array.isArray(result)
                ? (result as R[])
                : (result as unknown as { rows: R[] }).rows;
            },
          }).recordEffectIntent({
            workspaceId,
            actorId,
            uploadId,
            effectKind: "delete",
            reservationKey,
            objectKey,
            objectVersion: "s3-version-1",
            commandBindingSha256,
            lease,
          }),
      );
      const {
        rows: [before],
      } = await db.query<Record<string, unknown>>(
        `SELECT id,outcome,provider_request_id,command_binding_sha256,recovery_lease_token,recovery_fence
           FROM creative_media_effects WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'`,
        [workspaceId, uploadId],
      );
      expect(before).toMatchObject({
        id: intent.id,
        outcome: "intent",
        provider_request_id: null,
        command_binding_sha256: commandBindingSha256,
        recovery_lease_token: lease.token,
        recovery_fence: 3,
      });

      await access.withEffect(
        { ...scope, action: "record_delete_receipt" },
        async (_appTx, tx) =>
          createPostgresMediaUploadRepository({
            async unsafe<R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) {
              const result = await _appTx.execute(
                creativeSqlStatement(query, values ?? []),
              );
              return Array.isArray(result)
                ? (result as R[])
                : (result as unknown as { rows: R[] }).rows;
            },
          }).recordEffectReceipt({
            workspaceId,
            actorId,
            uploadId,
            effectKind: "delete",
            reservationKey,
            objectKey,
            objectVersion: "s3-version-1",
            commandBindingSha256,
            providerRequestId: "aws-request-actual-1",
            outcome: "deleted",
            lease,
          }),
      );
      const {
        rows: [after],
      } = await db.query<Record<string, unknown>>(
        `SELECT id,outcome,provider_request_id,object_version,command_binding_sha256,recovery_lease_token,recovery_fence
           FROM creative_media_effects WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'`,
        [workspaceId, uploadId],
      );
      expect(after).toMatchObject({
        id: intent.id,
        outcome: "deleted",
        provider_request_id: "aws-request-actual-1",
        object_version: "s3-version-1",
        command_binding_sha256: commandBindingSha256,
        recovery_lease_token: lease.token,
        recovery_fence: 3,
      });
      const nextLease = {
        token: "00000000-0000-4000-8000-000000000105",
        fence: 4,
        leaseUntil: new Date(Date.now() + 60_000),
      };
      await inTransaction((tx) =>
        tx.unsafe(
          `UPDATE creative_media SET recovery_lease_token=$3,recovery_lease_until=$4,recovery_fence=4 WHERE workspace_id=$1 AND id=$2`,
          [workspaceId, uploadId, nextLease.token, nextLease.leaseUntil],
        ),
      );
      const replay = await access.withEffect(
        {
          ...scope,
          leaseToken: nextLease.token,
          fence: nextLease.fence,
          action: "record_delete_intent",
        },
        async (_appTx, tx) =>
          createPostgresMediaUploadRepository({
            async unsafe<R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) {
              const result = await _appTx.execute(
                creativeSqlStatement(query, values ?? []),
              );
              return Array.isArray(result)
                ? (result as R[])
                : (result as unknown as { rows: R[] }).rows;
            },
          }).recordEffectIntent({
            workspaceId,
            actorId,
            uploadId,
            effectKind: "delete",
            reservationKey,
            objectKey,
            objectVersion: "s3-version-1",
            commandBindingSha256,
            lease: nextLease,
          }),
      );
      expect(replay).toEqual({
        id: intent.id,
        outcome: "deleted",
        providerRequestId: "aws-request-actual-1",
      });
      await expect(
        access.withEffect(
          {
            ...scope,
            leaseToken: nextLease.token,
            fence: nextLease.fence,
            action: "record_delete_receipt",
          },
          async (_appTx, tx) =>
            createPostgresMediaUploadRepository({
              async unsafe<R extends Record<string, unknown>>(
                query: string,
                values?: readonly unknown[],
              ) {
                const result = await _appTx.execute(
                  creativeSqlStatement(query, values ?? []),
                );
                return Array.isArray(result)
                  ? (result as R[])
                  : (result as unknown as { rows: R[] }).rows;
              },
            }).recordEffectReceipt({
              workspaceId,
              actorId,
              uploadId,
              effectKind: "delete",
              reservationKey,
              objectKey,
              objectVersion: "s3-version-1",
              commandBindingSha256,
              providerRequestId: "aws-request-forged",
              outcome: "deleted",
              lease: nextLease,
            }),
        ),
      ).rejects.toThrow("receipt could not be fenced");
      await expect(
        inTransaction((tx) =>
          createPostgresMediaUploadRepository(tx).recordEffectReceipt({
            workspaceId,
            actorId,
            uploadId,
            effectKind: "delete",
            reservationKey,
            objectKey,
            objectVersion: "s3-version-1",
            commandBindingSha256,
            providerRequestId: "forged",
            outcome: "deleted",
            lease: { ...lease, fence: 2 },
          }),
        ),
      ).rejects.toThrow("receipt could not be fenced");
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      await db.close();
    }
  });
});
