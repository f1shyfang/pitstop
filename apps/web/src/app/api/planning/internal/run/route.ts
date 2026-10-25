import { requireServiceCapability } from "@/lib/jobs/service";
import { createPlanningInternalRunHandler } from "@/modules/planning/presentation/internal-run";

// Bound by Identity's purpose-scoped service capability once the runtime is integrated.
const handler = createPlanningInternalRunHandler({
  async authorize(request, purpose) {
    return requireServiceCapability(
      request,
      purpose,
    ) as unknown as import("@/modules/planning/presentation/internal-run").PlanningJobCapability;
  },
  async run() {
    throw new Error("Planning runner is not configured.");
  },
});

export const POST = handler;
