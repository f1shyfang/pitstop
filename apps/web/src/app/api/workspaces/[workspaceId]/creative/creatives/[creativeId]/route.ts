import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function PATCH(
  request: Request,
  context: { params: Promise<{ creativeId: string }> },
) {
  return (
    getCreativeRuntime()?.collections.PATCH(request, context) ??
    creativeUnavailableResponse()
  );
}

export function GET(
  request: Request,
  context: { params: Promise<{ creativeId: string }> },
) {
  return (
    getCreativeRuntime()?.collections.detailGET(request, context) ??
    creativeUnavailableResponse()
  );
}

export function DELETE(
  request: Request,
  context: { params: Promise<{ creativeId: string }> },
) {
  return (
    getCreativeRuntime()?.collections.DELETE(request, context) ??
    creativeUnavailableResponse()
  );
}
