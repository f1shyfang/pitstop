import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const GET = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/insights/[insightId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).insights(
    request,
    p.workspaceId,
    p.insightId,
  );
};
export const PATCH = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/insights/[insightId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).insights(
    request,
    p.workspaceId,
    p.insightId,
  );
};
