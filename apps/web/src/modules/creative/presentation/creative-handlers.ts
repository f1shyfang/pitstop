import { z } from "zod";
import {
  UnsupportedLanguageOption,
  UnsupportedWritingLanguage,
} from "../application/writing-language";
import {
  CreativeAuthorizationError,
  CreativeConflictError,
  type CreativeIdentityPort,
  CreativeNotFoundError,
  CreativeUnavailableError,
  createCreativeSchema,
  createVariantSchema,
} from "../domain/contracts";
import {
  errorResponse,
  MEDIA_SELECTION_MAX_BYTES,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(24),
    search: z.string().max(200).optional(),
    cursor: z.string().max(1024).optional(),
    kind: z.enum(["image", "video", "slideshow"]).optional(),
    formatKey: z.string().max(120).optional(),
  })
  .strict();
const titlePatchSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    title: z.string().trim().min(1).max(200),
  })
  .strict();
const archiveSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();

function jsonError(message: string, status: number) {
  const code =
    status === 400
      ? "VALIDATION_ERROR"
      : status === 403
        ? "FORBIDDEN"
        : "INTERNAL_ERROR";
  return errorResponse(code, message, status);
}

function decodeCursor(
  value: string | undefined,
): { createdAt: string; id: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { createdAt?: unknown; id?: unknown };
    if (
      typeof parsed.createdAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(parsed.id)
    )
      return undefined;
    return {
      createdAt: new Date(parsed.createdAt).toISOString(),
      id: parsed.id,
    };
  } catch {
    return undefined;
  }
}

function encodeCursor(cursor: { createdAt: string; id: string } | null) {
  return cursor
    ? Buffer.from(JSON.stringify(cursor)).toString("base64url")
    : null;
}

export function createCreativeCollectionHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<
    typeof import("../application/creative-service").createCreativeService
  >;
  logError?: (error: unknown) => void;
}) {
  return {
    async GET(request: Request) {
      try {
        const url = new URL(request.url);
        const parsed = listQuerySchema.safeParse(
          Object.fromEntries(url.searchParams),
        );
        if (!parsed.success) return jsonError("Invalid list query.", 400);
        const cursor = parsed.data.cursor
          ? decodeCursor(parsed.data.cursor)
          : undefined;
        if (parsed.data.cursor && !cursor)
          return jsonError("Invalid list cursor.", 400);
        const result = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.listCreatives(tx, principal, {
              limit: parsed.data.limit,
              search: parsed.data.search,
              kind: parsed.data.kind,
              formatKey: parsed.data.formatKey,
              cursor,
            }),
        );
        return successResponse({
          creatives: result.creatives,
          nextCursor: encodeCursor(result.nextCursor),
        });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POST(request: Request) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          jsonError("Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return jsonError(
          error instanceof Error &&
            error.message === "Request body is too large."
            ? error.message
            : "Invalid JSON body.",
          400,
        );
      }
      const parsed = createCreativeSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid creative.", 400);
      try {
        const creative = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.createCreative(tx, principal, parsed.data),
        );
        return successResponse({ creative }, 201);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async PATCH(
      request: Request,
      context: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          jsonError("Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch {
        return jsonError("Invalid JSON body.", 400);
      }
      const parsed = titlePatchSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid creative update.", 400);
      try {
        const { creativeId } = await context.params;
        const creative = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.updateCreativeTitle(
              tx,
              principal,
              creativeId,
              parsed.data.expectedVersion,
              parsed.data.title,
            ),
        );
        return successResponse({ creative });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async detailGET(
      request: Request,
      context: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        const { creativeId } = await context.params;
        const creative = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.getCreative(tx, principal, creativeId),
        );
        return successResponse({ creative });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async DELETE(
      request: Request,
      context: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          jsonError("Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request, 4_000);
      } catch {
        return jsonError("Invalid archive request.", 400);
      }
      const parsed = archiveSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid archive request.", 400);
      try {
        const { creativeId } = await context.params;
        const creative = await dependencies.identity.withWorkspaceMutation(
          request,
          "owner",
          (principal, tx) =>
            dependencies.service.archiveCreative(
              tx,
              principal,
              creativeId,
              parsed.data.expectedVersion,
            ),
        );
        return successResponse({ creative });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
  };
}

const initialVariantSchema = createVariantSchema.safeExtend({
  creative: createCreativeSchema.safeExtend({
    origin: z
      .strictObject({ source: z.literal("studio") })
      .default({ source: "studio" }),
  }),
  parentVariantId: z.never().optional(),
});

export function createCreativeVariantHandler(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<
    typeof import("../application/creative-service").createCreativeService
  >;
  logError?: (error: unknown) => void;
}) {
  return {
    async GET(
      request: Request,
      context: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        const { creativeId } = await context.params;
        const variants = await dependencies.identity.withWorkspaceRead(
          request,
          (principal, tx) =>
            dependencies.service.listVariants(tx, principal, creativeId),
        );
        return successResponse({ variants });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POST(
      request: Request,
      context?: { params: Promise<{ creativeId: string }> },
    ) {
      try {
        dependencies.identity.guardMutation(request);
      } catch (error) {
        return (
          sharedIdentityErrorResponse(error) ??
          jsonError("Mutation request was rejected.", 403)
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(request, MEDIA_SELECTION_MAX_BYTES);
      } catch (error) {
        return jsonError(
          error instanceof Error &&
            error.message === "Request body is too large."
            ? error.message
            : "Invalid JSON body.",
          400,
        );
      }
      // First saves are one mutation so a rejected language or stale source
      // cannot leave an empty creative or its audit event in the Library.
      if (!context) {
        const parsed = initialVariantSchema.safeParse(body);
        if (!parsed.success) return jsonError("Invalid initial draft.", 400);
        const { creative: parent, ...draft } = parsed.data;
        try {
          const result = await dependencies.identity.withWorkspaceMutation(
            request,
            "member",
            async (principal, tx) => {
              const creative = await dependencies.service.createCreative(
                tx,
                principal,
                parent,
              );
              const variant = await dependencies.service.createVariant(
                tx,
                principal,
                creative.id,
                draft,
              );
              return { creative, variant };
            },
          );
          return successResponse(result, 201);
        } catch (error) {
          return mapError(error, dependencies.logError);
        }
      }
      const parsed = createVariantSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid variant draft.", 400);
      try {
        const { creativeId } = await context.params;
        const variant = await dependencies.identity.withWorkspaceMutation(
          request,
          "member",
          (principal, tx) =>
            dependencies.service.createVariant(
              tx,
              principal,
              creativeId,
              parsed.data,
            ),
        );
        return successResponse({ variant }, 201);
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
  };
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  const sharedError = sharedIdentityErrorResponse(error);
  if (sharedError) return sharedError;
  if (
    error instanceof UnsupportedWritingLanguage ||
    error instanceof UnsupportedLanguageOption
  )
    return jsonError(error.message, 400);
  if (error instanceof CreativeAuthorizationError)
    return errorResponse("FORBIDDEN", "Workspace access denied.", 403);
  if (error instanceof CreativeNotFoundError)
    return errorResponse("NOT_FOUND", "Creative not found.", 404);
  if (error instanceof CreativeConflictError)
    return errorResponse("CONFLICT", error.message, 409);
  if (error instanceof CreativeUnavailableError)
    return errorResponse(
      "PROVIDER_UNAVAILABLE",
      "Creative is not configured.",
      503,
    );
  logError?.(error);
  return errorResponse("INTERNAL_ERROR", "Creative request failed.", 500);
}
