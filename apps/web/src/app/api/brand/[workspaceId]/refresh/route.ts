import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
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
      { extraction },
    ) => {
      if (!extraction)
        throw new BrandError(
          "dependency_unavailable",
          "Website extraction is not configured.",
          503,
        );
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
      return {
        ...(await extraction.enqueue({
          workspaceId: authorizedId,
          actorId: actor.userId,
          expectedRevision: parsed.data.expectedRevision,
          idempotencyKey: idempotencyKey(request),
          transaction: transaction!,
        })),
        status: "queued",
      };
    },
  );
}
