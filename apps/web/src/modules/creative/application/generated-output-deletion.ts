import { createHash } from "node:crypto";
import type { CreativePrincipal } from "../domain/contracts";

export type GeneratedOutputDeletionInput = Readonly<{
  mediaId: string;
  expectedVersion: number;
  idempotencyKey: string;
}>;
export type GeneratedOutputDeletionReceipt = Readonly<{
  deletionId: string;
  assetId: string;
  sourceVersion: number;
}>;
export type GeneratedOutputDeletionRecord = GeneratedOutputDeletionReceipt & {
  requestedBy: string;
  requestHash: string;
};
export interface GeneratedOutputDeletionRepository {
  replay(
    workspaceId: string,
    key: string,
  ): Promise<GeneratedOutputDeletionRecord | null>;
  admit(
    principal: CreativePrincipal,
    input: GeneratedOutputDeletionInput,
    requestHash: string,
  ): Promise<GeneratedOutputDeletionReceipt>;
}
export class GeneratedOutputDeletionError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "CONFLICT"
      | "FORBIDDEN"
      | "PROVIDER_UNAVAILABLE",
    message: string,
  ) {
    super(message);
  }
}
export function createGeneratedOutputDeletionService(
  repository: GeneratedOutputDeletionRepository,
) {
  return {
    async admit(
      principal: CreativePrincipal,
      input: GeneratedOutputDeletionInput,
    ): Promise<GeneratedOutputDeletionReceipt> {
      if (!principal.permissions.has("archive"))
        throw new GeneratedOutputDeletionError(
          "FORBIDDEN",
          "Media deletion is unavailable for this member.",
        );
      const requestHash = createHash("sha256")
        .update(
          JSON.stringify([
            "creative-generated-output-deletion-v1",
            principal.workspaceId,
            input.mediaId,
            input.expectedVersion,
          ]),
        )
        .digest("hex");
      const replay = await repository.replay(
        principal.workspaceId,
        input.idempotencyKey,
      );
      if (replay) {
        if (
          replay.requestedBy !== principal.actorId ||
          replay.requestHash !== requestHash ||
          replay.assetId !== input.mediaId ||
          replay.sourceVersion !== input.expectedVersion
        )
          throw new GeneratedOutputDeletionError(
            "CONFLICT",
            "This deletion key was already used for a different request.",
          );
        return {
          deletionId: replay.deletionId,
          assetId: replay.assetId,
          sourceVersion: replay.sourceVersion,
        };
      }
      return repository.admit(principal, input, requestHash);
    },
  };
}
