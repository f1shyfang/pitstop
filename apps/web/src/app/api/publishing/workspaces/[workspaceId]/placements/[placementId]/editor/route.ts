import { identityRoute } from "@/lib/api/route";
import { placementEditorHandler } from "@/modules/publishing/presentation/placement-read-handlers";
export const GET = identityRoute(placementEditorHandler);
