import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute } from "@/lib/api/route";
import { getDb } from "@/lib/db";
import { requireOutboundBillingRecoveryCapability } from "@/lib/jobs/service";
import { createBillingIdentityAuthorization } from "@/modules/billing/infrastructure/identity-runtime";
import { createExistingOutboundObligationReconciler } from "@/modules/creative/outbound/infrastructure/billing";
import { readBoundedJson } from "@/modules/creative/presentation/http-utils";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  const capability = requireOutboundBillingRecoveryCapability(request);
  const input = z
    .strictObject({ maxJobs: z.union([z.literal(1), z.literal(2)]) })
    .safeParse(await readBoundedJson(request, 512));
  if (!input.success)
    throw new IdentityError("VALIDATION_ERROR", "Use maxJobs 1 or 2.");
  return createExistingOutboundObligationReconciler(
    getDb(),
    capability,
    createBillingIdentityAuthorization(),
  ).run(input.data);
});
