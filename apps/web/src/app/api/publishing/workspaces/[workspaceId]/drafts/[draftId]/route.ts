import { guardMutation, identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import {
  draftDetailHandler,
  draftEditHandler,
} from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(
  withPublishingErrors(draftDetailHandler),
);

export const PATCH = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    return draftEditHandler(request);
  }),
);
