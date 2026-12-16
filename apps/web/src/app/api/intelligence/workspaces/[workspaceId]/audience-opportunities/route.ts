import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";
export const runtime = "nodejs";
type Context = { params: Promise<{ workspaceId: string }> };
export const GET = async (request: Request, context: Context) =>
  createIntelligenceHandlers(getIntelligenceRuntime()).opportunities(
    request,
    (await context.params).workspaceId,
  );
export const POST = GET;
