import { workerRequestSchema } from "@/modules/intelligence/application/worker";
import { runIntelligenceWorker } from "@/modules/intelligence/infrastructure/worker-runtime";
import {
  strictJson,
  success,
  toFailure,
} from "@/modules/intelligence/presentation/http";

export const runtime = "nodejs";
export const POST = async (request: Request) => {
  const requestId =
    request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID();
  try {
    const input = await strictJson(request, workerRequestSchema);
    const result = await runIntelligenceWorker(request, input);
    return success(result, requestId);
  } catch (error) {
    return toFailure(error, requestId);
  }
};
