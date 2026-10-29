import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(
  request: Request,
  context: { params: Promise<{ mediaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.preview.GET(request, context) ??
    creativeUnavailableResponse()
  );
}
