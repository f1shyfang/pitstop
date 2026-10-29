import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import { brandMediaUsages } from "../../../../../modules/brand/domain/media";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "read",
    async ({ workspaceId: authorizedId }, transaction, { mediaService }) => {
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Media associations are unavailable until Creative media access is configured.",
          503,
        );
      const url = new URL(request.url);
      const query = z
        .object({
          usage: z.enum(brandMediaUsages).optional(),
          productId: z
            .preprocess(
              (value) => (value === "null" ? null : value),
              z.string().uuid().nullable(),
            )
            .optional(),
          limit: z.coerce.number().int().min(1).max(50).optional(),
          cursor: z.string().min(1).max(1024).optional(),
        })
        .strict()
        .safeParse(Object.fromEntries(url.searchParams));
      if (!query.success)
        throw new BrandError("validation", "Media filter is invalid.", 400);
      return mediaService.list(
        { workspaceId: authorizedId, transaction: transaction! },
        query.data,
      );
    },
  );
}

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
      { mediaService },
    ) => {
      if (!mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Media associations are unavailable until Creative media access is configured.",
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
      return mediaService.attach(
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
