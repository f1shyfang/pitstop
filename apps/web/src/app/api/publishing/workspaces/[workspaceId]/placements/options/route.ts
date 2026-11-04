import { identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { schedulingOptionsHandler } from "@/modules/publishing/presentation/scheduling-handlers";
export const GET = identityRoute(
  withPublishingErrors(schedulingOptionsHandler),
);
