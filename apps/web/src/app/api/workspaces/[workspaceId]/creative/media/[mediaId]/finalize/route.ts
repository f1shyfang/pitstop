import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function POST(
  request: Request,
  context: { params: Promise<{ mediaId: string }> },
) {
  return (
    getCreativeRuntime()?.media.finalize.POST(request, context) ??
    creativeUnavailableResponse()
  );
}
