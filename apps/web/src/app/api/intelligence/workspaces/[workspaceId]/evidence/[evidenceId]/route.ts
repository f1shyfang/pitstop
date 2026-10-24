import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const GET = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).evidence(
    request,
    p.workspaceId,
    p.evidenceId,
  );
};
export const PATCH = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).evidence(
    request,
    p.workspaceId,
    p.evidenceId,
  );
};
export const DELETE = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).evidence(
    request,
    p.workspaceId,
    p.evidenceId,
  );
};
