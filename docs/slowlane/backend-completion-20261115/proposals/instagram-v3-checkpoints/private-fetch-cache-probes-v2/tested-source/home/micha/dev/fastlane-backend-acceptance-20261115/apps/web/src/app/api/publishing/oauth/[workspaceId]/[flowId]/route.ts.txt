import { identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { oauthCandidatesHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(withPublishingErrors(oauthCandidatesHandler));
