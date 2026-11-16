import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import {
  connectionOpeningHandler,
  connectionOpeningRecoveryHandler,
} from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(
  withPublishingErrors(connectionOpeningHandler),
);
export const POST = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return connectionOpeningRecoveryHandler(request);
  }),
);
