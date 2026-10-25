import { identityRoute } from "@/lib/api/route";
import { accountsHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const GET = identityRoute(withPublishingErrors(accountsHandler));
