import { identityRoute } from "@/lib/api/route";
import { withPublishingErrors } from "@/modules/publishing/presentation/errors";
import { calendarHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(withPublishingErrors(calendarHandler));
