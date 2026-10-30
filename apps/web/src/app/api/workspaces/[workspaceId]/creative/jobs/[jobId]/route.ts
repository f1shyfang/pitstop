import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  return (
    getCreativeRuntime()?.generation.GETJob(request, context) ??
    creativeUnavailableResponse()
  );
}
