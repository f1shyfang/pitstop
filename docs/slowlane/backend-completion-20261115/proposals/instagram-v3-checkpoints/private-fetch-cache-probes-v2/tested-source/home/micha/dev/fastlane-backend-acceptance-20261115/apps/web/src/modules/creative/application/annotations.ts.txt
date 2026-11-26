import { z } from "zod";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";

export const annotationSnapshotSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    caption: z.string().max(5000),
    feedback: z.enum(["good", "not_for_us"]).nullable(),
  })
  .strict();

export type AnnotationSnapshot = z.infer<typeof annotationSnapshotSchema>;
export type AnnotationRecord = {
  revisionId: string;
  revision: number;
  caption: string;
  feedback: "good" | "not_for_us" | null;
  headVersion: number;
  createdAt: string;
};

export interface AnnotationRepository {
  append(
    tx: CreativeTransaction,
    input: {
      principal: CreativePrincipal;
      variantId: string;
      snapshot: AnnotationSnapshot;
    },
  ): Promise<AnnotationRecord>;
  getExact(
    tx: CreativeTransaction,
    input: {
      workspaceId: string;
      variantId: string;
      revisionId: string;
    },
  ): Promise<AnnotationRecord | null>;
}

export class AnnotationConflictError extends Error {
  constructor() {
    super(
      "Caption or feedback changed in another session. Reload and try again.",
    );
    this.name = "AnnotationConflictError";
  }
}

export function createAnnotationService(repository: AnnotationRepository) {
  return {
    append(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      variantId: string,
      snapshot: AnnotationSnapshot,
    ) {
      if (!principal.permissions.has("write"))
        throw new Error("Workspace write access is required.");
      return repository.append(tx, { principal, variantId, snapshot });
    },
    getExact(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      variantId: string,
      revisionId: string,
    ) {
      if (!principal.permissions.has("read"))
        throw new Error("Workspace read access is required.");
      return repository.getExact(tx, {
        workspaceId: principal.workspaceId,
        variantId,
        revisionId,
      });
    },
  };
}
