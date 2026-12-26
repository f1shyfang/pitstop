import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import {
  PerformanceError,
  type PerformanceIdentityPort,
  type PerformanceImportAuthorityPort,
  type PerformancePlacementPort,
  type PlanningHandoffPort,
  unavailableIdentity,
} from "../domain/contracts";
import {
  adjustmentsImportSchema,
  analyticsQuerySchema,
  conversionsImportSchema,
  conversionsQuerySchema,
  decisionSchema,
  idempotencyKey,
  learningRequestSchema,
  syncRequestSchema,
  touchpointsImportSchema,
  validate,
} from "../domain/validation";
import {
  currentPerformanceSourceImportScope,
  performanceIdentityPort,
} from "../infrastructure/identity-runtime";
import { performanceImportAuthority } from "../infrastructure/import-authority";
import { performancePlacementAuthority } from "../infrastructure/placement-authority";
import { performancePlanningHandoff } from "../infrastructure/planning-adapter";
import { providerCatalog } from "../infrastructure/provider-adapter";
import {
  computeLearning,
  getConsent,
  insertAdjustmentBatch,
  insertConversionBatch,
  insertTouchpointBatch,
  listDecisions,
  listLearnings,
  proposeDecision,
  queueSync,
  readAnalytics,
  readConversions,
  syncStatus,
  transitionDecision,
  updateConsent,
} from "../infrastructure/repository";

type Dependencies = {
  identity?: PerformanceIdentityPort;
  imports?: PerformanceImportAuthorityPort;
  placements?: PerformancePlacementPort;
  planningHandoff?: PlanningHandoffPort;
  logError?: (error: unknown) => void;
};

async function readBody(request: Request): Promise<unknown> {
  try {
    return await readJson(request, z.unknown());
  } catch (error) {
    if (error instanceof IdentityError)
      throw new PerformanceError("VALIDATION", error.message, error.status);
    throw error;
  }
}

async function readSignedImportBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T> {
  if (!currentPerformanceSourceImportScope(request))
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Verified source import scope is unavailable",
      503,
    );
  const maxBytes = 1_048_576;
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes))
    throw new PerformanceError("VALIDATION", "Request body is too large", 413);
  if (request.headers.has("content-encoding"))
    throw new PerformanceError(
      "VALIDATION",
      "Encoded request bodies are not supported",
      400,
    );
  const reader = request.body?.getReader();
  if (!reader)
    throw new PerformanceError("VALIDATION", "Request body is required", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new PerformanceError(
          "VALIDATION",
          "Request body is too large",
          413,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    throw new PerformanceError("VALIDATION", "Request body must be JSON", 400);
  }
  return validate(schema, payload);
}

function fail(error: unknown, logError: (error: unknown) => void): Response {
  if (error instanceof PerformanceError)
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  logError(error);
  return Response.json(
    {
      error: {
        code: "UPSTREAM_FAILED",
        message: "Performance request could not be completed",
      },
    },
    { status: 503 },
  );
}

function dateQuery(request: Request) {
  const raw = Object.fromEntries(new URL(request.url).searchParams.entries());
  return validate(analyticsQuerySchema, raw);
}

function requestKey(request: Request) {
  const value = request.headers.get("idempotency-key");
  if (!value)
    throw new PerformanceError(
      "VALIDATION",
      "Idempotency-Key header is required",
      400,
    );
  return validate(idempotencyKey, value);
}

export function createPerformanceHandlers(dependencies: Dependencies = {}) {
  const identity = dependencies.identity ?? unavailableIdentity;
  const imports = dependencies.imports ?? performanceImportAuthority;
  const logError = dependencies.logError ?? (() => undefined);
  const placements = dependencies.placements;
  const planningHandoff =
    dependencies.planningHandoff ?? performancePlanningHandoff;
  const resolve = async (
    request: Request,
    permission: "performance:read" | "performance:write" | "performance:ingest",
    needsPlan = true,
  ) => {
    const context = await identity.resolve(
      request,
      permission,
      needsPlan ? "analytics" : "consent-recovery",
    );
    if (!context.permissions.has(permission))
      throw new PerformanceError("FORBIDDEN", "Permission denied", 403);
    if (needsPlan && !context.analyticsEntitled)
      throw new PerformanceError(
        "PLAN_REQUIRED",
        "Analytics requires an eligible plan",
        402,
      );
    return context;
  };

  return {
    async analytics(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:read");
        const query = dateQuery(request);
        const result = await readAnalytics(context, query);
        return Response.json(
          {
            ...result,
            capabilities: providerCatalog.map((capability) =>
              (capability.provider === "youtube" ||
                capability.provider === "meta") &&
              result.sources.some(
                (source) =>
                  source.provider === capability.provider &&
                  source.state === "active",
              )
                ? { ...capability, configured: true, reason: undefined }
                : capability,
            ),
          },
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async summary(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:read");
        const query = dateQuery(request);
        return Response.json(await readAnalytics(context, query), {
          headers: { "cache-control": "private, no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async sync(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:write");
        const body = await readBody(request);
        const parsed = validate(syncRequestSchema, body);
        const result = await queueSync(
          context,
          parsed.sourceId,
          parsed.from,
          parsed.to,
          requestKey(request),
        );
        return Response.json(result, {
          status: 202,
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async syncRun(request: Request, id: string): Promise<Response> {
      try {
        const context = await resolve(request, "performance:read");
        return Response.json(await syncStatus(context, id), {
          headers: { "cache-control": "private, no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async importConversions(request: Request): Promise<Response> {
      try {
        const body = await readSignedImportBody(
          request,
          conversionsImportSchema,
        );
        const grant = await imports.authorize(
          request,
          "conversions",
          body.sourceId,
        );
        const context = grant.context;
        if (
          !context.analyticsEntitled ||
          !context.permissions.has("performance:ingest")
        )
          throw new PerformanceError(
            "PLAN_REQUIRED",
            "Conversion ingestion is unavailable",
            402,
          );
        const result = await insertConversionBatch({
          context,
          sourceId: grant.sourceId,
          namespaceId: grant.tokenNamespaceId,
          consentGeneration: grant.consentGeneration,
          attributionAllowed: grant.attributionAllowed,
          items: body.items,
          idempotencyKey: requestKey(request),
        });
        return Response.json(result, {
          status: 202,
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async conversions(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:read");
        const raw = Object.fromEntries(
          new URL(request.url).searchParams.entries(),
        );
        const query = validate(conversionsQuerySchema, raw);
        return Response.json(
          await readConversions(context, query.from, query.to),
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async importAdjustments(request: Request): Promise<Response> {
      try {
        const body = await readSignedImportBody(
          request,
          adjustmentsImportSchema,
        );
        const grant = await imports.authorize(
          request,
          "adjustments",
          body.sourceId,
        );
        if (
          !grant.context.analyticsEntitled ||
          !grant.context.permissions.has("performance:ingest")
        )
          throw new PerformanceError(
            "FORBIDDEN",
            "Revenue adjustment ingestion is unavailable",
            403,
          );
        const result = await insertAdjustmentBatch({
          context: grant.context,
          sourceId: grant.sourceId,
          items: body.items,
          idempotencyKey: requestKey(request),
        });
        return Response.json(result, {
          status: 202,
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async importTouchpoints(request: Request): Promise<Response> {
      try {
        const body = await readSignedImportBody(
          request,
          touchpointsImportSchema,
        );
        const grant = await imports.authorize(
          request,
          "touchpoints",
          body.sourceId,
        );
        if (
          !grant.attributionAllowed ||
          !grant.tokenNamespaceId ||
          !grant.context.analyticsEntitled ||
          !grant.context.permissions.has("performance:ingest")
        )
          throw new PerformanceError(
            "FORBIDDEN",
            "Attribution import is not authorized",
            403,
          );
        if (!placements)
          throw new PerformanceError(
            "UPSTREAM_FAILED",
            "Placement authority is not configured",
            503,
          );
        await placements.assertPlacements(
          grant.context,
          grant.sourceId,
          body.items.map(({ placementId, clickedAt }) => ({
            placementId,
            clickedAt,
          })),
        );
        const result = await insertTouchpointBatch({
          context: grant.context,
          sourceId: grant.sourceId,
          namespaceId: grant.tokenNamespaceId,
          consentGeneration: grant.consentGeneration,
          items: body.items,
          coverage: body.coverage,
          idempotencyKey: requestKey(request),
        });
        return Response.json(result, {
          status: 202,
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async createLearning(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:write");
        const body = validate(learningRequestSchema, await readBody(request));
        return Response.json(
          await computeLearning(context, {
            from: body.from,
            to: body.to,
            platform: body.platform,
            dimension: body.dimension,
          }),
          { status: 201, headers: { "cache-control": "no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async learnings(request: Request): Promise<Response> {
      try {
        return Response.json(
          await listLearnings(await resolve(request, "performance:read")),
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async createDecision(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:write");
        const body = validate(
          z.object({ learningId: z.string().uuid() }).strict(),
          await readBody(request),
        );
        return Response.json(await proposeDecision(context, body.learningId), {
          status: 201,
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
    async decisions(request: Request): Promise<Response> {
      try {
        return Response.json(
          await listDecisions(await resolve(request, "performance:read")),
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async updateDecision(request: Request, id: string): Promise<Response> {
      try {
        const context = await resolve(request, "performance:write");
        const body = validate(
          z.union([
            decisionSchema
              .extend({ state: z.enum(["accepted", "dismissed"]) })
              .strict(),
            decisionSchema
              .extend({
                state: z.literal("resume"),
                review: z.string().regex(/^[a-f0-9]{64}$/u),
              })
              .strict(),
          ]),
          await readBody(request),
        );
        return Response.json(
          await transitionDecision(
            context,
            id,
            body.expectedVersion,
            body.state,
            planningHandoff,
            body.state === "resume" ? body.review : undefined,
          ),
          { headers: { "cache-control": "no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async consent(request: Request): Promise<Response> {
      try {
        return Response.json(
          await getConsent(await resolve(request, "performance:read", false)),
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async updateConsent(request: Request): Promise<Response> {
      try {
        const body = validate(
          z.object({ enabled: z.boolean() }).strict(),
          await readBody(request),
        );
        const context = await resolve(
          request,
          "performance:write",
          body.enabled,
        );
        return Response.json(await updateConsent(context, body.enabled), {
          headers: { "cache-control": "no-store" },
        });
      } catch (error) {
        return fail(error, logError);
      }
    },
  };
}

export const performanceHandlers = createPerformanceHandlers({
  identity: performanceIdentityPort,
  placements: performancePlacementAuthority,
});
