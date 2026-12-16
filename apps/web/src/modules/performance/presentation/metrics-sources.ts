import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import { PerformanceError } from "../domain/contracts";
import {
  createPerformanceWorkspaceRoute,
  performanceIdentityPort,
} from "../infrastructure/identity-runtime";
import { createDefaultMetricsRuntime } from "../infrastructure/metrics-runtime";

const selector = z
  .object({
    provider: z.enum(["youtube", "meta"]),
    upstreamAccountId: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
  })
  .strict();
const command = z
  .object({
    state: z.enum(["active", "disabled"]),
    expectedCurrentRevision: z.number().int().nonnegative().safe(),
  })
  .strict();
function requestKey(request: Request) {
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[A-Za-z0-9._:-]{1,200}$/.test(key))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid Idempotency-Key header is required.",
    );
  return key;
}
async function respond(run: () => Promise<unknown>) {
  try {
    return Response.json(await run());
  } catch (error) {
    if (error instanceof PerformanceError)
      return Response.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
    throw error;
  }
}
export const metricsSourceHandlers = {
  list: (request: Request) =>
    respond(async () => {
      const context = await performanceIdentityPort.resolve(
        request,
        "performance:read",
        "consent-recovery",
      );
      const cursor = z
        .string()
        .uuid()
        .nullable()
        .safeParse(new URL(request.url).searchParams.get("cursor"));
      if (!cursor.success)
        throw new IdentityError("VALIDATION_ERROR", "Invalid source cursor.");
      return createDefaultMetricsRuntime().store.list(context, cursor.data);
    }),
  create: (request: Request) =>
    respond(async () => {
      const value = await readJson(request, selector);
      const context = await performanceIdentityPort.resolve(
        request,
        "performance:write",
        "analytics",
      );
      return createDefaultMetricsRuntime().store.create(
        context,
        value,
        requestKey(request),
      );
    }),
  configure: (request: Request, id?: string) =>
    respond(async () => {
      const value = await readJson(request, command);
      if (!id || !z.string().uuid().safeParse(id).success)
        throw new IdentityError("NOT_FOUND", "Source not found.");
      const context = await performanceIdentityPort.resolve(
        request,
        "performance:write",
        value.state === "active" ? "analytics" : "consent-recovery",
      );
      return createDefaultMetricsRuntime().store.configure(
        context,
        id,
        value,
        requestKey(request),
      );
    }),
  options: (request: Request) =>
    respond(async () => {
      const context = await performanceIdentityPort.resolve(
        request,
        "performance:read",
        "consent-recovery",
      );
      if (!context.transaction || !context.workspaceContext)
        throw new IdentityError("FORBIDDEN", "Current owner access required.");
      const params = new URL(request.url).searchParams;
      const provider = z
        .enum(["youtube", "meta"])
        .safeParse(params.get("provider"));
      const cursor = z
        .string()
        .uuid()
        .nullable()
        .safeParse(params.get("cursor"));
      if (!provider.success || !cursor.success)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Invalid account options request.",
        );
      const runtime = createDefaultMetricsRuntime();
      return (
        provider.data === "youtube" ? runtime.publishing : runtime.advertising
      ).listSetupOptionsForOwner({
        tx: context.transaction,
        actor: context.workspaceContext.actor,
        workspaceId: context.workspaceId,
        cursor: cursor.data,
        limit: 100,
      });
    }),
};
export function metricsSourceRoute(
  handler: (request: Request, id?: string) => Promise<Response>,
  mutation: boolean,
) {
  return async (
    request: Request,
    route: { params: Promise<{ workspaceId: string; id?: string }> },
  ) => {
    const params = await route.params;
    return createPerformanceWorkspaceRoute({
      handler,
      mutation,
      id: params.id?.toLowerCase(),
    })(request, params.workspaceId.toLowerCase());
  };
}
