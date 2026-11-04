import { refreshPricing } from "@repo/datasets-infrastructure";
import { datasetService } from "@/lib/dataset-composition";
import { createPricingRefreshHandler } from "@/modules/chat/pricing-refresh";

export const runtime = "nodejs";
export const maxDuration = 30;
export const GET = createPricingRefreshHandler({
  secret: () => process.env.CRON_SECRET,
  refresh: () => refreshPricing(datasetService().db),
});
