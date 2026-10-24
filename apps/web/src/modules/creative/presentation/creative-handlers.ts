import { z } from "zod";
import {
  CreativeAuthorizationError,
  CreativeNotFoundError,
  CreativeUnavailableError,
  createCreativeSchema,
  createVariantSchema,
  type CreativeIdentityPort,
} from "../domain/contracts";

const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(24) }).strict();

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

async function readBoundedJson(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 64_000) throw new RangeError("Request body is too large.");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 64_000) throw new RangeError("Request body is too large.");
  return JSON.parse(body);
}

export function createCreativeCollectionHandlers(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof import("../application/creative-service").createCreativeService>;
  logError?: (error: unknown) => void;
}) {
  return {
    async GET(request: Request) {
      try {
        const principal = await dependencies.identity.resolve(request, "read");
        const url = new URL(request.url);
        const parsed = listQuerySchema.safeParse(Object.fromEntries(url.searchParams));
        if (!parsed.success) return jsonError("Invalid list query.", 400);
        const creatives = await dependencies.service.listCreatives(principal, parsed.data.limit);
        return Response.json({ creatives }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
    async POST(request: Request) {
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return jsonError(error instanceof RangeError ? error.message : "Invalid JSON body.", 400);
      }
      const parsed = createCreativeSchema.safeParse(body);
      if (!parsed.success) return jsonError("Invalid creative.", 400);
      try {
        const principal = await dependencies.identity.resolve(request, "write");
        const creative = await dependencies.service.createCreative(principal, parsed.data);
        return Response.json({ creative }, { status: 201, headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return mapError(error, dependencies.logError);
      }
    },
  };
}

export function createCreativeVariantHandler(dependencies: {
  identity: CreativeIdentityPort;
  service: ReturnType<typeof import("../application/creative-service").createCreativeService>;
  logError?: (error: unknown) => void;
}) {
  return async function POST(
    request: Request,
    context: { params: Promise<{ creativeId: string }> },
  ) {
    let body: unknown;
    try {
      body = await readBoundedJson(request);
    } catch (error) {
      return jsonError(error instanceof RangeError ? error.message : "Invalid JSON body.", 400);
    }
    const parsed = createVariantSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid variant draft.", 400);
    try {
      const principal = await dependencies.identity.resolve(request, "write");
      const { creativeId } = await context.params;
      const variant = await dependencies.service.createVariant(principal, creativeId, parsed.data);
      return Response.json({ variant }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return mapError(error, dependencies.logError);
    }
  };
}

function mapError(error: unknown, logError?: (error: unknown) => void) {
  if (error instanceof CreativeAuthorizationError) return jsonError("Workspace access denied.", 403);
  if (error instanceof CreativeNotFoundError) return jsonError("Creative not found.", 404);
  if (error instanceof CreativeUnavailableError) return jsonError("Creative is not configured.", 503);
  logError?.(error);
  return jsonError("Creative request failed.", 500);
}
