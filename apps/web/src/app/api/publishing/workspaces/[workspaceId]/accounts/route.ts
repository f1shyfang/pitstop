import { identityRoute } from "@/lib/api/route";
import { accountsHandler } from "@/modules/publishing/presentation/handlers";

export const GET = identityRoute(accountsHandler);
