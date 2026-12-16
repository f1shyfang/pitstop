import {
  metricsSourceHandlers as h,
  metricsSourceRoute,
} from "@/modules/performance/presentation/metrics-sources";
export const runtime = "nodejs";
export const GET = metricsSourceRoute(h.list, false);
export const POST = metricsSourceRoute(h.create, true);
