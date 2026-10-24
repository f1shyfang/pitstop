import { identityUnavailable } from "@/modules/intelligence/presentation/route-unavailable";

export const runtime = "nodejs";
export const POST = (request: Request) => identityUnavailable(request);
