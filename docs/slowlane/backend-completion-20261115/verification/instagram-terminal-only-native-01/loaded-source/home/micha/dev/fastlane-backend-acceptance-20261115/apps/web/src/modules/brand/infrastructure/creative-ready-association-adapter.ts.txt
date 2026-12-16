import "server-only";
import type { AppTx } from "@/lib/db";
import {
  BrandMediaAssociationError,
  createBrandReadyAssociationPort,
} from "@/modules/creative/infrastructure/brand-media";
import { workspaceId } from "@/modules/identity/domain/ids";
import type { BrandReadyAssociationPort } from "../application/brand-media-service";
import { notFoundError } from "../domain/errors";

const CREATIVE_INSPECTION_BATCH_SIZE = 50;

/**
 * Brand-owned adapter for the real Creative readiness engine. It keeps the
 * shared AppTx boundary explicit, converts Identity workspace IDs at that
 * boundary, and does not expose Creative error details through Brand routes.
 */
export function createCreativeReadyAssociationAdapter(): BrandReadyAssociationPort {
  const creative = createBrandReadyAssociationPort();
  return {
    associationLimit(transaction, rawWorkspaceId, usage, productId) {
      return creative.associationLimit(
        transaction as AppTx,
        workspaceId(rawWorkspaceId),
        usage,
        productId,
      );
    },

    async withReadyAssociation(transaction, assets, persist) {
      try {
        return await creative.withReadyAssociation(
          transaction as AppTx,
          assets.map((asset) => ({
            ...asset,
            workspaceId: workspaceId(asset.workspaceId),
          })),
          persist,
        );
      } catch (error) {
        if (error instanceof BrandMediaAssociationError) throw notFoundError();
        throw error;
      }
    },

    async inspect(transaction, rawWorkspaceId, assets) {
      const results = [];
      for (
        let offset = 0;
        offset < assets.length;
        offset += CREATIVE_INSPECTION_BATCH_SIZE
      ) {
        results.push(
          ...(await creative.inspect(
            transaction as AppTx,
            workspaceId(rawWorkspaceId),
            assets.slice(offset, offset + CREATIVE_INSPECTION_BATCH_SIZE),
          )),
        );
      }
      return results;
    },

    privatePreview(transaction, rawWorkspaceId, assetId, version) {
      return creative.privatePreview(
        transaction as AppTx,
        workspaceId(rawWorkspaceId),
        assetId,
        version,
      );
    },
  };
}
