import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const GET = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/audiences/[audienceId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).audience(
    request,
    p.workspaceId,
    p.audienceId,
  );
};
