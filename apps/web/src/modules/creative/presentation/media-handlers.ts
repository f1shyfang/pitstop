import { z } from "zod";
import { BoundedBodyError, errorResponse as httpError, readBoundedJson, successResponse } from "./http-utils";
import { CreativeAuthorizationError, CreativeNotFoundError, CreativeUnavailableError, type CreativeIdentityPort, type CreativeTransaction } from "../domain/contracts";
import { createMediaService, MediaValidationError, type MediaUploadRepository, type UploadContext } from "../application/media-service";
import { createMediaSetService, MediaSetConflictError, MediaSetNotFoundError, MediaSetValidationError, type MediaSetRepository } from "../application/media-set-service";
import { createPersonaService, PersonaConflictError, PersonaNotFoundError, PersonaValidationError, type PersonaRepository } from "../application/persona-service";

const contextSchema = z.enum(["library", "composer", "custom", "ai_reference", "persona_base", "product_image", "slideshow_member", "demo_video", "pronunciation_audio"]);
const mediaKindSchema = z.enum(["image", "video"]);
const uuid = z.string().uuid();
const setMemberSchema = z.object({ mediaId: uuid, mediaVersion: z.number().int().positive(), position: z.number().int().min(0).max(99) }).strict();

function mapError(error: unknown, logError?: (error: unknown) => void) {
  if (error instanceof SyntaxError || error instanceof RangeError || error instanceof BoundedBodyError) return httpError("INVALID_REQUEST", "The request is invalid or too large.", 400);
  if (error instanceof CreativeAuthorizationError) return httpError("FORBIDDEN", "Workspace access denied.", 403);
  if (error instanceof CreativeNotFoundError) return httpError("NOT_FOUND", "The requested resource was not found.", 404);
  if (error instanceof CreativeUnavailableError) return httpError("SERVICE_UNAVAILABLE", error.message, 503);
  if (error instanceof MediaValidationError) {
    const status = error.code === "not_found" ? 404 : error.code.includes("in_progress") || error.code === "not_finalizable" ? 409 : 400;
    return httpError(error.code.toUpperCase(), error.message, status);
  }
  if (error instanceof MediaSetNotFoundError || error instanceof PersonaNotFoundError) return httpError("NOT_FOUND", "The requested resource was not found.", 404);
  if (error instanceof MediaSetConflictError || error instanceof PersonaConflictError) return httpError("CONFLICT", error.message, 409);
  if (error instanceof MediaSetValidationError || error instanceof PersonaValidationError) return httpError("INVALID_INPUT", error.message, 400);
  logError?.(error);
  return httpError("INTERNAL_ERROR", "Creative request failed.", 500);
}

export function createMediaHandlers(dependencies: {
  identity: CreativeIdentityPort;
  media: Omit<Parameters<typeof createMediaService>[0], "repository">;
  mediaAvailable?: boolean;
  mediaRepository: (tx: CreativeTransaction) => MediaUploadRepository;
  setRepository: (tx: CreativeTransaction) => MediaSetRepository;
  personaRepository: (tx: CreativeTransaction) => PersonaRepository;
  logError?: (error: unknown) => void;
}) {
  const mediaDto = (media: {
    id: string;
    status: string;
    version: number;
    context: UploadContext;
    mime?: string;
    byteSize?: number;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    checksumSha256?: string;
  }) => ({
    id: media.id,
    context: media.context,
    mimeType: media.mime ?? "",
    bytes: media.byteSize ?? 0,
    mediaType: media.mime?.startsWith("image/") ? "image" : media.mime?.startsWith("audio/") ? "audio" : "video",
    status: media.status,
    version: media.version,
    width: media.width,
    height: media.height,
    durationMs: media.durationMs,
    checksumSha256: media.checksumSha256,
  });
  const wrap = async (fn: () => Promise<Response>) => {
    try { return await fn(); } catch (error) { return mapError(error, dependencies.logError); }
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
    async listReady(input) {
      return dependencies.identity.withWorkspaceRead(request, async (principal, tx) => {
        if (principal.workspaceId !== input.workspaceId) return [];
        return dependencies.mediaRepository(tx).listReady({ ...input, workspaceId: principal.workspaceId });
      });
    },
  });
  return {
    mediaCollection: {
      async GET(request: Request) {
        return wrap(async () => {
          const url = new URL(request.url);
          const limit = Number(url.searchParams.get("limit") ?? 24);
          const cursor = url.searchParams.get("cursor") ?? undefined;
          const search = url.searchParams.get("search") ?? undefined;
          const contextValue = url.searchParams.get("context") ?? undefined;
          const context = contextValue ? contextSchema.safeParse(contextValue) : undefined;
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (search?.length ?? 0) > 200 || (context && !context.success)) return httpError("INVALID_INPUT", "Invalid media list query.", 400);
          const result = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
            createMediaService({ ...dependencies.media, repository: dependencies.mediaRepository(tx) }).listReady({ workspaceId: principal.workspaceId, limit, cursor, search, context: context?.data }));
          return successResponse({ media: result.media.map(mediaDto), nextCursor: result.nextCursor });
        });
      },
    },
    uploads: {
      async POST(request: Request) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          if (dependencies.mediaAvailable === false) return httpError("SERVICE_UNAVAILABLE", "Private media upload is not configured.", 503);
          const parsed = z.object({ context: contextSchema, declaredBytes: z.number().int().positive().max(104_857_600) }).strict().safeParse(await readBoundedJson(request, 2_000));
          if (!parsed.success) return httpError("INVALID_INPUT", "Invalid upload request.", 400);
          const principal = await dependencies.identity.withWorkspaceRead(request, async (actor) => actor);
          const media = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const result = await media.beginUpload({ ...principal, context: parsed.data.context as UploadContext, declaredBytes: parsed.data.declaredBytes });
          return successResponse(result, 201);
        });
      },
    },
    finalize: {
      async POST(request: Request, context: { params: Promise<{ mediaId: string }> }) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({ uploadToken: z.string().min(1).max(4096) }).strict().safeParse(await readBoundedJson(request, 5_000));
          const { mediaId } = await context.params;
          if (dependencies.mediaAvailable === false) return httpError("SERVICE_UNAVAILABLE", "Private media upload is not configured.", 503);
          if (!uuid.safeParse(mediaId).success || !parsed.success) return httpError("INVALID_INPUT", "Invalid finalize request.", 400);
          const workspaceId = await dependencies.identity.withWorkspaceRead(request, async (principal) => principal.workspaceId);
          const mediaService = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const media = await mediaService.finalizeUpload({ workspaceId, uploadId: mediaId, uploadToken: parsed.data.uploadToken });
          if (!media) throw new MediaValidationError("not_ready", "Verified media is unavailable.");
          return successResponse({ media: mediaDto(media) });
        });
      },
    },
    access: {
      async GET(request: Request, context: { params: Promise<{ mediaId: string }> }) {
        return wrap(async () => {
          const { mediaId } = await context.params;
          if (dependencies.mediaAvailable === false) return httpError("SERVICE_UNAVAILABLE", "Private media access is not configured.", 503);
          if (!uuid.safeParse(mediaId).success) return httpError("INVALID_INPUT", "Invalid media ID.", 400);
          const workspaceId = await dependencies.identity.withWorkspaceRead(request, async (principal) => principal.workspaceId);
          const mediaService = createMediaService({ ...dependencies.media, repository: scopedMediaRepository(request) });
          const access = await mediaService.issueRead({ workspaceId, uploadId: mediaId });
          return successResponse(access);
        });
      },
    },
    sets: {
      async POST(request: Request) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({ name: z.string().trim().min(1).max(200), mediaType: mediaKindSchema, members: z.array(setMemberSchema).max(100).default([]) }).strict().safeParse(await readBoundedJson(request));
          if (!parsed.success) return httpError("INVALID_INPUT", "Invalid set request.", 400);
          const set = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).create(principal, parsed.data));
          return successResponse({ set }, 201);
        });
      },
      async GET(request: Request) {
        return wrap(async () => {
          const url = new URL(request.url);
          const setId = url.searchParams.get("id");
          if (setId) {
            if (!uuid.safeParse(setId).success) return httpError("INVALID_INPUT", "Invalid set ID.", 400);
            const set = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
              createMediaSetService(dependencies.setRepository(tx)).get(principal, setId));
            return successResponse({ set });
          }
          const limit = Number(url.searchParams.get("limit") ?? 100);
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return httpError("INVALID_INPUT", "Invalid set list query.", 400);
          const sets = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).list(principal, limit));
          return successResponse({ sets });
        });
      },
      async PATCH(request: Request, context: { params: Promise<{ setId: string }> }) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({ expectedVersion: z.number().int().positive(), members: z.array(setMemberSchema).max(100), name: z.string().trim().min(1).max(200).optional() }).strict().safeParse(await readBoundedJson(request));
          const { setId } = await context.params;
          if (!uuid.safeParse(setId).success || !parsed.success) return httpError("INVALID_INPUT", "Invalid set update.", 400);
          const set = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createMediaSetService(dependencies.setRepository(tx)).replaceMembers(principal, { setId, ...parsed.data }));
          return successResponse({ set });
        });
      },
    },
    personas: {
      async POST(request: Request) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({
            name: z.string().trim().min(1).max(200),
            attributes: z.object({ gender: z.enum(["Woman", "Man", "Non-binary"]).optional(), age: z.number().int().min(18).max(60).optional(), source: z.enum(["generate", "upload", "gallery"]).optional(), details: z.string().max(10_000).optional() }).strict().default({}),
          }).strict().safeParse(await readBoundedJson(request));
          if (!parsed.success) return httpError("INVALID_INPUT", "Invalid persona draft.", 400);
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).create(principal, parsed.data));
          return successResponse({ persona }, 201);
        });
      },
      async GET(request: Request, context?: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          if (!context) {
            const limit = Number(new URL(request.url).searchParams.get("limit") ?? 100);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return httpError("INVALID_INPUT", "Invalid persona list query.", 400);
            const personas = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
              createPersonaService(dependencies.personaRepository(tx)).list(principal, limit));
            return successResponse({ personas, training: { available: false, reason: "Training is unavailable until a verified provider is configured." } });
          }
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success) return httpError("INVALID_INPUT", "Invalid persona ID.", 400);
          const persona = await dependencies.identity.withWorkspaceRead(request, async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).get(principal, personaId));
          return successResponse({ persona, training: { available: false, reason: "Training is unavailable until a verified provider is configured." } });
        });
      },
      async PATCH(request: Request, context: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({
            expectedVersion: z.number().int().positive(), name: z.string().trim().min(1).max(200),
            attributes: z.object({ gender: z.enum(["Woman", "Man", "Non-binary"]).optional(), age: z.number().int().min(18).max(60).optional(), source: z.enum(["generate", "upload", "gallery"]).optional(), details: z.string().max(10_000).optional() }).strict(),
          }).strict().safeParse(await readBoundedJson(request));
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success || !parsed.success) return httpError("INVALID_INPUT", "Invalid persona update.", 400);
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).update(principal, { personaId, ...parsed.data }));
          return successResponse({ persona });
        });
      },
      async confirmBase(request: Request, context: { params: Promise<{ personaId: string }> }) {
        return wrap(async () => {
          try { dependencies.identity.guardMutation(request); } catch { return httpError("MUTATION_REJECTED", "Mutation request was rejected.", 403); }
          const parsed = z.object({ expectedVersion: z.number().int().positive(), mediaId: uuid, mediaVersion: z.number().int().positive() }).strict().safeParse(await readBoundedJson(request));
          const { personaId } = await context.params;
          if (!uuid.safeParse(personaId).success || !parsed.success) return httpError("INVALID_INPUT", "Invalid base review.", 400);
          const persona = await dependencies.identity.withWorkspaceMutation(request, "member", async (principal, tx) =>
            createPersonaService(dependencies.personaRepository(tx)).confirmBase(principal, { personaId, ...parsed.data }));
          return successResponse({ persona, training: { available: false, reason: "Training is unavailable until a verified provider is configured." } });
        });
      },
    },
  };
}
