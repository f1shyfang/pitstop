import { performanceSignedImportRoute } from "@/modules/performance/presentation/signed-import-route";
import { workspacePerformanceHandlers as h } from "@/modules/performance/presentation/workspace-routes";
export const runtime = "nodejs";
export const POST = performanceSignedImportRoute(
  h.importAdjustments,
  "adjustments",
);
