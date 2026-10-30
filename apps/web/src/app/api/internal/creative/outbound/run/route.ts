import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { requireServiceCapability } from "@/lib/jobs/service";
import { executeConfiguredOutboundJobs } from "@/modules/creative/outbound/infrastructure/runtime";
import { readBoundedJson } from "@/modules/creative/presentation/http-utils";
export const runtime = "nodejs";
export const maxDuration = 300;
export const POST = identityRoute(async (request) => {
  const capability = requireServiceCapability(request, "creative.jobs.run");
  const parsed = z
    .strictObject({ maxJobs: z.union([z.literal(1), z.literal(2)]) })
    .safeParse(await readBoundedJson(request, 512));
  if (!parsed.success)
    throw new IdentityError("VALIDATION_ERROR", "Use maxJobs 1 or 2.");
  return executeConfiguredOutboundJobs(capability, parsed.data.maxJobs);
});
