import { createHash } from "node:crypto";
import {
  inspectMediaBytes,
  type MediaProbePort,
  type MediaQuotaPort,
  type MediaUploadRepository,
  MediaValidationError,
  type PrivateObjectStoragePort,
  type RecoverableMediaUpload,
} from "./media-service";

export type MediaRecoveryRepository = {
  listRecoverable(input: {
    limit: number;
    leaseUntil: Date;
  }): Promise<RecoverableMediaUpload[]>;
  authorize(
    row: RecoverableMediaUpload,
    action: MediaRecoveryAction,
  ): Promise<boolean>;
  withEffect<T>(
    row: RecoverableMediaUpload,
    action: MediaRecoveryAction,
    run: (repository: MediaUploadRepository) => Promise<T>,
  ): Promise<T>;
  reconcileDeleted?(
    row: RecoverableMediaUpload,
    input: { actualBytes: number; providerRequestId: string },
  ): Promise<void>;
};

export type MediaRecoveryAction =
  | "lookup_quota"
  | "reconcile_complete"
  | "cleanup_storage"
  | "record_delete_intent"
  | "record_delete_receipt"
  | "reconcile_deleted"
  | "release_quota"
  | "commit_quota"
  | "record_verified"
  | "mark_ready"
  | "mark_cleanup_pending"
  | "mark_quota_state"
  | "finish_cleanup";

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createMediaRecoveryRunner(dependencies: {
  repository: MediaRecoveryRepository;
  quota: MediaQuotaPort;
  storage: PrivateObjectStoragePort;
  probe: MediaProbePort;
  now?: () => Date;
}) {
  const now = dependencies.now ?? (() => new Date());

  async function lookup(row: RecoverableMediaUpload) {
    await dependencies.repository.authorize(row, "lookup_quota");
    return dependencies.quota.lookup({
      workspaceId: row.workspaceId,
      reservationId: row.reservationId ?? undefined,
      reservationKey: row.reservationKey,
    });
  }

  async function cleanup(row: RecoverableMediaUpload) {
    let state = await lookup(row);
    if (state.state === "unknown") return "deferred" as const;
    if (state.state === "deleted") {
      await dependencies.repository.withEffect(
        row,
        "finish_cleanup",
        (repository) =>
          repository.finishCleanup({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            state: "deleted",
          }),
      );
      return "cleaned" as const;
    }
    if (!row.storageVersion) return "deferred" as const;
    const deletingCommittedBytes = state.state === "committed";
    if (
      deletingCommittedBytes &&
      (!row.byteSize || !dependencies.repository.reconcileDeleted)
    )
      return "deferred" as const;
    if (row.status !== "rejected" || row.uploadState !== "cleanup_pending") {
      await dependencies.repository.withEffect(
        row,
        "mark_cleanup_pending",
        (repository) =>
          repository.markCleanupPending({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            code: "reconciled_cleanup",
            storageVersion: row.storageVersion,
          }),
      );
    }
    let deleteEffect:
      | {
          id: string;
          outcome: "intent" | "unknown" | "deleted";
          providerRequestId?: string;
        }
      | undefined;
    if (
      deletingCommittedBytes &&
      row.storageVersion &&
      row.byteSize &&
      dependencies.repository.reconcileDeleted
    ) {
      const commandBindingSha256 = createHash("sha256")
        .update(
          JSON.stringify({
            action: "delete",
            workspaceId: row.workspaceId,
            uploadId: row.id,
            actorId: row.actorId,
            reservationKey: row.reservationKey,
            objectKey: row.objectKey,
            objectVersion: row.storageVersion,
            multipartUploadId: row.multipartUploadId ?? null,
          }),
        )
        .digest("hex");
      deleteEffect = await dependencies.repository.withEffect(
        row,
        "record_delete_intent",
        (repository) =>
          repository.recordEffectIntent({
            workspaceId: row.workspaceId,
            actorId: row.actorId,
            uploadId: row.id,
            effectKind: "delete",
            reservationKey: row.reservationKey,
            objectKey: row.objectKey,
            objectVersion: row.storageVersion!,
            multipartUploadId: row.multipartUploadId,
            commandBindingSha256,
            lease: {
              token: row.recoveryLeaseToken!,
              fence: row.recoveryFence!,
              leaseUntil:
                row.recoveryLeaseUntil ?? new Date(now().getTime() + 120_000),
            },
          }),
      );
    }
    let removal: { providerRequestId?: string };
    if (
      deletingCommittedBytes &&
      deleteEffect?.outcome === "deleted" &&
      deleteEffect.providerRequestId
    ) {
      removal = { providerRequestId: deleteEffect.providerRequestId };
    } else {
      await dependencies.repository.authorize(row, "cleanup_storage");
      removal = await dependencies.storage.remove({
        workspaceId: row.workspaceId,
        objectKey: row.objectKey,
        objectVersion: row.storageVersion,
        multipartUploadId: row.multipartUploadId,
      });
    }
    if (deletingCommittedBytes) {
      if (
        !deleteEffect ||
        !removal.providerRequestId ||
        !row.storageVersion ||
        !row.byteSize ||
        !dependencies.repository.reconcileDeleted
      )
        return "deferred" as const;
      const commandBindingSha256 = createHash("sha256")
        .update(
          JSON.stringify({
            action: "delete",
            workspaceId: row.workspaceId,
            uploadId: row.id,
            actorId: row.actorId,
            reservationKey: row.reservationKey,
            objectKey: row.objectKey,
            objectVersion: row.storageVersion,
            multipartUploadId: row.multipartUploadId ?? null,
          }),
        )
        .digest("hex");
      if (deleteEffect.outcome !== "deleted") {
        await dependencies.repository.withEffect(
          row,
          "record_delete_receipt",
          (repository) =>
            repository.recordEffectReceipt({
              workspaceId: row.workspaceId,
              actorId: row.actorId,
              uploadId: row.id,
              effectKind: "delete",
              reservationKey: row.reservationKey,
              objectKey: row.objectKey,
              objectVersion: row.storageVersion!,
              multipartUploadId: row.multipartUploadId,
              commandBindingSha256,
              providerRequestId: removal.providerRequestId!,
              outcome: "deleted",
              lease: {
                token: row.recoveryLeaseToken!,
                fence: row.recoveryFence!,
                leaseUntil:
                  row.recoveryLeaseUntil ?? new Date(now().getTime() + 120_000),
              },
            }),
        );
      }
      await dependencies.repository.reconcileDeleted(row, {
        actualBytes: row.byteSize,
        providerRequestId: removal.providerRequestId,
      });
      const deleted = await lookup(row);
      if (deleted.state !== "deleted") return "deferred" as const;
      await dependencies.repository.withEffect(
        row,
        "finish_cleanup",
        (repository) =>
          repository.finishCleanup({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            state: "deleted",
          }),
      );
      return "cleaned" as const;
    }
    if (state.state === "held") {
      const reservationId = state.reservationId ?? row.reservationId;
      if (!reservationId) return "deferred" as const;
      await dependencies.repository.authorize(row, "release_quota");
      await dependencies.quota.release(reservationId);
      state = await lookup({ ...row, reservationId });
    }
    if (state.state !== "released" && state.state !== "absent")
      return "deferred" as const;
    await dependencies.repository.withEffect(
      row,
      "mark_quota_state",
      (repository) =>
        repository.markQuotaState({
          workspaceId: row.workspaceId,
          uploadId: row.id,
          state: "released",
        }),
    );
    await dependencies.repository.withEffect(
      row,
      "finish_cleanup",
      (repository) =>
        repository.finishCleanup({
          workspaceId: row.workspaceId,
          uploadId: row.id,
          state: "released",
        }),
    );
    return "cleaned" as const;
  }

  async function settleReady(
    row: RecoverableMediaUpload,
    input: {
      byteSize: number;
      mime: NonNullable<RecoverableMediaUpload["mime"]>;
      checksumSha256: string;
      width?: number;
      height?: number;
      durationMs?: number;
      storageVersion: string;
    },
  ) {
    if (!row.reservationId) {
      const state = await lookup(row);
      if (state.state === "held" && state.reservationId)
        row.reservationId = state.reservationId;
      else
        return state.state === "absent" || state.state === "released"
          ? cleanup(row)
          : ("deferred" as const);
    }
    let state = await lookup(row);
    if (state.state === "held") {
      const id = state.reservationId ?? row.reservationId;
      if (!id) return "deferred" as const;
      await dependencies.repository.authorize(row, "commit_quota");
      await dependencies.quota.commit(id, input.byteSize);
      state = await lookup({ ...row, reservationId: id });
    }
    if (state.state === "committed") {
      await dependencies.repository.withEffect(
        row,
        "mark_ready",
        (repository) =>
          repository.markReady({
            workspaceId: row.workspaceId,
            uploadId: row.id,
            ...input,
          }),
      );
      return "ready" as const;
    }
    if (state.state === "absent" || state.state === "released")
      return cleanup(row);
    await dependencies.repository.withEffect(
      row,
      "mark_quota_state",
      (repository) =>
        repository.markQuotaState({
          workspaceId: row.workspaceId,
          uploadId: row.id,
          state: "unknown",
        }),
    );
    return "deferred" as const;
  }

  async function reconcile(row: RecoverableMediaUpload) {
    const currentMember = await dependencies.repository.authorize(
      row,
      "lookup_quota",
    );
    if (!currentMember) return cleanup(row);
    if (
      row.uploadState === "quota_commit_pending" &&
      row.byteSize &&
      row.mime &&
      row.checksumSha256 &&
      row.storageVersion
    ) {
      return settleReady(row, {
        byteSize: row.byteSize,
        mime: row.mime,
        checksumSha256: row.checksumSha256,
        width: row.width,
        height: row.height,
        durationMs: row.durationMs,
        storageVersion: row.storageVersion,
      });
    }
    if (row.uploadState === "cleanup_pending") return cleanup(row);

    if (
      row.uploadState === "multipart_completing" &&
      row.multipartState === "complete_pending"
    ) {
      await dependencies.repository.authorize(row, "reconcile_complete");
      const completed = await dependencies.storage.recoverMultipart({
        workspaceId: row.workspaceId,
        uploadId: row.id,
        objectKey: row.objectKey,
        multipartUploadId: row.multipartUploadId,
        declaredBytes: row.declaredBytes,
        partSize: row.partSize,
        expectedParts: row.expectedParts,
        maxBytes:
          row.context === "demo_video"
            ? 104_857_600
            : [
                  "pronunciation_audio",
                  "persona_base",
                  "ai_reference",
                  "product_image",
                  "slideshow_member",
                ].includes(row.context)
              ? 10_485_760
              : 52_428_800,
      });
      if (completed.state === "incomplete") return "deferred" as const;
      try {
        const inspection = await inspectMediaBytes(
          completed.bytes,
          row.context,
          dependencies.probe,
        );
        const metadata = {
          byteSize: completed.bytes.byteLength,
          mime: inspection.mime,
          checksumSha256: digest(completed.bytes),
          width: inspection.width,
          height: inspection.height,
          durationMs: inspection.durationMs,
          storageVersion: completed.objectVersion,
        };
        await dependencies.repository.withEffect(
          row,
          "record_verified",
          (repository) =>
            repository.recordVerified({
              workspaceId: row.workspaceId,
              uploadId: row.id,
              ...metadata,
            }),
        );
        return settleReady(row, metadata);
      } catch (error) {
        if (!(error instanceof MediaValidationError)) throw error;
        await dependencies.repository.withEffect(
          row,
          "mark_cleanup_pending",
          (repository) =>
            repository.markCleanupPending({
              workspaceId: row.workspaceId,
              uploadId: row.id,
              code: error.code,
              storageVersion: completed.objectVersion,
            }),
        );
        return cleanup({
          ...row,
          status: "rejected",
          uploadState: "cleanup_pending",
          storageVersion: completed.objectVersion,
        });
      }
    }

    if (row.expiresAt <= now()) return cleanup(row);
    return "deferred" as const;
  }

  return {
    async run(input: { limit?: number } = {}) {
      const limit = input.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
        throw new RangeError("Media recovery batch limit must be 1 to 200.");
      const rows = await dependencies.repository.listRecoverable({
        limit,
        leaseUntil: new Date(now().getTime() + 120_000),
      });
      const result = {
        visited: rows.length,
        ready: 0,
        cleaned: 0,
        deferred: 0,
        failed: 0,
      };
      for (const row of rows) {
        try {
          const outcome = await reconcile(row);
          if (outcome === "ready") result.ready += 1;
          else if (outcome === "cleaned") result.cleaned += 1;
          else result.deferred += 1;
        } catch {
          result.failed += 1;
        }
      }
      return result;
    },
  };
}
