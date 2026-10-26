import { z } from "zod";
import { BrandError } from "../../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ workspaceId: string; linkId: string }> },
) {
  const { workspaceId, linkId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { mediaService },
    ) => {
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Media classification is unavailable until Creative media access is configured.",
          503,
        );
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        !("expectedRevision" in body) ||
        typeof body.expectedRevision !== "number"
      )
        throw new BrandError(
          "validation",
          "expectedRevision is required.",
          400,
        );
      return mediaService.classify(
        {
          transaction: transaction!,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision: body.expectedRevision,
        },
        { ...body, linkId },
      );
    },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; linkId: string }> },
) {
  const { workspaceId, linkId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { mediaService },
    ) => {
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Media associations are unavailable until Creative media access is configured.",
          503,
        );
      const body = await readJson(request);
      const parsed = z
        .object({ expectedRevision: z.number().int().nonnegative().safe() })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision is required.",
          400,
        );
      return mediaService.detach(
        {
          transaction: transaction!,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision: parsed.data.expectedRevision,
        },
        { expectedRevision: parsed.data.expectedRevision, linkId },
      );
    },
  );
}
