import {
  creativeUnavailableResponse,
  getCreativeRuntime,
} from "@/modules/creative/infrastructure/runtime";

export const runtime = "nodejs";

export function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  return (
    getCreativeRuntime()?.generation.POSTRetryJob(request, context) ??
    creativeUnavailableResponse()
  );
}
