import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function POST(
  request: Request,
  context: { params: Promise<{ creativeId: string }> },
) {
  return (
    getCreativeRuntime()?.variants.POST(request, context) ??
    creativeUnavailableResponse()
  );
}

export function GET(
  request: Request,
  context: { params: Promise<{ creativeId: string }> },
) {
  return (
    getCreativeRuntime()?.variants.GET(request, context) ??
    creativeUnavailableResponse()
  );
}
