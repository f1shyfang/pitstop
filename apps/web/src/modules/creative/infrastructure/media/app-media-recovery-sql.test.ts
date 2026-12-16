import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";

vi.mock("server-only", () => ({}));

import { createAppMediaRecoverySql } from "./app-media-recovery-sql";

const originalToken = process.env.INTERNAL_JOB_TOKEN;
const originalScopes = process.env.INTERNAL_JOB_SCOPES;

beforeEach(() => {
  process.env.INTERNAL_JOB_TOKEN =
    "creative-recovery-synthetic-test-token-value";
  process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
});

afterEach(() => {
  if (originalToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = originalToken;
  if (originalScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = originalScopes;
});

function authorizedCapability() {
  return serviceCapabilityForCli("creative.jobs.run");
}

const scope = {
  workspaceId: "00000000-0000-4000-8000-000000000201",
  actorId: "00000000-0000-4000-8000-000000000202",
  uploadId: "00000000-0000-4000-8000-000000000203",
  objectKey:
    "creative/private/00000000-0000-4000-8000-000000000201/uploads/00000000-0000-4000-8000-000000000203",
  reservationKey: "creative:upload:00000000-0000-4000-8000-000000000203",
  reservationId: "quota-1",
  multipartUploadId: "upload-1",
  leaseToken: "00000000-0000-4000-8000-000000000204",
  fence: 4,
};

function fakeSql(
  input: {
    currentMember?: boolean;
    stale?: boolean;
    afterMediaLock?: () => void;
    resultShape?: "array" | "rows";
    retentionTable?: boolean;
    retained?: boolean;
    retentionResult?: unknown;
    retainedResult?: unknown;
  } = {},
) {
  let queryInTransaction = 0;
  let dbTransactions = 0;
  const media = {
    workspace_id: scope.workspaceId,
    created_by: scope.actorId,
    id: scope.uploadId,
    object_key: scope.objectKey,
    reservation_id: scope.reservationId,
    context: "library",
    status: "validating",
    upload_state: "multipart_completing",
    quota_state: "reserved",
    multipart_state: "complete_pending",
    multipart_upload_id: scope.multipartUploadId,
    storage_version: null,
    byte_size: null,
    mime: null,
    checksum_sha256: null,
    width: null,
    height: null,
    duration_ms: null,
    recovery_lease_token: scope.leaseToken,
    recovery_lease_until: new Date(Date.now() + 60_000),
    recovery_fence: scope.fence,
  };
  const database = {
    async transaction<T>(run: (tx: AppTx) => Promise<T>) {
      dbTransactions += 1;
      queryInTransaction = 0;
      const tx = {
        async execute(statement: SQL) {
          const query = new PgDialect().sqlToQuery(statement).sql;
          const result = (rows: Record<string, unknown>[]) =>
            input.resultShape === "rows" ? { rows } : rows;
          if (
            query.includes("to_regclass('creative_instagram_copy_retentions')")
          )
            return Object.hasOwn(input, "retentionResult")
              ? input.retentionResult
              : result([
                  {
                    available: input.retentionTable
                      ? "creative_instagram_copy_retentions"
                      : null,
                  },
                ]);
          if (query.includes("FROM creative_instagram_copy_retentions"))
            return Object.hasOwn(input, "retainedResult")
              ? input.retainedResult
              : result(input.retained ? [{ retained: 1 }] : []);
          queryInTransaction += 1;
          if (queryInTransaction === 1)
            return result([{ id: scope.workspaceId }]);
          if (queryInTransaction === 2) {
            input.afterMediaLock?.();
            return result([{ id: scope.uploadId }]);
          }
          if (queryInTransaction === 3)
            return result(input.stale ? [] : [media]);
          if (queryInTransaction === 4)
            return result(
              input.currentMember === false ? [] : [{ user_id: scope.actorId }],
            );
          if (queryInTransaction === 5) return result([media]);
          return result([]);
        },
      } as unknown as AppTx;
      return run(tx);
    },
  };
  return {
    database,
    get transactions() {
      return dbTransactions;
    },
  };
}

describe("narrow media recovery capability", () => {
  it("checks the live lease and exact durable upload binding before allowing a member reconciliation", async () => {
    const fake = fakeSql();
    const authorizeCapability = vi.fn();
    const recovery = createAppMediaRecoverySql({
      database: fake.database,
      authorizeCapability: () => {
        authorizeCapability();
        return authorizedCapability();
      },
    });
    const isMember = await recovery.authorizeEffect({
      ...scope,
      action: "reconcile_complete",
    });
    expect(isMember).toBe(true);
    expect(fake.transactions).toBe(1);
    expect(authorizeCapability).toHaveBeenCalledOnce();
  });

  it("permits cleanup of a revoked creator's pending bytes but blocks multipart completion", async () => {
    const recovery = createAppMediaRecoverySql({
      database: fakeSql({ currentMember: false }).database,
      authorizeCapability: authorizedCapability,
    });
    await expect(
      recovery.authorizeEffect({ ...scope, action: "reconcile_complete" }),
    ).rejects.toThrow("not permitted");
    await expect(
      recovery.authorizeEffect({ ...scope, action: "cleanup_storage" }),
    ).resolves.toBe(false);
  });

  it("rejects stale claim tokens and fences", async () => {
    const recovery = createAppMediaRecoverySql({
      database: fakeSql({ stale: true }).database,
      authorizeCapability: authorizedCapability,
    });
    await expect(
      recovery.authorizeEffect({ ...scope, action: "lookup_quota" }),
    ).rejects.toThrow("lease is stale");
  });

  it("rejects a caller object key that differs from the durable canonical key", async () => {
    const recovery = createAppMediaRecoverySql({
      database: fakeSql().database,
      authorizeCapability: authorizedCapability,
    });
    await expect(
      recovery.authorizeEffect({
        ...scope,
        objectKey: "creative/private/foreign/uploads/other",
        action: "lookup_quota",
      }),
    ).rejects.toThrow("binding changed");
  });

  it("reasserts service purpose after the media lock wait", async () => {
    const recovery = createAppMediaRecoverySql({
      database: fakeSql({
        afterMediaLock: () => {
          process.env.INTERNAL_JOB_SCOPES = "";
        },
      }).database,
      authorizeCapability: authorizedCapability,
    });
    await expect(
      recovery.authorizeEffect({ ...scope, action: "lookup_quota" }),
    ).rejects.toThrow("Service purpose is disabled.");
  });
  it.each(["array", "rows"] as const)(
    "preserves cleanup and retained-copy denial for %s driver results",
    async (resultShape) => {
      for (const retentionTable of [false, true]) {
        const recovery = createAppMediaRecoverySql({
          database: fakeSql({
            currentMember: false,
            resultShape,
            retentionTable,
          }).database,
          authorizeCapability: authorizedCapability,
        });
        await expect(
          recovery.authorizeEffect({ ...scope, action: "cleanup_storage" }),
        ).resolves.toBe(false);
      }
      const retained = createAppMediaRecoverySql({
        database: fakeSql({
          currentMember: false,
          resultShape,
          retentionTable: true,
          retained: true,
        }).database,
        authorizeCapability: authorizedCapability,
      });
      await expect(
        retained.authorizeEffect({ ...scope, action: "cleanup_storage" }),
      ).rejects.toThrow("remains retained");
    },
  );

  it.each([undefined, null, {}, { rows: null }])(
    "rejects unsupported optional-retention driver results without authorizing cleanup (%j)",
    async (retentionResult) => {
      const recovery = createAppMediaRecoverySql({
        database: fakeSql({ retentionResult }).database,
        authorizeCapability: authorizedCapability,
      });
      const effect = vi.fn();
      await expect(
        recovery.withEffect({ ...scope, action: "cleanup_storage" }, effect),
      ).rejects.toThrow("unsupported database result shape");
      expect(effect).not.toHaveBeenCalled();
    },
  );

  it("rejects a malformed retained-row result without authorizing cleanup", async () => {
    const recovery = createAppMediaRecoverySql({
      database: fakeSql({ retentionTable: true, retainedResult: undefined })
        .database,
      authorizeCapability: authorizedCapability,
    });
    const effect = vi.fn();
    await expect(
      recovery.withEffect({ ...scope, action: "cleanup_storage" }, effect),
    ).rejects.toThrow("unsupported database result shape");
    expect(effect).not.toHaveBeenCalled();
  });
});
