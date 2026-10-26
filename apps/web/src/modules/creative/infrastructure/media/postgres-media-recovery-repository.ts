import { randomUUID } from "node:crypto";
import type { AppTx } from "@/lib/db";
import type { MediaRecoveryAction, MediaRecoveryRepository } from "../../application/media-recovery";
import type { MediaUploadRepository, RecoverableMediaUpload } from "../../application/media-service";
import type { CreativeSql } from "../postgres-creative-repository";
import type { MediaRecoveryScope, AppMediaRecoverySql } from "./app-media-recovery-sql";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import type { VerifiedUploadFacts } from "@/modules/billing/application/media-quota";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";

export type MediaQuotaTerminalReconciler = (tx: AppTx & BillingTransaction, facts: VerifiedUploadFacts) => Promise<void>;

/** Service capability protects abandoned upload recovery, including after creator membership is revoked. */
export function createPostgresMediaRecoveryRepository(
  sql: CreativeSql,
  access: AppMediaRecoverySql,
  terminalReconcile?: MediaQuotaTerminalReconciler,
  options: { terminalOnly?: boolean } = {},
): MediaRecoveryRepository {
  const repository: MediaRecoveryRepository = {
    async listRecoverable(input) {
      access.authorize();
      const candidates = await createPostgresMediaUploadRepository(sql).listRecoverable({ limit: input.limit });
      const eligible = options.terminalOnly
        ? candidates.filter((candidate) =>
            candidate.status === "rejected" &&
            candidate.uploadState === "cleanup_pending" &&
            candidate.quotaState === "committed",
          )
        : candidates;
      const claimed: RecoverableMediaUpload[] = [];
      for (const candidate of eligible) {
        const leaseToken = randomUUID();
        const fence = await access.claim({
          workspaceId: candidate.workspaceId,
          uploadId: candidate.id,
          actorId: candidate.actorId,
          leaseToken,
          leaseUntil: input.leaseUntil,
        });
        if (fence !== null) claimed.push({ ...candidate, recoveryLeaseToken: leaseToken, recoveryLeaseUntil: input.leaseUntil, recoveryFence: fence });
      }
      return claimed;
    },

    withEffect<T>(row: RecoverableMediaUpload, action: MediaRecoveryAction, run: (repository: MediaUploadRepository) => Promise<T>) {
      return withScope(row, action, (scope) => access.withEffect(scope, (_appTx, tx) => run(createPostgresMediaUploadRepository(tx))));
    },
    authorize(row, action) {
      return withScope(row, action, (scope) => access.authorizeEffect(scope));
    },
  };
  if (terminalReconcile) repository.reconcileDeleted = (row, input) => withScope(row, "reconcile_deleted", (scope) => access.reconcileDeleted(
    scope,
    input.actualBytes,
    input.providerRequestId,
    (tx, facts) => terminalReconcile(tx, facts),
  ));
  return repository;

  function withScope<T>(row: RecoverableMediaUpload, action: MediaRecoveryAction, run: (scope: MediaRecoveryScope & { action: MediaRecoveryAction }) => Promise<T>) {
    if (!row.recoveryLeaseToken || !row.recoveryFence) throw new Error("Media recovery row is missing its claim fence.");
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
