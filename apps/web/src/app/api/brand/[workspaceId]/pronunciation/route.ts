import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

export async function PUT(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { service, mediaService },
    ) => {
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          text: z.string(),
          audio: z
            .object({
              assetId: z.string().uuid(),
              expectedAssetVersion: z.string().min(1).max(160).optional(),
            })
            .strict()
            .nullable()
            .optional(),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision and pronunciation text are required.",
          400,
        );
      const context = {
        transaction: transaction!,
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: idempotencyKey(request),
        expectedRevision: parsed.data.expectedRevision,
      };
      if (parsed.data.audio) {
        if (!mediaService)
          throw new BrandError(
            "dependency_unavailable",
            "Pronunciation audio is unavailable until Creative media access is configured.",
            503,
          );
        const receipt = await mediaService.setPronunciationAudio(context, {
          expectedRevision: parsed.data.expectedRevision,
          text: parsed.data.text,
          ...parsed.data.audio,
        });
        return {
          ...receipt,
          profile: await service.getProfile(authorizedId, transaction),
          committedRevision: receipt.revision,
        };
      }
      if (parsed.data.audio === null) {
        if (!mediaService)
          throw new BrandError(
            "dependency_unavailable",
            "Pronunciation audio cannot be detached until Brand media associations are configured.",
            503,
          );
        const receipt = await mediaService.clearPronunciationAudio(context, {
          expectedRevision: parsed.data.expectedRevision,
          text: parsed.data.text,
        });
        return {
          ...receipt,
          profile: await service.getProfile(authorizedId, transaction),
          committedRevision: receipt.revision,
        };
      }
      return service.setPronunciation({
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: context.idempotencyKey,
        expectedRevision: parsed.data.expectedRevision,
        text: parsed.data.text,
        transaction,
      });
    },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { service, mediaService },
    ) => {
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          action: z.literal("confirm"),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision and action=confirm are required.",
          400,
        );
      const key = idempotencyKey(request);
      const commandContext = {
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        expectedRevision: parsed.data.expectedRevision,
        transaction: transaction!,
      };
      const confirmationReceipt =
        await service.findPronunciationConfirmationReceipt(commandContext);
      if (confirmationReceipt) {
        return {
          profile: await service.getProfile(authorizedId, transaction),
          result: null,
          committedRevision: confirmationReceipt.committedRevision,
          replayed: true,
        };
      }
      const current = await service.getProfile(authorizedId, transaction);
      if (current.pronunciation.audio) {
        if (!mediaService)
          throw new BrandError(
            "dependency_unavailable",
            "Pronunciation audio must be checked by Creative before confirmation.",
            503,
          );
        const receipt = await mediaService.confirmPronunciationAudio(
          commandContext,
          {
            expectedRevision: parsed.data.expectedRevision,
          },
        );
        return {
          ...receipt,
          profile: await service.getProfile(authorizedId, transaction),
          committedRevision: receipt.revision,
        };
      }
      return service.confirmPronunciation({ ...commandContext, transaction });
    },
  );
}
