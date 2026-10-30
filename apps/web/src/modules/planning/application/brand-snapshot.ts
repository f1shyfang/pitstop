import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  BrandSnapshotCaptureError,
  type BrandSnapshotServices,
  captureBrandSnapshot,
} from "@/modules/brand/application/brand-consumer-snapshot";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { PlanningError } from "../domain/contracts";

/** The only Brand reference accepted from a Planning client. Snapshot values
 * and historical revisions are always resolved by Brand on the server. */
export type CurrentBrandKitReference = {
  kind: "current";
  expectedKnowledgeRevision: number;
};

export function parseCurrentBrandKitReference(
  value: unknown,
): CurrentBrandKitReference {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "expectedKnowledgeRevision,kind"
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Provide the current Brand kit and its expected knowledge revision.",
      422,
      { brandRef: ["Use { kind: 'current', expectedKnowledgeRevision }."] },
    );
  const reference = value as Record<string, unknown>;
  if (
    reference.kind !== "current" ||
    !Number.isSafeInteger(reference.expectedKnowledgeRevision) ||
    Number(reference.expectedKnowledgeRevision) < 0
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "The Brand reference must target a valid current knowledge revision.",
      422,
      { brandRef: ["Choose a current kit revision."] },
    );
  return {
    kind: "current",
    expectedKnowledgeRevision: Number(reference.expectedKnowledgeRevision),
  };
}

/** Capture under the exact workspace-authorized Planning AppTx that will
 * persist the campaign brief or consumer intent. No repository is opened here. */
export async function capturePlanningBrandSnapshot(
  tx: AppTx,
  workspace: WorkspaceContext,
  reference: CurrentBrandKitReference,
  capturedAt: Date,
  services: BrandSnapshotServices,
): Promise<BrandConsumerSnapshotV2> {
  try {
    return await captureBrandSnapshot(
      tx,
      workspace,
      reference.expectedKnowledgeRevision,
      capturedAt,
      services,
    );
  } catch (error) {
    if (error instanceof BrandSnapshotCaptureError) {
      if (error.code === "KNOWLEDGE_CHANGED")
        throw new PlanningError(
          "VERSION_CONFLICT",
          "Brand knowledge changed. Reload the kit before submitting this intent.",
          409,
        );
      if (error.code === "WORKSPACE_MISMATCH")
        throw new PlanningError(
          "NOT_FOUND",
          "Brand kit not found in this workspace.",
          404,
        );
      if (error.code === "INCONSISTENT_TRANSACTION")
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Planning could not capture Brand knowledge in a consistent transaction.",
          503,
        );
    }
    throw error;
  }
}
