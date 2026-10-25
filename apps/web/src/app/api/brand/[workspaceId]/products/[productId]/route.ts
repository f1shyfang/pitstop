import { z } from "zod";
import { BrandError } from "../../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; productId: string }> },
) {
  const { workspaceId, productId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
      const body = await readJson(request);
      const parsed = z
        .object({ expectedRevision: z.number().int().nonnegative() })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision is required.",
          400,
        );
      return service.archiveProduct({
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: idempotencyKey(request),
        expectedRevision: parsed.data.expectedRevision,
        productId,
        transaction,
      });
    },
  );
}
