import { identityRoute } from "@/lib/api/route";
import { getDistributionRevisionHandler } from "@/modules/creative/presentation/distribution-content-handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
export const runtime = "nodejs";
export const GET = identityRoute(
  withPublishingErrors(getDistributionRevisionHandler),
);
