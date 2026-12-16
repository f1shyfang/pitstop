import "server-only";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  GeneratedOutputDeletionError,
  type GeneratedOutputDeletionRepository,
} from "../application/generated-output-deletion";
import type { CreativeTransaction } from "../domain/contracts";

registerAuditActions("creative", {
  "media.deletion_requested": { targetType: "media", metadata: {} },
});
export function createGeneratedOutputDeletionRepository(
  tx: CreativeTransaction,
): GeneratedOutputDeletionRepository {
  if (!tx.appTx || !tx.workspaceContext)
    throw new GeneratedOutputDeletionError(
      "PROVIDER_UNAVAILABLE",
      "Media deletion requires a shared workspace transaction.",
    );
  const appTx = tx.appTx,
    context = tx.workspaceContext;
  return {
    async replay(workspaceId, key) {
      if (context.workspaceId !== workspaceId)
        throw new GeneratedOutputDeletionError("NOT_FOUND", "Media not found.");
      const [row] = await tx.unsafe<{
        id: string;
        media_id: string;
        source_media_version: number;
        requested_by: string;
        request_hash: string;
      }>(
        `SELECT id,media_id,source_media_version,requested_by,request_hash FROM creative_generated_output_deletions
         WHERE workspace_id=$1 AND idempotency_key=$2`,
        [workspaceId, key],
      );
      return row
        ? {
            deletionId: row.id,
            assetId: row.media_id,
            sourceVersion: Number(row.source_media_version),
            requestedBy: row.requested_by,
            requestHash: row.request_hash,
          }
        : null;
    },
    async admit(principal, input, requestHash) {
      if (
        context.workspaceId !== principal.workspaceId ||
        context.actor.userId !== principal.actorId
      )
        throw new GeneratedOutputDeletionError("NOT_FOUND", "Media not found.");
      const auditId = await appendAuditReturningId(appTx, {
        workspaceId: context.workspaceId,
        actorUserId: context.actor.userId,
        actorKind: "user",
        action: "creative.media.deletion_requested",
        targetType: "media",
        targetId: input.mediaId,
        metadata: {},
      });
      try {
        const [row] = await tx.unsafe<{
          id: string;
          media_id: string;
          source_media_version: number;
        }>(
          `SELECT id,media_id,source_media_version FROM creative_admit_generated_output_deletion($1::uuid,$2::uuid,$3::uuid,$4::integer,$5::text,$6::text,$7::uuid)`,
          [
            principal.workspaceId,
            principal.actorId,
            input.mediaId,
            input.expectedVersion,
            input.idempotencyKey,
            requestHash,
            auditId,
          ],
        );
        if (!row)
          throw new GeneratedOutputDeletionError(
            "CONFLICT",
            "The generated output changed.",
          );
        return {
          deletionId: row.id,
          assetId: row.media_id,
          sourceVersion: Number(row.source_media_version),
        };
      } catch (error) {
        const cause =
          error instanceof Error && error.cause ? error.cause : error;
        const code =
          cause && typeof cause === "object" && "code" in cause
            ? cause.code
            : undefined;
        if (code === "CD404")
          throw new GeneratedOutputDeletionError(
            "NOT_FOUND",
            "Media not found.",
          );
        if (["CD409", "23505", "23514"].includes(String(code)))
          throw new GeneratedOutputDeletionError(
            "CONFLICT",
            "The generated output changed or is still in use.",
          );
        throw error;
      }
    },
  };
}
