import { BrandError } from "../../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

export async function PUT(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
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
          "Media ordering is unavailable until Creative media access is configured.",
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
      return mediaService.order(
        {
          transaction: transaction!,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision: body.expectedRevision,
        },
        body,
      );
    },
  );
}
