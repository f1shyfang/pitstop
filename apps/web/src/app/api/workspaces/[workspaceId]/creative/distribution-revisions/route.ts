import { guardMutation, identityRoute } from "@/lib/api/route";
import { createDistributionRevisionHandler } from "@/modules/creative/presentation/distribution-content-handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
export const runtime = "nodejs";
export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return createDistributionRevisionHandler(request);
  }),
);
