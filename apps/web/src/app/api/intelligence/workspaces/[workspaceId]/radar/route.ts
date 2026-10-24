import { identityUnavailable } from "@/modules/intelligence/presentation/route-unavailable";

export const runtime = "nodejs";
export const GET = (request: Request) => identityUnavailable(request);
