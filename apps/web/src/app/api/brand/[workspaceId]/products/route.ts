import { BrandError } from "../../../../../modules/brand/domain/errors";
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
    async ({ workspaceId: authorizedId }, transaction, { service }) =>
      service
        .getProfile(authorizedId, transaction)
        .then((profile) =>
          profile.products.filter((product) => !product.archivedAt),
        ),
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
      { service, mediaService },
    ) => {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new BrandError(
          "validation",
          "Product submission is invalid.",
          400,
        );
      const { expectedRevision, ...product } = body as Record<string, unknown>;
      if (typeof expectedRevision !== "number")
        throw new BrandError(
          "validation",
          "expectedRevision is required.",
          400,
        );
      return service.submitProduct(
        {
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: idempotencyKey(request),
          expectedRevision,
          product,
          transaction,
        },
        mediaService,
      );
    },
  );
}
