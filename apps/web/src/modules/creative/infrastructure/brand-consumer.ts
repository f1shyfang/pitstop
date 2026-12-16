import "server-only";
import type { BrandSnapshotAuthorizedWorkspace } from "@/modules/brand/application/brand-consumer-snapshot";
import { captureBrandSnapshot } from "@/modules/brand/application/brand-consumer-snapshot";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import { DrizzleBrandMediaRepository } from "@/modules/brand/infrastructure/drizzle-brand-media-repository";
import { getBrandComposition } from "@/modules/brand/presentation/runtime";
import {
  GenerationConflictError,
  GenerationValidationError,
} from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";

const mediaRepository = new DrizzleBrandMediaRepository();
const readyAssociation = createCreativeReadyAssociationAdapter();

/** Capture only through Brand's reviewed consumer contract on the Identity AppTx. */
export async function captureCreativeBrandSnapshot(input: {
  tx: CreativeTransaction;
  workspaceId: string;
  actorId: string;
  expectedRevision: string;
  capturedAt: Date;
}): Promise<BrandConsumerSnapshotV2> {
  const appTx = input.tx.appTx;
  const context = input.tx.workspaceContext;
  if (
    !appTx ||
    !context ||
    context.workspaceId !== input.workspaceId ||
    context.actor.userId !== input.actorId
  )
    throw new Error(
      "Brand capture requires the authorized Identity AppTx and workspace context.",
    );
  if (!/^(0|[1-9]\d*)$/.test(input.expectedRevision))
    throw new GenerationValidationError(
      "Brand reference revision must be a nonnegative safe integer.",
    );
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision))
    throw new GenerationValidationError(
      "Brand reference revision must be a nonnegative safe integer.",
    );

  const composition = getBrandComposition();
  const authorizedWorkspace: BrandSnapshotAuthorizedWorkspace = context;
  return captureBrandSnapshot(
    appTx,
    authorizedWorkspace,
    expectedRevision,
    input.capturedAt,
    {
      brand: composition.service,
      mediaRepository,
      readyAssociation,
    },
  );
}

/** Read only; current profile and canonical capture share the caller's Identity snapshot. */
export async function readCurrentCreativeBrandSnapshot(input: {
  tx: CreativeTransaction;
  workspaceId: string;
  actorId: string;
  capturedAt: Date;
}): Promise<BrandConsumerSnapshotV2> {
  if (
    !input.tx.appTx ||
    !input.tx.workspaceContext ||
    input.tx.workspaceContext.workspaceId !== input.workspaceId ||
    input.tx.workspaceContext.actor.userId !== input.actorId
  )
    throw new GenerationValidationError(
      "Current Brand review requires the authorized workspace snapshot.",
    );
  const profile = await getBrandComposition().service.getProfile(
    input.workspaceId,
    input.tx.appTx,
  );
  try {
    return await captureCreativeBrandSnapshot({
      ...input,
      expectedRevision: String(profile.revision),
    });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "KNOWLEDGE_CHANGED"
    )
      throw new GenerationConflictError(
        "Brand knowledge changed. Refresh the current input review.",
      );
    throw error;
  }
}
