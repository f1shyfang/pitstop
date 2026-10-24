import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import { idempotencyKey, readJson, runBrandRoute } from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

export async function PUT(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  return runBrandRoute(request, workspaceId, "write", async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
    const body = await readJson(request);
    const parsed = z.object({ expectedRevision: z.number().int().nonnegative(), text: z.string(), audio: z.object({ assetId: z.string().uuid(), version: z.string().min(1).max(100) }).strict().nullable().optional() }).strict().safeParse(body);
    if (!parsed.success) throw new BrandError("validation", "expectedRevision and pronunciation text are required.", 422);
    if (parsed.data.audio) throw new BrandError("dependency_unavailable", "Audio association is unavailable until Creative supplies transaction-safe readiness and revocation fencing.", 503);
    return service.setPronunciation({ workspaceId: authorizedId, actorId: actor.userId, idempotencyKey: idempotencyKey(request), expectedRevision: parsed.data.expectedRevision, text: parsed.data.text, audio: parsed.data.audio, transaction });
  });
}

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  return runBrandRoute(request, workspaceId, "write", async ({ workspaceId: authorizedId, actor }, transaction, { service }) => {
    const body = await readJson(request);
    const parsed = z.object({ expectedRevision: z.number().int().nonnegative(), action: z.literal("confirm") }).strict().safeParse(body);
    if (!parsed.success) throw new BrandError("validation", "expectedRevision and action=confirm are required.", 422);
    return service.confirmPronunciation({ workspaceId: authorizedId, actorId: actor.userId, idempotencyKey: idempotencyKey(request), expectedRevision: parsed.data.expectedRevision, transaction });
  });
}
