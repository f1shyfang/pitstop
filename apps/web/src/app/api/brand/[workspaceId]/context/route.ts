import { BrandError } from "../../../../../modules/brand/domain/errors";
import { pronunciationFingerprint } from "../../../../../modules/brand/domain/model";
import { runBrandRoute } from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "read",
    async (
      { workspaceId: authorizedId, timezone },
      transaction,
      { service, mediaService },
    ) => {
      const context = await service.readContext(
        authorizedId,
        timezone,
        transaction,
      );
      let media = context.media;
      let mediaAvailable = false;
      let mediaNextCursor: string | null = null;
      let pronunciationMedia: Awaited<
        ReturnType<NonNullable<typeof mediaService>["list"]>
      >["items"] = [];
      if (mediaService) {
        try {
          const page = await mediaService.list({
            workspaceId: authorizedId,
            transaction: transaction!,
          });
          media = page.items;
          mediaNextCursor = page.nextCursor;
          pronunciationMedia = (
            await mediaService.list(
              { workspaceId: authorizedId, transaction: transaction! },
              { usage: "pronunciation", limit: 1 },
            )
          ).items;
          mediaAvailable = true;
        } catch (error) {
          if (
            !(error instanceof BrandError) ||
            error.code !== "dependency_unavailable"
          )
            throw error;
        }
      }
      const audio = context.pronunciation.audio;
      const audioUsable =
        !audio ||
        pronunciationMedia.some(
          (item) =>
            item.assetId === audio.assetId &&
            item.assetVersion === audio.version &&
            item.availability === "ready",
        );
      const confirmed = Boolean(
        context.pronunciation.text &&
          audioUsable &&
          context.pronunciation.confirmedFingerprint ===
            pronunciationFingerprint(context.pronunciation.text.value, audio),
      );
      return {
        ...context,
        media,
        mediaAvailable,
        mediaNextCursor,
        pronunciation: { ...context.pronunciation, confirmed },
      };
    },
  );
}
