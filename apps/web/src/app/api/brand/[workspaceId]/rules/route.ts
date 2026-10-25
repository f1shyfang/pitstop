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
    async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          kind: z.enum(["do", "dont"]),
          text: z.string(),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision, kind and text are required.",
          400,
        );
      return service.addRule({
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: idempotencyKey(request),
        expectedRevision: parsed.data.expectedRevision,
        rule: { kind: parsed.data.kind, text: parsed.data.text },
        transaction,
      });
    },
  );
}
