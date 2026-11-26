import { requireServiceCapability } from "@/lib/jobs/service";
import { createRelayRunner } from "@/modules/planning/application/runner";
import { runPilotRelayBatch } from "@/modules/planning/infrastructure/pilot-relay-runner";
import { createPlanningRelayRuntime } from "@/modules/planning/infrastructure/relay-runtime";
import { createPlanningInternalRunHandler } from "@/modules/planning/presentation/internal-run";

const handler = createPlanningInternalRunHandler({
  async authorize(request, purpose) {
    return requireServiceCapability(request, purpose);
  },
  async run(capability, controls) {
    const runBatch = createRelayRunner({
      maxJobs: controls.maxJobs,
      loadRuntime: async () => createPlanningRelayRuntime(capability),
    });
    const pilot = await runPilotRelayBatch(capability, controls.maxJobs);
    const legacy = await runBatch();
    return pilot ? { ...legacy, pilot } : legacy;
  },
});

export const POST = handler;
