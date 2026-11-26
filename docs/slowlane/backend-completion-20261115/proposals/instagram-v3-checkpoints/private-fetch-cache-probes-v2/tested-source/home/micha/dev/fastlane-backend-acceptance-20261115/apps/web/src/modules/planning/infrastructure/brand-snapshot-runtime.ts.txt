import "server-only";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import { BrandService } from "@/modules/brand/application/brand-service";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import { DrizzleBrandMediaRepository } from "@/modules/brand/infrastructure/drizzle-brand-media-repository";
import {
  type BrandDatabase,
  DrizzleBrandRepository,
} from "@/modules/brand/infrastructure/drizzle-brand-repository";
import type { CurrentBrandKitReference } from "../application/brand-snapshot";
import { capturePlanningBrandSnapshot } from "../application/brand-snapshot";
import type { CampaignReviewScope } from "../application/campaign-review";

function createBrandServices() {
  return {
    brand: new BrandService(
      new DrizzleBrandRepository(getDb() as unknown as BrandDatabase),
    ),
    mediaRepository: new DrizzleBrandMediaRepository(),
    readyAssociation: createCreativeReadyAssociationAdapter(),
  };
}

/** Real Planning-to-Brand adapter. It consumes the exact shared AppTx and
 * workspace authorization selected by the Planning request. */
export async function capturePlanningCampaignBrandSnapshot(
  tx: AppTx,
  _scope: CampaignReviewScope,
  reference: CurrentBrandKitReference,
  authorizedWorkspace: WorkspaceContext,
) {
  return capturePlanningBrandSnapshot(
    tx,
    authorizedWorkspace,
    reference,
    new Date(),
    createBrandServices(),
  );
}
