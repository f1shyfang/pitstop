import { requireServiceCapability } from "@/lib/jobs/service";
import { createRelayRunner } from "@/modules/planning/application/runner";
import { createPlanningRelayRuntime } from "@/modules/planning/infrastructure/relay-runtime";
import { createPlanningInternalRunHandler } from "@/modules/planning/presentation/internal-run";

// Bound by Identity's purpose-scoped service capability once the runtime is integrated.
const handler = createPlanningInternalRunHandler({
  async authorize(request, purpose) {
    return requireServiceCapability(request, purpose);
  },
  async run(capability, controls) {
    const runBatch = createRelayRunner({
      maxJobs: controls.maxJobs,
      loadRuntime: async () => createPlanningRelayRuntime(capability),
    });
    return runBatch();
  },
});

export const POST = handler;
