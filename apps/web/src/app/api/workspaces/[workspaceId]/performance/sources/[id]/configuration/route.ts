import {
  metricsSourceHandlers as h,
  metricsSourceRoute,
} from "@/modules/performance/presentation/metrics-sources";
export const runtime = "nodejs";
export const PUT = metricsSourceRoute(h.configure, true);
