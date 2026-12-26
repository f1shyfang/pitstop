import { z } from "zod";
import type { ServiceCapability } from "@/lib/jobs/service";
import { GenerationUnavailableError } from "../application/generation-jobs";
import {
  errorResponse,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

const runnerBodySchema = z
  .object({ limit: z.number().int().min(1).max(20).default(10) })
  .strict();

export interface CreativeJobRunner {
  runBatch(limit?: number): Promise<{ claimed: number; completed: number }>;
}

export function createCreativeRunnerHandler(dependencies: {
  authorize: (request: Request) => Promise<void> | Promise<ServiceCapability>;
  runSocialBatch?: (
    service: ServiceCapability,
    limit: number,
  ) => Promise<{ claimed: number; completed: number }>;
  runner: CreativeJobRunner;
  logError?: (error: unknown) => void;
}) {
  // The runtime reuses this handler. Rotate before awaiting either queue,
  // including when two authorized scheduler requests overlap.
  let mediaTurn = false;
  return async function post(request: Request) {
    let service: ServiceCapability | undefined;
    try {
      service = (await dependencies.authorize(request)) || undefined;
    } catch (error) {
      if (error instanceof GenerationUnavailableError)
        return errorResponse("PROVIDER_UNAVAILABLE", error.message, 503);
      return (
        sharedIdentityErrorResponse(error) ??
        errorResponse("UNAUTHENTICATED", "Service access is required.", 401)
      );
    }
    let body: unknown = {};
    try {
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (contentLength > 2048)
        return errorResponse(
          "VALIDATION_ERROR",
          "Runner request is too large.",
          400,
        );
      body = request.body ? await readBoundedJson(request, 2048) : {};
    } catch {
      return errorResponse(
        "VALIDATION_ERROR",
        "Runner request must be valid JSON.",
        400,
      );
    }
    const parsed = runnerBodySchema.safeParse(body);
    if (!parsed.success)
      return errorResponse("VALIDATION_ERROR", "Invalid runner limit.", 400);
    try {
      const { limit } = parsed.data;
      if (!dependencies.runSocialBatch)
        return successResponse(await dependencies.runner.runBatch(limit));
      if (!service)
        return errorResponse(
          "UNAUTHENTICATED",
          "Service access is required.",
          401,
        );
      if (limit === 1) {
        const mediaFirst = mediaTurn;
        mediaTurn = !mediaTurn;
        if (mediaFirst) {
          const media = await dependencies.runner.runBatch(1);
          if (media.claimed) return successResponse(media);
          return successResponse(await dependencies.runSocialBatch(service, 1));
        }
      }
      // Share one request budget. Empty social queues leave all slots for media.
      // Give media a turn even if social infrastructure is unhealthy.
      let social: { claimed: number; completed: number };
      try {
        social = await dependencies.runSocialBatch(
          service,
          Math.ceil(limit / 2),
        );
      } catch (error) {
        await dependencies.runner.runBatch(Math.floor(limit / 2) || 1);
        throw error;
      }
      const remaining = limit - social.claimed;
      const media =
        remaining > 0
          ? await dependencies.runner.runBatch(remaining)
          : { claimed: 0, completed: 0 };
      return successResponse({
        claimed: media.claimed + social.claimed,
        completed: media.completed + social.completed,
      });
    } catch (error) {
      dependencies.logError?.(error);
      return errorResponse("INTERNAL_ERROR", "Creative runner failed.", 500);
    }
  };
}
