import "server-only";
import { sql as drizzleSql } from "drizzle-orm";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import type { VerifiedUploadFacts } from "@/modules/billing/application/media-quota";
import type { MediaRecoveryAction } from "../../application/media-recovery";
import type { RecoverableMediaUpload } from "../../application/media-service";
import type { CreativeTransaction } from "../../domain/contracts";
import { appendCreativeAudit } from "../audit";
import { creativeSqlStatement } from "../drizzle-sql-bridge";

function fragments(query: string, values: readonly unknown[]) {
  return creativeSqlStatement(query, values);
}

function driverRows<T extends Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result !== null &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray(result.rows)
  ) {
    return result.rows as T[];
  }
  throw new TypeError(
    "Creative media recovery received an unsupported database result shape.",
  );
}

function bind(
  tx: AppTx,
  scope: { workspaceId: string; actorId: string },
): CreativeTransaction {
  return {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const result = await tx.execute(fragments(query, values));
      return driverRows<T>(result);
    },
    audit: (event) => appendCreativeAudit(tx, { ...event, ...scope }),
  };
}

export type MediaRecoveryScope = {
  workspaceId: string;
  actorId: string;
  uploadId: string;
  objectKey: string;
  reservationKey: string;
  reservationId: string | null;
  multipartUploadId?: string;
  leaseToken: string;
  fence: number;
};

export interface AppMediaRecoverySql {
  authorize(): ServiceCapability;
  claim(input: {
    workspaceId: string;
    uploadId: string;
    actorId: string;
    leaseToken: string;
    leaseUntil: Date;
  }): Promise<number | null>;
  authorizeEffect(
    input: MediaRecoveryScope & { action: MediaRecoveryAction },
  ): Promise<boolean>;
  withEffect<T>(
    input: MediaRecoveryScope & { action: MediaRecoveryAction },
    run: (
      appTx: AppTx,
      tx: CreativeTransaction,
      row: Record<string, unknown>,
      isCurrentMember: boolean,
    ) => Promise<T>,
  ): Promise<T>;
  reconcileDeleted(
    input: MediaRecoveryScope,
    actualBytes: number,
    providerRequestId: string,
    reconcile: (
      tx: BillingTransaction,
      facts: VerifiedUploadFacts,
    ) => Promise<void>,
  ): Promise<void>;
}

type MediaRecoveryDatabase = {
  transaction<T>(run: (tx: AppTx) => Promise<T>): Promise<T>;
};
type MediaRecoverySqlOptions = {
  database?: MediaRecoveryDatabase;
  authorizeCapability?: () => ServiceCapability;
};

const actions = new Set<MediaRecoveryAction>([
  "lookup_quota",
  "reconcile_complete",
  "cleanup_storage",
  "release_quota",
  "commit_quota",
  "record_delete_intent",
  "record_delete_receipt",
  "reconcile_deleted",
  "record_verified",
  "mark_ready",
  "mark_cleanup_pending",
  "mark_quota_state",
  "finish_cleanup",
]);

export function createAppMediaRecoverySql(
  options: MediaRecoverySqlOptions = {},
): AppMediaRecoverySql {
  const db = options.database ?? getDb();
  const capability = () => {
    if (options.authorizeCapability) {
      const value = options.authorizeCapability();
      assertServiceCapability(value, "creative.jobs.run");
      return value;
    }
    const value = serviceCapabilityForCli("creative.jobs.run");
    assertServiceCapability(value, "creative.jobs.run");
    return value;
  };
  const expectedKey = (workspaceId: string, uploadId: string) =>
    `creative/private/${workspaceId}/uploads/${uploadId}`;
  const validateBinding = (
    row: Record<string, unknown>,
    input: MediaRecoveryScope,
  ) => {
    if (
      row.workspace_id !== input.workspaceId ||
      row.id !== input.uploadId ||
      row.created_by !== input.actorId ||
      row.object_key !== expectedKey(input.workspaceId, input.uploadId) ||
      input.reservationKey !== `creative:upload:${input.uploadId}` ||
      (row.reservation_id ?? null) !== input.reservationId ||
      (row.multipart_upload_id ?? undefined) !== input.multipartUploadId
    ) {
      throw new Error("Media recovery binding changed.");
    }
  };
  async function check(
    tx: AppTx,
    input: MediaRecoveryScope & { action: MediaRecoveryAction },
  ) {
    if (
      !actions.has(input.action) ||
      !Number.isSafeInteger(input.fence) ||
      input.fence < 1
    )
      throw new Error("Media recovery action is invalid.");
    const bound = bind(tx, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
    });
    const [row] = await bound.unsafe<Record<string, unknown>>(
      `SELECT workspace_id,created_by,id,object_key,reservation_id,context,status,upload_state,quota_state,multipart_state,multipart_upload_id,storage_version,byte_size,mime,checksum_sha256,width,height,duration_ms,recovery_lease_token,recovery_lease_until,recovery_fence
         FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3
           AND recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>now()
         FOR UPDATE`,
      [
        input.workspaceId,
        input.uploadId,
        input.actorId,
        input.leaseToken,
        input.fence,
      ],
    );
    if (!row) throw new Error("Media recovery lease is stale.");
    validateBinding(row, input);
    const [membership] = await bound.unsafe<{ user_id: string }>(
      `SELECT user_id FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2 LIMIT 1`,
      [input.workspaceId, input.actorId],
    );
    const member = Boolean(membership);
    const status = String(row.status);
    const state = String(row.upload_state);
    const multipartState = String(row.multipart_state);
    const quotaState = String(row.quota_state);
    const allowed =
      input.action === "lookup_quota" ||
      (input.action === "reconcile_complete" &&
        member &&
        state === "multipart_completing" &&
        multipartState === "complete_pending") ||
      (input.action === "cleanup_storage" &&
        status !== "ready" &&
        status !== "archived" &&
        state !== "complete") ||
      ((input.action === "record_delete_intent" ||
        input.action === "record_delete_receipt" ||
        input.action === "reconcile_deleted") &&
        status === "rejected" &&
        state === "cleanup_pending") ||
      (input.action === "release_quota" &&
        !["committed", "released"].includes(quotaState)) ||
      (input.action === "commit_quota" &&
        member &&
        quotaState === "commit_pending") ||
      (input.action === "record_verified" &&
        member &&
        status === "validating") ||
      (input.action === "mark_ready" &&
        member &&
        status === "validating" &&
        quotaState === "commit_pending") ||
      (input.action === "mark_cleanup_pending" &&
        status !== "ready" &&
        status !== "archived") ||
      (input.action === "mark_quota_state" &&
        status !== "ready" &&
        status !== "archived") ||
      (input.action === "finish_cleanup" &&
        status === "rejected" &&
        ["released", "deleted", "reserve_pending", "release_pending"].includes(
          quotaState,
        ));
    if (!allowed)
      throw new Error(
        "Media recovery action is not permitted for the persisted upload state.",
      );
    return { bound, row, member };
  }

  return {
    authorize() {
      return capability();
    },

    async claim(input) {
      const serviceCapability = capability();
      return db.transaction(async (tx) => {
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        const workspace = driverRows<{ id: string }>(
          await tx.execute(
            drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
          ),
        )[0];
        if (!workspace) return null;
        const bound = bind(tx, {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
        });
        const expected = expectedKey(input.workspaceId, input.uploadId);
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        const [row] = await bound.unsafe<{ recovery_fence: number }>(
          `UPDATE creative_media SET recovery_lease_token=$4, recovery_lease_until=$5, recovery_fence=recovery_fence+1, updated_at=clock_timestamp()
            WHERE workspace_id=$1 AND id=$2 AND created_by=$3 AND object_key=$6
              AND status IN ('staging','validating','rejected') AND upload_state <> 'complete'
              AND (upload_state IN ('multipart_completing','quota_commit_pending','cleanup_pending')
                   OR expires_at <= clock_timestamp())
              AND (recovery_lease_token IS NULL OR recovery_lease_until <= clock_timestamp())
              AND $5::timestamptz > clock_timestamp()
              AND recovery_fence >= 0 AND recovery_fence < 9007199254740991
              AND EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=creative_media.workspace_id)
            RETURNING recovery_fence`,
          [
            input.workspaceId,
            input.uploadId,
            input.actorId,
            input.leaseToken,
            input.leaseUntil,
            expected,
          ],
        );
        if (!row) return null;
        const fence = Number(row.recovery_fence);
        if (!Number.isSafeInteger(fence) || fence < 1)
          throw new Error("Media recovery fence cannot be represented safely.");
        return fence;
      });
    },

    async authorizeEffect(input) {
      capability();
      return db.transaction(async (tx) => {
        await tx.execute(
          drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
        );
        return (await check(tx, input)).member;
      });
    },

    async withEffect(input, run) {
      capability();
      return db.transaction(async (tx) => {
        await tx.execute(
          drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
        );
        const { bound, row, member } = await check(tx, input);
        const result = await run(tx, bound, row, member);
        if (input.action === "finish_cleanup")
          await bound.audit?.({
            action: "media.upload.reject",
            targetType: "media",
            targetId: input.uploadId,
          });
        return result;
      });
    },

    async reconcileDeleted(input, actualBytes, providerRequestId, reconcile) {
      const serviceCapability = capability();
      await db.transaction(async (tx) => {
        await tx.execute(
          drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
        );
        const { bound, row } = await check(tx, {
          ...input,
          action: "reconcile_deleted",
        });
        const [effect] = await bound.unsafe<Record<string, unknown>>(
          `SELECT id,actor_id,reservation_key,provider_request_id,object_key,object_version,command_binding_sha256,outcome
             FROM creative_media_effects
            WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'
              AND recovery_lease_token=$3 AND recovery_fence=$4 AND recovery_lease_until>now()
            FOR UPDATE`,
          [input.workspaceId, input.uploadId, input.leaseToken, input.fence],
        );
        if (
          !effect ||
          effect.outcome !== "deleted" ||
          effect.provider_request_id !== providerRequestId ||
          effect.reservation_key !== input.reservationKey ||
          effect.object_key !== input.objectKey ||
          effect.object_version !== row.storage_version
        )
          throw new Error("Confirmed media deletion receipt is unavailable.");
        const facts: VerifiedUploadFacts = {
          operationId: String(effect.id),
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          initiatorUserId: input.actorId,
          uploadId: input.reservationKey,
          reservationKey: input.reservationKey,
          providerRequestId,
          leaseToken: input.leaseToken,
          fenceVersion: input.fence,
          serviceCapability,
          evidenceId: String(effect.id),
          authority: "aws_s3_private_delete_receipt_v1",
          outcome: "deleted",
          actualBytes,
        };
        await reconcile(tx as unknown as BillingTransaction, facts);
      });
    },
  };
}
