import {
  workspacePerformanceHandlers as h,
  performanceWorkspaceRoute,
} from "@/modules/performance/presentation/workspace-routes";
export const runtime = "nodejs";
export const GET = performanceWorkspaceRoute(h.consent, false);
export const PUT = performanceWorkspaceRoute(h.updateConsent, true);
