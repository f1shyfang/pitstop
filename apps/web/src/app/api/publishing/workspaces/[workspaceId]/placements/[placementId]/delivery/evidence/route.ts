import { identityRoute } from "@/lib/api/route";
import { publicationEvidenceHandler } from "@/modules/publishing/presentation/placement-read-handlers";
export const GET = identityRoute(publicationEvidenceHandler);
