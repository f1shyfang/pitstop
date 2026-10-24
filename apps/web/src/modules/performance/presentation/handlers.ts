import { z } from "zod";
import {
  PerformanceError,
  type PerformanceIdentityPort,
  type PerformanceImportAuthorityPort,
  type PerformancePlacementPort,
  unavailableIdentity,
  unavailableImportAuthority,
} from "../domain/contracts";
import {
  analyticsQuerySchema,
  conversionsImportSchema,
  conversionsQuerySchema,
  decisionSchema,
  idempotencyKey,
  touchpointsImportSchema,
  validate,
} from "../domain/validation";
import { providerCatalog } from "../infrastructure/provider-adapter";
import {
  computeLearning,
  getConsent,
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
  logError?: (error: unknown) => void;
};

const maxBodyBytes = 1_000_000;
async function readBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > maxBodyBytes)
    throw new PerformanceError("VALIDATION", "Request body is too large", 413);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > maxBodyBytes)
    throw new PerformanceError("VALIDATION", "Request body is too large", 413);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new PerformanceError("VALIDATION", "Request body must be JSON", 400);
  }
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
  const imports = dependencies.imports ?? unavailableImportAuthority;
  const logError = dependencies.logError ?? (() => undefined);
  const placements = dependencies.placements;
  const resolve = async (
    request: Request,
    permission: "performance:read" | "performance:write" | "performance:ingest",
    needsPlan = true,
  ) => {
    const context = await identity.resolve(request, permission);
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
          { ...result, capabilities: providerCatalog },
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
        const parsed = validate(
          analyticsQuerySchema.extend({ sourceId: z.string().uuid() }).strict(),
          body,
        );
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
        const grant = await imports.authorize(request, "conversions");
        const body = validate(conversionsImportSchema, await readBody(request));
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
    async importTouchpoints(request: Request): Promise<Response> {
      try {
        const grant = await imports.authorize(request, "touchpoints");
        const body = validate(touchpointsImportSchema, await readBody(request));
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
        await Promise.all(
          body.items.map((item) =>
            placements.assertPlacement(grant.context, item.placementId),
          ),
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
        const body = validate(
          analyticsQuerySchema
            .extend({
              platform: z.enum([
                "tiktok",
                "instagram",
                "youtube",
                "linkedin",
                "meta",
              ]),
              dimension: z.enum(["campaignId", "formatId", "avatarId"]),
            })
            .strict(),
          await readBody(request),
        );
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
          decisionSchema
            .extend({ state: z.enum(["accepted", "dismissed"]) })
            .strict(),
          await readBody(request),
        );
        return Response.json(
          await transitionDecision(
            context,
            id,
            body.expectedVersion,
            body.state,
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
          await getConsent(await resolve(request, "performance:read")),
          { headers: { "cache-control": "private, no-store" } },
        );
      } catch (error) {
        return fail(error, logError);
      }
    },
    async updateConsent(request: Request): Promise<Response> {
      try {
        const context = await resolve(request, "performance:write");
        const body = validate(
          z.object({ enabled: z.boolean() }).strict(),
          await readBody(request),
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

export const performanceHandlers = createPerformanceHandlers();
