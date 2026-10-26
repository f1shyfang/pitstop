import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const GET = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/audiences">,
) =>
  createIntelligenceHandlers(getIntelligenceRuntime()).audiences(
    request,
    (await context.params).workspaceId,
  );
export const PUT = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/audiences">,
) =>
  createIntelligenceHandlers(getIntelligenceRuntime()).audiences(
    request,
    (await context.params).workspaceId,
  );
