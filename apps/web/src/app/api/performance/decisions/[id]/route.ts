import { performanceHandlers } from "@/modules/performance/presentation/handlers";
export const runtime = "nodejs";
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return performanceHandlers.updateDecision(request, (await context.params).id);
}
