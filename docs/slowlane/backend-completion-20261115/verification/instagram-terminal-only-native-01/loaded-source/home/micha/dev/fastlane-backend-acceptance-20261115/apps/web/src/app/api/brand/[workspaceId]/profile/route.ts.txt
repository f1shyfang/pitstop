import { z } from "zod";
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
    ({ workspaceId: authorizedId }, transaction, { service }) =>
      service.getProfile(authorizedId, transaction),
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          patch: z.record(z.string(), z.unknown()),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision and patch are required.",
          400,
        );
      const command = {
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: idempotencyKey(request),
        expectedRevision: parsed.data.expectedRevision,
        patch: parsed.data.patch,
        transaction,
      };
      return service.patchProfile(command);
    },
  );
}
