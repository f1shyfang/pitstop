import { identityRoute } from "@/lib/api/route";
import { calendarHandler } from "@/modules/publishing/presentation/handlers";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";

export const GET = identityRoute(withPublishingErrors(calendarHandler));
