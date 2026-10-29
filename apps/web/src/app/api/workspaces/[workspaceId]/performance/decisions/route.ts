import {
  workspacePerformanceHandlers as h,
  performanceWorkspaceRoute,
} from "@/modules/performance/presentation/workspace-routes";
export const runtime = "nodejs";
export const GET = performanceWorkspaceRoute(h.decisions, false);
export const POST = performanceWorkspaceRoute(h.createDecision, true);
