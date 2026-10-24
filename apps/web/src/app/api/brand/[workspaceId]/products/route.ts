import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import { idempotencyKey, readJson, runBrandRoute } from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  return runBrandRoute(request, workspaceId, "read", async ({ workspaceId: authorizedId }, transaction, { service }) => service.getProfile(authorizedId, transaction).then((profile) => profile.products.filter((product) => !product.archivedAt)));
}

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  return runBrandRoute(request, workspaceId, "write", async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
    const body = await readJson(request);
    const parsed = z.object({ expectedRevision: z.number().int().nonnegative(), name: z.string(), description: z.string().optional(), priceDisplay: z.string().optional() }).strict().safeParse(body);
    if (!parsed.success) throw new BrandError("validation", "expectedRevision and product name are required.", 422);
    return service.createProduct({ workspaceId: authorizedId, actorId: actor.userId, idempotencyKey: idempotencyKey(request), expectedRevision: parsed.data.expectedRevision, product: { name: parsed.data.name, description: parsed.data.description ?? "", priceDisplay: parsed.data.priceDisplay ?? "" }, transaction });
  });
}
