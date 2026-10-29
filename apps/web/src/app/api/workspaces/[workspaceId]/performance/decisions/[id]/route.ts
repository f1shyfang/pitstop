import {
  workspacePerformanceHandlers as h,
  performanceWorkspaceRoute,
} from "@/modules/performance/presentation/workspace-routes";
export const runtime = "nodejs";
export const PATCH = performanceWorkspaceRoute(h.updateDecision, true, true);
