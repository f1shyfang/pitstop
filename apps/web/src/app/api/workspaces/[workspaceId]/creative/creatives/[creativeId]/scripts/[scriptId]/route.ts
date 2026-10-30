import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(
  request: Request,
  context: { params: Promise<{ creativeId: string; scriptId: string }> },
) {
  return (
    getCreativeRuntime()?.scripts.GET(request, context) ??
    creativeUnavailableResponse()
  );
}
