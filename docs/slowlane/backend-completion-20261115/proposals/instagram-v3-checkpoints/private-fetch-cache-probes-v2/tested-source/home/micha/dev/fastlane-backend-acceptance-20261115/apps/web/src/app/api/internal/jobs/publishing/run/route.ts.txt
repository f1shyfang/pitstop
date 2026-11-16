import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireServiceCapability } from "@/lib/jobs/service";
import { publicationBatchSchema } from "@/modules/publishing/application/pilot-publication-contract";
import { runDefaultPilotPublicationBatch } from "@/modules/publishing/infrastructure/pilot-publication-runtime";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  const capability = requireServiceCapability(request, "publishing.jobs.run");
  return runDefaultPilotPublicationBatch(
    capability,
    await readJson(request, publicationBatchSchema),
    { signal: request.signal },
  );
});
