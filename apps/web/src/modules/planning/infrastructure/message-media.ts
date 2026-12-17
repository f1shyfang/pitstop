import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  type CreativeAssetConstraint,
  CreativeAssetUnavailableError,
  type CreativeReadyAsset,
  createCreativeAssetPort,
  inspectCreativeAssetRequirements,
} from "@/modules/creative/infrastructure/creative-asset";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import { isUuid, PlanningError } from "../domain/contracts";
import { planningMessageMedia } from "./schema";

const references = z
  .array(
    z.strictObject({
      id: z
        .string()
        .refine(isUuid)
        .transform((id) => id.toLowerCase()),
      version: z.number().int().min(1).max(2147483647),
    }),
  )
  .min(1)
  .max(10)
  .refine((refs) => new Set(refs.map(({ id }) => id)).size === refs.length);
export type MessageReference = z.output<typeof references>[number];

const image = { maxBytes: 10 * 1024 * 1024 };
const video = { maxBytes: 50 * 1024 * 1024, maxDurationMs: 600_000 };
const mimeTypePolicies = {
  "image/jpeg": image,
  "image/png": image,
  "image/webp": image,
  "video/mp4": video,
  "video/quicktime": video,
};
const constraints: CreativeAssetConstraint = {
  allowedMimeTypes: Object.keys(mimeTypePolicies),
  maxBytes: video.maxBytes,
  mimeTypePolicies,
};

type Metadata = Pick<
  CreativeReadyAsset,
  "context" | "width" | "height" | "mimeType" | "measuredBytes"
>;

function eligible(asset: Metadata) {
  const { width, height } = asset;
  // Generated outputs require their own provenance and sharing authority.
  return (
    asset.context !== "generated_output" &&
    width !== null &&
    height !== null &&
    Number.isSafeInteger(width) &&
    width > 0 &&
    width <= 4096 &&
    Number.isSafeInteger(height) &&
    height > 0 &&
    height <= 4096
  );
}

export function prepareMessageMedia(
  tx: AppTx,
  workspaceId: WorkspaceId,
  body: Record<string, unknown>,
) {
  if (body.mediaRefs === undefined) return undefined;
  const result = references.safeParse(body.mediaRefs);
  if (
    !result.success ||
    body.mediaIds !== undefined ||
    body.brandRef !== undefined ||
    body.datasetQuery !== undefined
  ) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Choose one to ten different saved media versions without additional context.",
      422,
    );
  }
  const refs = result.data;
  return {
    refs,
    async lock() {
      try {
        await createCreativeAssetPort().withReadyAssets(
          tx,
          refs.map(({ id, version }) => ({
            workspaceId,
            assetId: id,
            expectedVersion: String(version),
            usage: "planning_message",
            constraints,
          })),
          async (items) => {
            if (!items.every(eligible))
              throw new CreativeAssetUnavailableError();
          },
        );
      } catch (error) {
        if (!(error instanceof CreativeAssetUnavailableError)) throw error;
        throw new PlanningError(
          "VERSION_CONFLICT",
          "A selected media version is unavailable. Review the attachments.",
          409,
        );
      }
    },
  };
}

// Resolve only visible messages after the viewer filter. Paginate messages
// before joining links so that a ten-item attachment cannot split a page.
export async function withMessageMedia(
  tx: AppTx,
  workspaceId: WorkspaceId,
  messages: Record<string, unknown>[],
) {
  if (!messages.length) return messages;
  const links = await tx
    .select({
      messageId: planningMessageMedia.messageId,
      id: planningMessageMedia.mediaId,
      version: planningMessageMedia.mediaVersion,
    })
    .from(planningMessageMedia)
    .where(
      and(
        eq(planningMessageMedia.workspaceId, workspaceId),
        inArray(
          planningMessageMedia.messageId,
          messages.map(({ id }) => String(id)),
        ),
      ),
    )
    .orderBy(
      asc(planningMessageMedia.messageId),
      asc(planningMessageMedia.position),
    );
  if (!links.length) return messages;
  const byMessage = new Map<string, Record<string, unknown>[]>();
  for (let start = 0; start < links.length; start += 50) {
    const slice = links.slice(start, start + 50);
    const assets = await inspectCreativeAssetRequirements(
      tx,
      workspaceId,
      slice.map(({ id, version }) => ({
        assetId: id,
        expectedVersion: String(version),
        constraints,
      })),
    );
    for (const [index, link] of slice.entries()) {
      const { id, version, messageId } = link;
      const rows = byMessage.get(messageId) ?? [];
      const asset = assets[index];
      rows.push(
        version !== null && asset && eligible(asset)
          ? {
              id,
              version,
              status: "ready",
              mediaType: asset.mimeType.startsWith("image/")
                ? "image"
                : "video",
              mimeType: asset.mimeType,
              bytes: asset.measuredBytes,
            }
          : { id, version, status: "unavailable" },
      );
      byMessage.set(messageId, rows);
    }
  }
  return messages.map((message) => {
    const media = byMessage.get(String(message.id));
    return media ? { ...message, media } : message;
  });
}
