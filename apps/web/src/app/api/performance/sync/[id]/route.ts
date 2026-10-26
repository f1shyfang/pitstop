import { performanceHandlers } from "@/modules/performance/presentation/handlers";
export const runtime = "nodejs";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return performanceHandlers.syncRun(request, (await context.params).id);
}
