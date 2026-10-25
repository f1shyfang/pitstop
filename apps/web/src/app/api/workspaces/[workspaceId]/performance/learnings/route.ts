import {
  workspacePerformanceHandlers as h,
  performanceWorkspaceRoute,
} from "@/modules/performance/presentation/workspace-routes";
export const runtime = "nodejs";
export const GET = performanceWorkspaceRoute(h.learnings, false);
export const POST = performanceWorkspaceRoute(h.createLearning, true);
