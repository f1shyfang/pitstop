import { z } from "zod";
import { CreativeAuthorizationError, CreativeNotFoundError, type CreativeIdentityPort, type CreativeTransaction } from "../domain/contracts";
import { createMediaService, MediaValidationError, type MediaUploadRepository, type UploadContext } from "../application/media-service";
import { createMediaSetService, MediaSetConflictError, MediaSetNotFoundError, MediaSetValidationError, type MediaSetRepository } from "../application/media-set-service";
import { createPersonaService, PersonaConflictError, PersonaNotFoundError, PersonaValidationError, type PersonaRepository } from "../application/persona-service";

const contextSchema = z.enum(["library", "composer", "custom", "ai_reference", "persona_base", "product_image", "slideshow_member", "demo_video"]);
const mediaKindSchema = z.enum(["image", "video"]);
const uuid = z.string().uuid();

async function jsonBody(request: Request, max = 8_000) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > max) throw new RangeError("Request body is too large.");
  if (!request.body) throw new SyntaxError("Missing request body.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw new RangeError("Request body is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function errorResponse(error: unknown, logError?: (error: unknown) => void) {
  if (error instanceof SyntaxError || error instanceof RangeError) return Response.json({ error: "invalid_request" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  if (error instanceof CreativeAuthorizationError) return Response.json({ error: "forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (error instanceof CreativeNotFoundError) return Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (error instanceof MediaValidationError) {
    const status = error.code === "not_found" ? 404 : error.code.includes("in_progress") || error.code === "not_finalizable" ? 409 : 400;
    return Response.json({ error: error.code, message: error.message }, { status, headers: { "Cache-Control": "no-store" } });
  }
  if (error instanceof MediaSetNotFoundError || error instanceof PersonaNotFoundError) return Response.json({ error: "not_found" }, { status: 404 });
  if (error instanceof MediaSetConflictError || error instanceof PersonaConflictError) return Response.json({ error: "conflict", message: error.message }, { status: 409 });
  if (error instanceof MediaSetValidationError || error instanceof PersonaValidationError) return Response.json({ error: "invalid_input", message: error.message }, { status: 400 });
  logError?.(error);
  return Response.json({ error: "creative_request_failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
}

export function createMediaHandlers(dependencies: {
  identity: CreativeIdentityPort;
  media: Omit<Parameters<typeof createMediaService>[0], "repository">;
  mediaRepository: (tx: CreativeTransaction) => MediaUploadRepository;
  setRepository: (tx: CreativeTransaction) => MediaSetRepository;
  personaRepository: (tx: CreativeTransaction) => PersonaRepository;
  logError?: (error: unknown) => void;
}) {
  const wrap = async (fn: () => Promise<Response>) => {
    try { return await fn(); } catch (error) { return errorResponse(error, dependencies.logError); }
  };
  const scopedMediaRepository = (request: Request): MediaUploadRepository => ({
    async createStaging(input) {
      return dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId || principal.actorId !== input.actorId) throw new MediaValidationError("not_found", "Upload not found.");
        return dependencies.mediaRepository(tx).createStaging({ ...input, workspaceId: principal.workspaceId, actorId: principal.actorId });
      });
    },
    async getStaging(input) {
      return dependencies.identity.withWorkspaceRead(request, async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId) return null;
        return dependencies.mediaRepository(tx).getStaging({ workspaceId: principal.workspaceId, uploadId: input.uploadId });
      });
    },
    async claimFinalize(input) {
      return dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId) return false;
        return dependencies.mediaRepository(tx).claimFinalize({ workspaceId: principal.workspaceId, uploadId: input.uploadId });
      });
    },
    async markReady(input) {
      return dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId) throw new MediaValidationError("not_found", "Upload not found.");
        return dependencies.mediaRepository(tx).markReady({ ...input, workspaceId: principal.workspaceId });
      });
    },
    async markRejected(input) {
      return dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId) return;
        return dependencies.mediaRepository(tx).markRejected({ ...input, workspaceId: principal.workspaceId });
      });
    },
  });
  return {
    uploads: {
      async POST(request: Request) {
        return wrap(async () => {
          const parsed = z.object({ context: contextSchema, declaredBytes: z.number().int().positive().max(52_428_800) }).strict().safeParse(await jsonBody(request, 2_000));
          if (!parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const principal = await dependencies.identity.withWorkspaceRead(request, async (actor) => actor);
          const media = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const result = await media.beginUpload({ ...principal, context: parsed.data.context as UploadContext, declaredBytes: parsed.data.declaredBytes });
          return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
        });
      },
    },
    finalize: {
      async POST(request: Request, context: { params: Promise<{ mediaId: string }> }) {
        return wrap(async () => {
          const parsed = z.object({ uploadToken: z.string().min(1).max(4096) }).strict().safeParse(await jsonBody(request, 5_000));
          const { mediaId } = await context.params;
          if (!uuid.safeParse(mediaId).success || !parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const workspaceId = await dependencies.identity.withWorkspaceRead(request, async (principal) => principal.workspaceId);
          const mediaService = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const media = await mediaService.finalizeUpload({ workspaceId, uploadId: mediaId, uploadToken: parsed.data.uploadToken });
          return Response.json({ media }, { headers: { "Cache-Control": "no-store" } });
        });
      },
    },
    access: {
      async GET(request: Request, context: { params: Promise<{ mediaId: string }> }) {
        return wrap(async () => {
          const { mediaId } = await context.params;
          if (!uuid.safeParse(mediaId).success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const workspaceId = await dependencies.identity.withWorkspaceRead(request, async (principal) => principal.workspaceId);
          const mediaService = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const access = await mediaService.issueRead({ workspaceId, uploadId: mediaId });
          return Response.json(access, { headers: { "Cache-Control": "no-store" } });
        });
      },
    },
    sets: {
      async POST(request: Request) {
        return wrap(async () => {
          const parsed = z.object({ name: z.string().trim().min(1).max(200), mediaType: mediaKindSchema, mediaIds: z.array(uuid).max(100).default([]) }).strict().safeParse(await jsonBody(request));
          if (!parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const set = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).create(principal, parsed.data));
          return Response.json({ set }, { status: 201, headers: { "Cache-Control": "no-store" } });
        });
      },
      async GET(request: Request) {
        return wrap(async () => {
          const url = new URL(request.url);
          const setId = url.searchParams.get("id");
          if (setId) {
            if (!uuid.safeParse(setId).success) return Response.json({ error: "invalid_input" }, { status: 400 });
            const set = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
              createMediaSetService(dependencies.setRepository(tx)).get(principal, setId));
            return Response.json({ set }, { headers: { "Cache-Control": "no-store" } });
          }
          const limit = Number(url.searchParams.get("limit") ?? 100);
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return Response.json({ error: "invalid_input" }, { status: 400 });
          const sets = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).list(principal, limit));
          return Response.json({ sets }, { headers: { "Cache-Control": "no-store" } });
        });
      },
      async PATCH(request: Request, context: { params: Promise<{ setId: string }> }) {
        return wrap(async () => {
          const parsed = z.object({ expectedVersion: z.number().int().positive(), mediaIds: z.array(uuid).max(100) }).strict().safeParse(await jsonBody(request));
          const { setId } = await context.params;
          if (!uuid.safeParse(setId).success || !parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const set = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).replaceMembers(principal, { setId, ...parsed.data }));
          return Response.json({ set }, { headers: { "Cache-Control": "no-store" } });
        });
      },
    },
    personas: {
      async POST(request: Request) {
        return wrap(async () => {
          const parsed = z.object({
            name: z.string().trim().min(1).max(200),
            attributes: z.object({ gender: z.enum(["Woman", "Man", "Non-binary"]).optional(), age: z.number().int().min(18).max(60).optional(), source: z.enum(["generate", "upload", "gallery"]).optional(), details: z.string().max(10_000).optional() }).strict().default({}),
          }).strict().safeParse(await jsonBody(request));
          if (!parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).create(principal, parsed.data));
          return Response.json({ persona }, { status: 201, headers: { "Cache-Control": "no-store" } });
        });
      },
      async GET(request: Request, context?: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          if (!context) {
            const limit = Number(new URL(request.url).searchParams.get("limit") ?? 100);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return Response.json({ error: "invalid_input" }, { status: 400 });
            const personas = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
              createPersonaService(dependencies.personaRepository(tx)).list(principal, limit));
            return Response.json({ personas, training: "Training is unavailable until a verified provider is configured." }, { headers: { "Cache-Control": "no-store" } });
          }
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const persona = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).get(principal, personaId));
          return Response.json({ persona, training: "Training is unavailable until a verified provider is configured." }, { headers: { "Cache-Control": "no-store" } });
        });
      },
      async PATCH(request: Request, context: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          const parsed = z.object({
            expectedVersion: z.number().int().positive(), name: z.string().trim().min(1).max(200),
            attributes: z.object({ gender: z.enum(["Woman", "Man", "Non-binary"]).optional(), age: z.number().int().min(18).max(60).optional(), source: z.enum(["generate", "upload", "gallery"]).optional(), details: z.string().max(10_000).optional() }).strict(),
          }).strict().safeParse(await jsonBody(request));
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success || !parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).update(principal, { personaId, ...parsed.data }));
          return Response.json({ persona }, { headers: { "Cache-Control": "no-store" } });
        });
      },
      async confirmBase(request: Request, context: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          const parsed = z.object({ expectedVersion: z.number().int().positive(), mediaId: uuid, mediaVersion: z.number().int().positive() }).strict().safeParse(await jsonBody(request));
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success || !parsed.success) return Response.json({ error: "invalid_input" }, { status: 400 });
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).confirmBase(principal, { personaId, ...parsed.data }));
          return Response.json({ persona, training: "Training is unavailable until a verified provider is configured." }, { headers: { "Cache-Control": "no-store" } });
        });
      },
    },
  };
}
