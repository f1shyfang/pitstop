import "server-only";
import { sql as drizzleSql } from "drizzle-orm";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import type {
  MediaQuotaReservation,
  VerifiedUploadFacts,
} from "@/modules/billing/application/media-quota";
import type { MediaRecoveryAction } from "@/modules/creative/application/media-recovery";
import type { RecoverableMediaUpload } from "@/modules/creative/application/media-service";
import type { CreativeTransaction } from "@/modules/creative/domain/contracts";
import { appendCreativeAudit } from "@/modules/creative/infrastructure/audit";
import { creativeSqlStatement } from "@/modules/creative/infrastructure/drizzle-sql-bridge";
import {
  MEDIA_DELETE_AUTHORITY,
  mediaDeleteBindingSha256,
} from "@/modules/creative/infrastructure/media/media-quota-evidence";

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
    actualBytes: number | undefined,
    providerRequestId: string,
    reconcile: (
      tx: AppTx & BillingTransaction,
      facts: VerifiedUploadFacts,
    ) => Promise<void>,
    outcome?: "deleted" | "released",
    finalize?: (
      appTx: AppTx,
      tx: CreativeTransaction,
      facts: VerifiedUploadFacts,
    ) => Promise<void>,
  ): Promise<void>;
}

type MediaRecoveryDatabase = {
  transaction<T>(
    run: (tx: AppTx & BillingTransaction) => Promise<T>,
  ): Promise<T>;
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
      input.objectKey !== row.object_key ||
      input.reservationKey !== `creative:upload:${input.uploadId}` ||
      (row.reservation_id ?? null) !== input.reservationId ||
      (row.multipart_upload_id ?? undefined) !== input.multipartUploadId
    ) {
      throw new Error("Media recovery binding changed.");
    }
  };
  async function lockWorkspace(
    tx: AppTx,
    workspaceId: string,
    serviceCapability: ServiceCapability,
  ) {
    const [workspace] = driverRows<{ id: string }>(
      await tx.execute(
        drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${workspaceId} FOR UPDATE`,
      ),
    );
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    if (!workspace) throw new Error("Media recovery workspace is unavailable.");
  }

  async function lockMedia(
    tx: AppTx,
    input: MediaRecoveryScope,
    serviceCapability: ServiceCapability,
  ) {
    const bound = bind(tx, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
    });
    // Lock by immutable identity only. A lease predicate in this statement could be
    // evaluated before PostgreSQL waits on a concurrent writer to this row.
    const [locked] = await bound.unsafe<Record<string, unknown>>(
      `SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3 FOR UPDATE`,
      [input.workspaceId, input.uploadId, input.actorId],
    );
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    if (!locked) throw new Error("Media recovery upload is unavailable.");
    return bound;
  }

  async function readLiveMedia(
    tx: AppTx,
    input: MediaRecoveryScope,
    expectedLeaseUntil?: Date | string,
  ) {
    const bound = bind(tx, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
    });
    // This separate statement evaluates the volatile database clock only after lock waits.
    const [row] = await bound.unsafe<Record<string, unknown>>(
      `SELECT workspace_id,created_by,id,object_key,reservation_id,quota_ledger_family,context,status,upload_state,quota_state,multipart_state,multipart_upload_id,storage_version,declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,recovery_lease_token,recovery_lease_until,recovery_fence
         FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3
           AND recovery_lease_token=$4 AND recovery_fence=$5
           AND ($6::timestamptz IS NULL OR recovery_lease_until=$6::timestamptz)
           AND recovery_lease_until>clock_timestamp()`,
      [
        input.workspaceId,
        input.uploadId,
        input.actorId,
        input.leaseToken,
        input.fence,
        expectedLeaseUntil ?? null,
      ],
    );
    if (!row) throw new Error("Media recovery lease is stale.");
    validateBinding(row, input);
    return { bound, row };
  }

  async function preflightQuotaFamily(
    tx: AppTx,
    input: MediaRecoveryScope,
    serviceCapability: ServiceCapability,
  ): Promise<{
    family: "legacy" | "pilot" | null;
    allocation: MediaQuotaReservation | null;
  }> {
    const bound = bind(tx, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
    });
    const [row] = await bound.unsafe<{
      quota_ledger_family: "legacy" | "pilot" | null;
      reservation_id: string | null;
    }>(
      `SELECT quota_ledger_family,reservation_id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3`,
      [input.workspaceId, input.uploadId, input.actorId],
    );
    if (!row) throw new Error("Media recovery upload is unavailable.");
    if (!row.quota_ledger_family) {
      if (row.reservation_id)
        throw new Error("Media ledger family is unresolved.");
      return { family: null, allocation: null };
    }
    if (row.quota_ledger_family === "legacy")
      return { family: "legacy" as const, allocation: null };
    if (row.quota_ledger_family !== "pilot")
      throw new Error("Media ledger family is unresolved.");
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    const allocation =
      await getPilotStorageComposition().storageQuota.lookupRecovery(
        tx,
        serviceCapability,
        { workspaceId: input.workspaceId, mediaId: input.uploadId },
      );
    return { family: "pilot" as const, allocation };
  }

  async function check(
    tx: AppTx,
    input: MediaRecoveryScope & { action: MediaRecoveryAction },
    serviceCapability: ServiceCapability,
    terminalQuotaState?: "deleted" | "released",
  ) {
    if (
      !actions.has(input.action) ||
      !Number.isSafeInteger(input.fence) ||
      input.fence < 1
    )
      throw new Error("Media recovery action is invalid.");
    const bound = await lockMedia(tx, input, serviceCapability);
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    const { row } = await readLiveMedia(tx, input);
    if (
      [
        "cleanup_storage",
        "record_delete_intent",
        "record_delete_receipt",
        "reconcile_deleted",
        "release_quota",
      ].includes(input.action)
    ) {
      const [table] = driverRows<{ available: string | null }>(
        await tx.execute(
          drizzleSql`SELECT to_regclass('creative_instagram_copy_retentions')::text AS available`,
        ),
      );
      if (table?.available) {
        const [retained] = driverRows<Record<string, unknown>>(
          await tx.execute(
            drizzleSql`SELECT 1 FROM creative_instagram_copy_retentions WHERE workspace_id=${input.workspaceId}::uuid AND media_id=${input.uploadId}::uuid AND released_at IS NULL LIMIT 1`,
          ),
        );
        if (retained)
          throw new Error(
            "Instagram copy remains retained by its original distribution effect.",
          );
      }
    }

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
        input.action === "record_delete_receipt") &&
        status === "rejected" &&
        state === "cleanup_pending") ||
      (input.action === "reconcile_deleted" &&
        status === "rejected" &&
        (state === "cleanup_pending" ||
          (state === "complete" && quotaState === terminalQuotaState))) ||
      (input.action === "release_quota" &&
        !["committed", "released"].includes(quotaState)) ||
      (input.action === "commit_quota" &&
        member &&
        status === "validating" &&
        state === "quota_commit_pending" &&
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
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    return { bound, row, member };
  }

  async function finalLeaseFence(
    tx: AppTx,
    input: MediaRecoveryScope,
    expectedLeaseUntil: Date | string,
    serviceCapability: ServiceCapability,
  ) {
    assertServiceCapability(serviceCapability, "creative.jobs.run");
    const { row } = await readLiveMedia(tx, input, expectedLeaseUntil);
    validateBinding(row, input);
    assertServiceCapability(serviceCapability, "creative.jobs.run");
  }

  return {
    authorize() {
      return capability();
    },

    async claim(input) {
      const serviceCapability = capability();
      const isUuid = (value: unknown) =>
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          value,
        );
      if (
        !(input.leaseUntil instanceof Date) ||
        !Number.isFinite(input.leaseUntil.getTime()) ||
        !isUuid(input.workspaceId) ||
        !isUuid(input.uploadId) ||
        !isUuid(input.actorId) ||
        !isUuid(input.leaseToken)
      )
        return null;
      return db.transaction(async (tx) => {
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        const [workspace] = driverRows<{ id: string }>(
          await tx.execute(
            drizzleSql`SELECT id FROM identity_workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
          ),
        );
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        if (!workspace) return null;
        const bound = bind(tx, {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
        });
        const expected = expectedKey(input.workspaceId, input.uploadId);
        const [locked] = await bound.unsafe<{ id: string }>(
          `SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3 FOR UPDATE`,
          [input.workspaceId, input.uploadId, input.actorId],
        );
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        if (!locked) return null;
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
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        if (!row) return null;
        const fence = Number(row.recovery_fence);
        if (!Number.isSafeInteger(fence) || fence < 1)
          throw new Error("Media recovery fence cannot be represented safely.");
        return fence;
      });
    },

    async authorizeEffect(input) {
      const serviceCapability = capability();
      return db.transaction(async (tx) => {
        await lockWorkspace(tx, input.workspaceId, serviceCapability);
        const { member, row } = await check(tx, input, serviceCapability);
        await finalLeaseFence(
          tx,
          input,
          row.recovery_lease_until as Date | string,
          serviceCapability,
        );
        return member;
      });
    },

    async withEffect(input, run) {
      const serviceCapability = capability();
      return db.transaction(async (tx) => {
        await lockWorkspace(tx, input.workspaceId, serviceCapability);
        if (
          ["lookup_quota", "commit_quota", "mark_ready"].includes(input.action)
        )
          await preflightQuotaFamily(tx, input, serviceCapability);
        const { bound, row, member } = await check(
          tx,
          input,
          serviceCapability,
        );
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        const result = await run(tx, bound, row, member);
        if (input.action === "finish_cleanup") {
          if (!bound.audit)
            throw new Error("Creative media cleanup audit is unavailable.");
          await bound.audit({
            action: "media.upload.reject",
            targetType: "media",
            targetId: input.uploadId,
          });
        }
        await finalLeaseFence(
          tx,
          input,
          row.recovery_lease_until as Date | string,
          serviceCapability,
        );
        return result;
      });
    },

    async reconcileDeleted(
      input,
      actualBytes,
      providerRequestId,
      reconcile,
      outcome = "deleted",
      finalize,
    ) {
      const serviceCapability = capability();
      await db.transaction(async (tx) => {
        await lockWorkspace(tx, input.workspaceId, serviceCapability);
        const quotaBinding = await preflightQuotaFamily(
          tx,
          input,
          serviceCapability,
        );
        const { bound, row } = await check(
          tx,
          { ...input, action: "reconcile_deleted" },
          serviceCapability,
          outcome,
        );
        const terminalReplay =
          row.status === "rejected" &&
          row.upload_state === "complete" &&
          row.quota_state === outcome;
        if (
          outcome === "deleted" &&
          (!Number.isSafeInteger(actualBytes) ||
            actualBytes === undefined ||
            actualBytes < 0 ||
            row.byte_size === null ||
            row.byte_size === undefined ||
            !Number.isSafeInteger(Number(row.byte_size)) ||
            Number(row.byte_size) !== actualBytes)
        )
          throw new Error(
            "Confirmed media deletion byte count is unavailable.",
          );
        if (outcome === "released" && actualBytes !== undefined)
          throw new Error(
            "Released media quota cannot include measured bytes.",
          );
        const [effect] = await bound.unsafe<Record<string, unknown>>(
          `SELECT id FROM creative_media_effects
            WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete' FOR UPDATE`,
          [input.workspaceId, input.uploadId],
        );
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        if (!effect)
          throw new Error("Confirmed media deletion receipt is unavailable.");
        const [liveEffect] = await bound.unsafe<Record<string, unknown>>(
          `SELECT id,actor_id,reservation_key,provider_request_id,object_key,object_version,multipart_upload_id,command_binding_sha256,outcome,recovery_lease_token,recovery_lease_until,recovery_fence
             FROM creative_media_effects
            WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'
              AND recovery_lease_token=$3 AND recovery_fence=$4 AND recovery_lease_until>clock_timestamp()
              AND recovery_lease_until=$5::timestamptz`,
          [
            input.workspaceId,
            input.uploadId,
            input.leaseToken,
            input.fence,
            row.recovery_lease_until,
          ],
        );
        const expectedCommandBinding = mediaDeleteBindingSha256({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          actorId: input.actorId,
          reservationKey: input.reservationKey,
          objectKey: input.objectKey,
          objectVersion:
            row.storage_version === null ? null : String(row.storage_version),
          multipartUploadId: input.multipartUploadId,
        });
        if (
          !liveEffect ||
          liveEffect.outcome !== "deleted" ||
          liveEffect.provider_request_id !== providerRequestId ||
          liveEffect.actor_id !== input.actorId ||
          liveEffect.reservation_key !== input.reservationKey ||
          liveEffect.object_key !== input.objectKey ||
          liveEffect.object_version !== row.storage_version ||
          (liveEffect.multipart_upload_id ?? undefined) !==
            input.multipartUploadId ||
          liveEffect.command_binding_sha256 !== expectedCommandBinding
        )
          throw new Error("Confirmed media deletion receipt is unavailable.");
        assertServiceCapability(serviceCapability, "creative.jobs.run");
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
          authority: MEDIA_DELETE_AUTHORITY,
          outcome,
          ...(outcome === "deleted" ? { actualBytes } : {}),
        };
        if (terminalReplay && (!quotaBinding.family || !row.reservation_id))
          throw new Error("Completed media quota binding is unavailable.");
        if (
          terminalReplay &&
          quotaBinding.family === "pilot" &&
          (!quotaBinding.allocation ||
            quotaBinding.allocation.id !== row.reservation_id ||
            quotaBinding.allocation.state !==
              (outcome === "deleted" ? "deleted" : "released") ||
            (outcome === "deleted" &&
              quotaBinding.allocation.actualBytes !== String(actualBytes)))
        )
          throw new Error("Completed pilot media quota is unavailable.");
        if (terminalReplay) {
          const terminalOutcome =
            quotaBinding.family === "pilot" ? "deleted" : outcome;
          const [terminalAudit] = await bound.unsafe<Record<string, unknown>>(
            `SELECT id FROM identity_audit_events
              WHERE workspace_id=$1 AND actor_user_id IS NULL AND actor_kind='system'
                AND action='creative.media.quota_terminal'
                AND target_type='media' AND target_id=$2
                AND metadata->>'operation_id'=$3 AND metadata->>'evidence_id'=$3
                AND metadata->>'initiator_id'=$4 AND metadata->>'outcome'=$5
              ORDER BY created_at DESC,id DESC LIMIT 1`,
            [
              input.workspaceId,
              input.uploadId,
              String(effect.id),
              input.actorId,
              terminalOutcome,
            ],
          );
          const [mediaAudit] = await bound.unsafe<Record<string, unknown>>(
            `SELECT id FROM identity_audit_events
              WHERE workspace_id=$1 AND action='creative.media.upload.reject'
                AND target_type='media' AND target_id=$2
              ORDER BY created_at DESC,id DESC LIMIT 1`,
            [input.workspaceId, input.uploadId],
          );
          if (!terminalAudit || !mediaAudit)
            throw new Error("Completed media cleanup audit is unavailable.");
        } else {
          await reconcile(tx, facts);
        }
        await finalLeaseFence(
          tx,
          input,
          row.recovery_lease_until as Date | string,
          serviceCapability,
        );
        assertServiceCapability(serviceCapability, "creative.jobs.run");
        const [finalEffect] = await bound.unsafe<Record<string, unknown>>(
          `SELECT id,actor_id,reservation_key,provider_request_id,object_key,object_version,multipart_upload_id,command_binding_sha256,outcome
             FROM creative_media_effects
            WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'
              AND recovery_lease_token=$3 AND recovery_fence=$4 AND recovery_lease_until>clock_timestamp()
              AND recovery_lease_until=$12::timestamptz
              AND provider_request_id=$5 AND outcome='deleted'
              AND actor_id=$6 AND reservation_key=$7 AND object_key=$8 AND object_version IS NOT DISTINCT FROM $9::text
              AND multipart_upload_id IS NOT DISTINCT FROM $10::text AND command_binding_sha256=$11`,
          [
            input.workspaceId,
            input.uploadId,
            input.leaseToken,
            input.fence,
            providerRequestId,
            input.actorId,
            input.reservationKey,
            input.objectKey,
            row.storage_version,
            input.multipartUploadId ?? null,
            expectedCommandBinding,
            row.recovery_lease_until,
          ],
        );
        if (!finalEffect)
          throw new Error("Confirmed media deletion receipt lease is stale.");
        if (!terminalReplay && finalize) await finalize(tx, bound, facts);
        await finalLeaseFence(
          tx,
          input,
          row.recovery_lease_until as Date | string,
          serviceCapability,
        );
      });
    },
  };
}
