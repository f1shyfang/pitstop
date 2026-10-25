import { createHash } from "node:crypto";
import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function photoIdempotencyKey(key: string) {
  const bytes = createHash("sha256")
    .update(`${key}:product-photos`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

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
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          name: z.string(),
          description: z.string().optional(),
          priceDisplay: z.string().optional(),
          photos: z
            .array(
              z
                .object({
                  assetId: z.string().uuid(),
                  expectedAssetVersion: z.string().min(1).max(160).optional(),
                })
                .strict(),
            )
            .max(50)
            .optional(),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision and product name are required.",
          400,
        );
      const key = idempotencyKey(request);
      if (parsed.data.photos?.length && !mediaService)
        throw new BrandError(
          "dependency_unavailable",
          "Product photos are unavailable until Creative media access is configured.",
          503,
        );
      const created = await service.createProduct({
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        expectedRevision: parsed.data.expectedRevision,
        product: {
          name: parsed.data.name,
          description: parsed.data.description ?? "",
          priceDisplay: parsed.data.priceDisplay ?? "",
          photos: parsed.data.photos,
        },
        transaction,
      });
      if (!parsed.data.photos?.length) return created;
      if (created.replayed) {
        // The product receipt and photo receipt committed atomically in the
        // original transaction; replay the durable current aggregate with it.
        return {
          profile: await service.getProfile(authorizedId, transaction),
          result: created.result,
          replayed: true,
        };
      }
      await mediaService!.attach(
        {
          transaction: transaction!,
          workspaceId: authorizedId,
          actorId: actor.userId,
          idempotencyKey: photoIdempotencyKey(key),
          expectedRevision: created.profile.revision,
        },
        {
          expectedRevision: created.profile.revision,
          usage: "product_image",
          productId: created.result.id,
          assets: parsed.data.photos,
        },
      );
      const profile = await service.getProfile(authorizedId, transaction);
      return { profile, result: created.result, replayed: false };
    },
  );
}
