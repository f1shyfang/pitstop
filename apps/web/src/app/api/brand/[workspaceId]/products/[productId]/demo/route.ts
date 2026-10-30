import { z } from "zod";
import { BrandError } from "../../../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

const replaceDemoSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
    assetId: z.string().uuid(),
    expectedAssetVersion: z.string().min(1).max(160),
  })
  .strict();
const detachDemoSchema = z
  .object({ expectedRevision: z.number().int().nonnegative().safe() })
  .strict();

export async function PUT(
  request: Request,
  context: { params: Promise<{ workspaceId: string; productId: string }> },
) {
  const { workspaceId, productId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { mediaService, service },
    ) => {
      if (!transaction)
        throw new BrandError(
          "dependency_unavailable",
          "Product demo mutation requires the authorized workspace transaction.",
          503,
        );
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Product demo associations are unavailable until Creative access is configured.",
          503,
        );
      const parsed = replaceDemoSchema.safeParse(await readJson(request));
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "A product demo asset, version, and expected revision are required.",
          400,
        );
      const receipt = await mediaService.setProductDemo(
        {
          transaction,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision: parsed.data.expectedRevision,
        },
        { ...parsed.data, productId },
      );
      return {
        profile: await service.getProfile(authorizedId, transaction),
        result: receipt.result,
        replayed: receipt.replayed,
      };
    },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; productId: string }> },
) {
  const { workspaceId, productId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { mediaService, service },
    ) => {
      if (!transaction)
        throw new BrandError(
          "dependency_unavailable",
          "Product demo mutation requires the authorized workspace transaction.",
          503,
        );
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Product demo associations are unavailable until Brand media is configured.",
          503,
        );
      const parsed = detachDemoSchema.safeParse(await readJson(request));
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision is required.",
          400,
        );
      const receipt = await mediaService.clearProductDemo(
        {
          transaction,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision: parsed.data.expectedRevision,
        },
        { ...parsed.data, productId },
      );
      return {
        profile: await service.getProfile(authorizedId, transaction),
        result: receipt.result,
        replayed: receipt.replayed,
      };
    },
  );
}
