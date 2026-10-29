import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(
  request: Request,
  context: { params: Promise<{ variantId: string; revisionId: string }> },
) {
  return (
    getCreativeRuntime()?.annotations.GET(request, context) ??
    creativeUnavailableResponse()
  );
}
