import { z } from "zod";
import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireServiceCapability } from "@/lib/jobs/service";
import { runInvitationDeliveries } from "@/modules/identity/application/run-deliveries";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  const capability = requireServiceCapability(request, "identity.jobs.run");
  const input = await readJson(
    request,
    z.object({ limit: z.number().int().min(1).max(25).optional() }).strict(),
    { maxBytes: 1024 },
  );
  return runInvitationDeliveries(capability, { limit: input.limit });
});
