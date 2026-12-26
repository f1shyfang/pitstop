import { auth } from "@clerk/nextjs/server";
import { generationEligibleSql } from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { getDb } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import { createSocialBillingPort } from "@/modules/billing/application/consumer-contracts";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createSocialBrand } from "@/modules/brand/application/brand-service";
import type { Platform } from "@/modules/creative/social-posts/domain/contracts";
import { createSocialTextRunner } from "@/modules/creative/social-posts/domain/operations";
import { createSocialTextModel } from "@/modules/creative/social-posts/infrastructure/ai";
import {
  createSocialCapabilities,
  socialGenerationServices,
} from "@/modules/creative/social-posts/presentation/capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = createSocialCapabilities(
  async () => (await auth()).userId,
  (tx, { actor }, datasetWorkspaceId) => {
    const services = socialGenerationServices();
    if (!services) return {};

    let platform: Platform | undefined;
    const brand = createSocialBrand(async (...args) => {
      const evidence = await services.readBrand(...args);
      platform = evidence?.platform;
      return evidence;
    });
    const { authorization, resolveLookupContext } =
      createBillingIdentityRuntime({
        actor: async () => actor,
      }).consumer;
    const billing = createSocialBillingPort({
      authorization,
      resolveLookupContext,
      resolveEvidence: services.resolveEvidence,
    });
    const runner =
      services.model && typeof services.authorize === "function"
        ? createSocialTextRunner({
            db: getDb(),
            billing,
            model: createSocialTextModel(services.model),
            authorize: services.authorize,
          })
        : undefined;
    return {
      brand_confirmed_purposes: brand.brand_confirmed_purposes,
      creative_text_runner: runner?.creative_text_runner,
      billing_social_actions: billing.billing_social_actions,
      async canRetrieve() {
        const { embedding, manifest } = services.model;
        if (
          !platform ||
          datasetConfiguration().enabled !== "true" ||
          !embedding ||
          !manifest.embeddingId ||
          !Number.isSafeInteger(manifest.dimensions) ||
          manifest.dimensions < 1
        )
          return false;
        // Context requires two distinct, eligible examples on the Brand platform.
        const rows = await queryInTransaction(tx).query(
          `WITH eligible AS (${generationEligibleSql})
           SELECT id FROM eligible WHERE workspace_id=$1 AND observed->>'platform'=$2
             AND length(observed->>'body') <= 5000 LIMIT 2`,
          [datasetWorkspaceId, platform],
        );
        return rows.length === 2;
      },
    };
  },
);
