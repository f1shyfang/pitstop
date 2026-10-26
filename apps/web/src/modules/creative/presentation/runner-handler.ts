import { z } from "zod";
import { errorResponse, sharedIdentityErrorResponse, successResponse } from "./http-utils";
import { readBoundedJson } from "./http-utils";
import { GenerationUnavailableError } from "../application/generation-jobs";

const runnerBodySchema = z.object({ limit: z.number().int().min(1).max(20).default(10) }).strict();

export interface CreativeJobRunner {
  runBatch(limit?: number): Promise<{ claimed: number; completed: number }>;
}

export interface CreativeMediaRecovery {
  run(input: { limit: number; deadlineAt: number }): Promise<{
    visited: number;
    ready: number;
    cleaned: number;
    deferred: number;
    failed: number;
  }>;
}

export function createCreativeRunnerHandler(dependencies: {
  authorize: (request: Request) => Promise<void>;
  runner: CreativeJobRunner;
  mediaRecovery?: CreativeMediaRecovery;
  logError?: (error: unknown) => void;
}) {
  return async function POST(request: Request) {
    try {
      await dependencies.authorize(request);
    } catch (error) {
      if (error instanceof GenerationUnavailableError) return errorResponse("PROVIDER_UNAVAILABLE", error.message, 503);
      return sharedIdentityErrorResponse(error) ?? errorResponse("UNAUTHENTICATED", "Service access is required.", 401);
    }
    let body: unknown = {};
    try {
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (contentLength > 2048) return errorResponse("VALIDATION_ERROR", "Runner request is too large.", 400);
      body = request.body ? await readBoundedJson(request, 2048) : {};
    } catch {
      return errorResponse("VALIDATION_ERROR", "Runner request must be valid JSON.", 400);
    }
    const parsed = runnerBodySchema.safeParse(body);
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "Invalid runner limit.", 400);
    try {
      const result = await dependencies.runner.runBatch(parsed.data.limit);
      const mediaRecovery = dependencies.mediaRecovery
        ? await dependencies.mediaRecovery.run({
            limit: Math.min(parsed.data.limit, 20),
            deadlineAt: Date.now() + 20_000,
          })
        : undefined;
      return successResponse({
        ...result,
        ...(mediaRecovery ? { mediaRecovery } : {}),
      });
    } catch (error) {
      dependencies.logError?.(error);
      return errorResponse("INTERNAL_ERROR", "Creative runner failed.", 500);
    }
  };
}
