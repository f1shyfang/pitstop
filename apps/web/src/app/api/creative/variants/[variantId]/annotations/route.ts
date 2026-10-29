import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function PATCH(
  request: Request,
  context: { params: Promise<{ variantId: string }> },
) {
  return (
    getCreativeRuntime()?.annotations.PATCH(request, context) ??
    creativeUnavailableResponse()
  );
}
