import { creativeUnavailableResponse, getCreativeRuntime } from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function PATCH(request: Request, context: { params: Promise<{ creativeId: string }> }) {
  return getCreativeRuntime()?.collections.PATCH(request, context) ?? creativeUnavailableResponse();
}
