import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import {
  brandRouteTransactionOutcomeFor,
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
  const response = await runBrandRoute(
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
      const result = await extraction.enqueue({
        workspaceId: authorizedId,
        actorId: actor.userId,
        expectedRevision: parsed.data.expectedRevision,
        idempotencyKey: idempotencyKey(request),
        transaction: transaction!,
      });
      if (result.decision.admitted)
        return brandRouteTransactionOutcomeFor({
          value: {
            jobId: result.jobId,
            replayed: result.replayed,
            status: "queued",
          },
          cleanupReasons: result.cleanupReasons,
        });
      if (result.decision.reason === "active_job")
        return brandRouteTransactionOutcomeFor({
          failure: {
            code: "CONFLICT",
            message: "A refresh job is already queued or running.",
            status: 409,
            fields: { existingJobId: result.decision.existingJobId },
          },
          cleanupReasons: result.cleanupReasons,
        });
      return brandRouteTransactionOutcomeFor({
        failure: {
          code: "RATE_LIMITED",
          message: "Refresh rate limit reached.",
          status: 429,
          fields: {
            retryAfterSeconds: String(result.decision.retryAfterSeconds),
          },
          retryAfterSeconds: result.decision.retryAfterSeconds,
        },
        cleanupReasons: result.cleanupReasons,
      });
    },
  );
  if (response.status !== 200) return response;
  return new Response(response.body, {
    status: 202,
    statusText: "Accepted",
    headers: response.headers,
  });
}
