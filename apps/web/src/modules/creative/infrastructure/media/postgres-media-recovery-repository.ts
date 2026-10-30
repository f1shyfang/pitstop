import { randomUUID } from "node:crypto";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { AppTx } from "@/lib/db";
import { requireServiceWorkspaceInTransaction } from "@/lib/jobs/service";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import type { VerifiedUploadFacts } from "@/modules/billing/application/media-quota";
import type { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import type {
  MediaRecoveryAction,
  MediaRecoveryRepository,
} from "../../application/media-recovery";
import type {
  MediaUploadRepository,
  RecoverableMediaUpload,
} from "../../application/media-service";
import type { CreativeSql } from "../postgres-creative-repository";
import type {
  AppMediaRecoverySql,
  MediaRecoveryScope,
} from "./app-media-recovery-sql";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";

export type MediaQuotaTerminalReconciler = (
  tx: AppTx & BillingTransaction,
  facts: VerifiedUploadFacts,
) => Promise<void>;

/** Service capability protects abandoned upload recovery, including after creator membership is revoked. */
export function createPostgresMediaRecoveryRepository(
  sql: CreativeSql,
  access: AppMediaRecoverySql,
  terminalReconcile?: MediaQuotaTerminalReconciler,
  billing?: ReturnType<typeof createBillingConsumerRuntime>,
): MediaRecoveryRepository {
  const repository: MediaRecoveryRepository = {
    lookupQuota(row) {
      if (!billing) throw new Error("Billing media recovery is unavailable.");
      return withScope(row, "lookup_quota", (scope) =>
        access.withEffect(scope, async (tx, bound, persisted) => {
          if (!persisted.quota_ledger_family) {
            if (persisted.reservation_id)
              throw new Error("Media ledger family is unresolved.");
            return { state: "absent" as const };
          }
          const found =
            persisted.quota_ledger_family === "pilot"
              ? await getPilotStorageComposition().storageQuota.lookupRecovery(
                  tx,
                  access.authorize(),
                  { workspaceId: scope.workspaceId, mediaId: scope.uploadId },
                )
              : await billing.mediaQuota.lookupVerifiedRecovery(
                  tx,
                  access.authorize(),
                  scope,
                );
          if (found && !row.reservationId) {
            await bound.unsafe(
              `UPDATE creative_media SET reservation_id=$3 WHERE workspace_id=$1 AND id=$2 AND reservation_id IS NULL`,
              [row.workspaceId, row.id, found.id],
            );
            scope.reservationId = found.id;
            row.reservationId = found.id;
          }
          return found
            ? {
                state: found.state,
                reservationId: found.id,
                ...(found.actualBytes === null
                  ? {}
                  : { actualBytes: found.actualBytes }),
              }
            : { state: "absent" as const };
        }),
      );
    },
    commitQuota(row, actualBytes) {
      if (!billing) throw new Error("Billing media recovery is unavailable.");
      return withScope(row, "commit_quota", (scope) =>
        access.withEffect(scope, async (tx, _bound, persisted, member) => {
          if (persisted.quota_ledger_family === "pilot") {
            if (
              !member ||
              !scope.reservationId ||
              Number(persisted.byte_size) !== actualBytes ||
              !persisted.storage_version
            )
              throw new Error("Verified member upload is unavailable.");
            await getPilotStorageComposition().storageQuota.captureRecovery(
              tx,
              access.authorize(),
              {
                workspaceId: scope.workspaceId,
                mediaId: scope.uploadId,
                leaseToken: scope.leaseToken,
                fenceVersion: scope.fence,
              },
            );
            return;
          }
          if (persisted.quota_ledger_family !== "legacy")
            throw new Error("Media ledger family is unresolved.");
          if (
            !member ||
            !scope.reservationId ||
            Number(persisted.byte_size) !== actualBytes ||
            !persisted.storage_version
          )
            throw new Error("Verified member upload is unavailable.");
          await billing.mediaQuota.lookupVerifiedRecovery(
            tx,
            access.authorize(),
            scope,
          );
          const context = await requireServiceWorkspaceInTransaction(
            tx,
            access.authorize(),
            { workspaceId: scope.workspaceId, initiatorUserId: scope.actorId },
            "member",
          );
          await billing.mediaQuota.commit(
            tx,
            { kind: "service", context },
            scope.reservationId,
            actualBytes,
          );
        }),
      );
    },
    commitAndMarkReady(row, input) {
      if (!billing) throw new Error("Billing media recovery is unavailable.");
      const recoveryLeaseUntil = row.recoveryLeaseUntil;
      if (!recoveryLeaseUntil)
        throw new Error("Media recovery row is missing its lease deadline.");
      return withScope(row, "mark_ready", (scope) =>
        access.withEffect(scope, async (appTx, tx, persisted, member) => {
          if (
            !member ||
            !scope.reservationId ||
            persisted.status !== "validating" ||
            persisted.upload_state !== "quota_commit_pending" ||
            persisted.quota_state !== "commit_pending" ||
            persisted.reservation_id !== scope.reservationId ||
            Number(persisted.byte_size) !== input.byteSize ||
            persisted.mime !== input.mime ||
            persisted.checksum_sha256 !== input.checksumSha256 ||
            persisted.storage_version !== input.storageVersion
          )
            throw new Error("Verified member upload is unavailable.");
          const principal = access.authorize();
          if (persisted.quota_ledger_family === "pilot") {
            if (Number(persisted.byte_size) !== input.byteSize)
              throw new Error("Verified member upload is unavailable.");
            await getPilotStorageComposition().storageQuota.captureRecovery(
              appTx,
              principal,
              {
                workspaceId: scope.workspaceId,
                mediaId: scope.uploadId,
                leaseToken: scope.leaseToken,
                fenceVersion: scope.fence,
              },
            );
            const repository = createPostgresMediaUploadRepository(tx);
            await repository.markReady({
              workspaceId: scope.workspaceId,
              uploadId: scope.uploadId,
              ...input,
              lease: {
                token: scope.leaseToken,
                fence: scope.fence,
                leaseUntil: recoveryLeaseUntil,
              },
            });
            if (!tx.audit)
              throw new Error("Creative media recovery audit is unavailable.");
            await tx.audit({
              action: "media.upload.finalize",
              targetType: "media",
              targetId: scope.uploadId,
            });
            return;
          }
          if (persisted.quota_ledger_family !== "legacy")
            throw new Error("Media ledger family is unresolved.");
          const found = await billing.mediaQuota.lookupVerifiedRecovery(
            appTx,
            principal,
            scope,
          );
          if (
            !found ||
            found.id !== scope.reservationId ||
            found.workspaceId !== scope.workspaceId ||
            found.actorId !== scope.actorId ||
            found.reservationKey !== scope.reservationKey ||
            found.uploadId !== scope.reservationKey ||
            found.requestedBytes !== String(input.byteSize) ||
            (found.state !== "held" && found.state !== "committed") ||
            (found.state === "committed" &&
              found.actualBytes !== String(input.byteSize))
          )
            throw new Error("Verified upload quota is unavailable.");
          const context = await requireServiceWorkspaceInTransaction(
            appTx,
            principal,
            { workspaceId: scope.workspaceId, initiatorUserId: scope.actorId },
            "member",
          );
          if (found.state === "held")
            await billing.mediaQuota.commit(
              appTx,
              { kind: "service", context },
              scope.reservationId,
              input.byteSize,
            );
          const repository = createPostgresMediaUploadRepository(tx);
          await repository.markReady({
            workspaceId: scope.workspaceId,
            uploadId: scope.uploadId,
            ...input,
            lease: {
              token: scope.leaseToken,
              fence: scope.fence,
              leaseUntil: recoveryLeaseUntil,
            },
          });
          if (!tx.audit)
            throw new Error("Creative media recovery audit is unavailable.");
          await tx.audit({
            action: "media.upload.finalize",
            targetType: "media",
            targetId: scope.uploadId,
          });
        }),
      );
    },
    releaseQuota(row, providerRequestId) {
      if (!terminalReconcile)
        throw new Error("Billing terminal reconciliation is unavailable.");
      const recoveryLeaseUntil = row.recoveryLeaseUntil;
      if (!recoveryLeaseUntil)
        throw new Error("Media recovery row is missing its lease deadline.");
      return withScope(row, "release_quota", (scope) =>
        access.reconcileDeleted(
          scope,
          undefined,
          providerRequestId,
          (tx, facts) => terminalReconcile(tx, facts),
          "released",
          async (_appTx, tx) => {
            const repository = createPostgresMediaUploadRepository(tx);
            const lease = {
              token: scope.leaseToken,
              fence: scope.fence,
              leaseUntil: recoveryLeaseUntil,
            };
            await repository.markQuotaState({
              workspaceId: scope.workspaceId,
              uploadId: scope.uploadId,
              state: "released",
              lease,
            });
            await repository.finishCleanup({
              workspaceId: scope.workspaceId,
              uploadId: scope.uploadId,
              state: "released",
              lease,
            });
            if (!tx.audit)
              throw new Error("Creative media cleanup audit is unavailable.");
            await tx.audit({
              action: "media.upload.reject",
              targetType: "media",
              targetId: scope.uploadId,
            });
          },
        ),
      );
    },
    async listRecoverable(input) {
      access.authorize();
      const candidates = await createPostgresMediaUploadRepository(
        sql,
      ).listRecoverable({ limit: input.limit });
      const claimed: RecoverableMediaUpload[] = [];
      for (const candidate of candidates) {
        const leaseToken = randomUUID();
        const fence = await access.claim({
          workspaceId: candidate.workspaceId,
          uploadId: candidate.id,
          actorId: candidate.actorId,
          leaseToken,
          leaseUntil: input.leaseUntil,
        });
        if (fence !== null)
          claimed.push({
            ...candidate,
            recoveryLeaseToken: leaseToken,
            recoveryLeaseUntil: input.leaseUntil,
            recoveryFence: fence,
          });
      }
      return claimed;
    },

    withEffect<T>(
      row: RecoverableMediaUpload,
      action: MediaRecoveryAction,
      run: (repository: MediaUploadRepository) => Promise<T>,
    ) {
      return withScope(row, action, (scope) =>
        access.withEffect(scope, (_appTx, tx) =>
          run(createPostgresMediaUploadRepository(tx)),
        ),
      );
    },
    authorize(row, action) {
      return withScope(row, action, (scope) => access.authorizeEffect(scope));
    },
  };
  if (terminalReconcile)
    repository.reconcileDeleted = (row, input) => {
      const recoveryLeaseUntil = row.recoveryLeaseUntil;
      if (!recoveryLeaseUntil)
        throw new Error("Media recovery row is missing its lease deadline.");
      return withScope(row, "reconcile_deleted", (scope) =>
        access.reconcileDeleted(
          scope,
          input.actualBytes,
          input.providerRequestId,
          (tx, facts) => terminalReconcile(tx, facts),
          "deleted",
          async (_appTx, tx) => {
            const repository = createPostgresMediaUploadRepository(tx);
            const lease = {
              token: scope.leaseToken,
              fence: scope.fence,
              leaseUntil: recoveryLeaseUntil,
            };
            await repository.finishCleanup({
              workspaceId: scope.workspaceId,
              uploadId: scope.uploadId,
              state: "deleted",
              lease,
            });
            if (!tx.audit)
              throw new Error("Creative media cleanup audit is unavailable.");
            await tx.audit({
              action: "media.upload.reject",
              targetType: "media",
              targetId: scope.uploadId,
            });
          },
        ),
      );
    };
  return repository;

  function withScope<T>(
    row: RecoverableMediaUpload,
    action: MediaRecoveryAction,
    run: (
      scope: MediaRecoveryScope & { action: MediaRecoveryAction },
    ) => Promise<T>,
  ) {
    if (
      !row.recoveryLeaseToken ||
      !row.recoveryFence ||
      !row.recoveryLeaseUntil
    )
      throw new Error("Media recovery row is missing its claim fence.");
    return run({
      workspaceId: row.workspaceId,
      actorId: row.actorId,
      uploadId: row.id,
      objectKey: row.objectKey,
      reservationKey: row.reservationKey,
      reservationId: row.reservationId,
      multipartUploadId: row.multipartUploadId,
      leaseToken: row.recoveryLeaseToken,
      fence: row.recoveryFence,
      action,
    });
  }
}
