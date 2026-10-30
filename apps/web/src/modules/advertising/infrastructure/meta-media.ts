import "server-only";
import { createHash } from "node:crypto";
import { withServiceWorkspaceMutation } from "@/lib/jobs/service";
import type { PrivateObjectStoragePort } from "@/modules/creative/application/media-service";
import { createCreativeAssetPort } from "@/modules/creative/infrastructure/creative-asset";
import type { MetaReadyImageReader } from "./meta-provider";

const assets = createCreativeAssetPort();
const imageConstraints = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] as const,
  maxBytes: 10 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
};

/**
 * Reads reviewed advertising media by immutable storage key/version only.
 * The membership/workspace transaction ends before object storage I/O.
 */
export function createMetaReadyImageReader(
  storage: PrivateObjectStoragePort,
): MetaReadyImageReader {
  return {
    async readReadyImage(input) {
      const signal = input.signal ?? AbortSignal.timeout(15_000);
      if (signal.aborted)
        throw new Error("Private Creative read was cancelled.");
      const manifest = await withServiceWorkspaceMutation(
        input.context.serviceCapability,
        {
          workspaceId: input.context.workspaceId,
          initiatorUserId: input.context.initiatorUserId,
        },
        "owner",
        (tx, ctx) =>
          assets.withReadyAssets(
            tx,
            [
              {
                workspaceId: ctx.workspaceId,
                assetId: input.assetId,
                usage: "advertising",
                expectedVersion: input.assetVersion,
                constraints: imageConstraints,
              },
            ],
            async ([asset]) => {
              if (!asset)
                throw new Error("Reviewed Creative asset is unavailable.");
              if (
                asset.checksumSha256.toLowerCase() !==
                  input.assetChecksum.toLowerCase() ||
                asset.mimeType !== input.contentType ||
                asset.measuredBytes !== input.byteSize
              )
                throw new Error(
                  "Creative asset changed after the launch review.",
                );
              return asset;
            },
          ),
      );
      if (signal.aborted)
        throw new Error("Private Creative read was cancelled.");
      const bytes = await storage.readImmutable({
        workspaceId: input.context.workspaceId,
        objectKey: manifest.objectKey,
        objectVersion: manifest.objectVersion,
        maxBytes: input.byteSize,
      });
      if (signal.aborted)
        throw new Error("Private Creative read was cancelled.");
      if (
        bytes.byteLength !== input.byteSize ||
        createHash("sha256").update(bytes).digest("hex") !==
          input.assetChecksum.toLowerCase()
      )
        throw new Error(
          "Private Creative bytes do not match the reviewed image digest.",
        );
      return bytes;
    },
  };
}
