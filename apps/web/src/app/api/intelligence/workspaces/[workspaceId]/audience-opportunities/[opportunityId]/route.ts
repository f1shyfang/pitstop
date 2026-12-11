import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";
export const runtime = "nodejs";
type Context = {
  params: Promise<{ workspaceId: string; opportunityId: string }>;
};
export const GET = async (request: Request, context: Context) => {
  const params = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).opportunities(
    request,
    params.workspaceId,
    params.opportunityId,
  );
};
export const PATCH = GET;
