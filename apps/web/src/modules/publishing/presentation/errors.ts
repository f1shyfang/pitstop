import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { DistributionMediaUnavailableError } from "@/modules/creative/infrastructure/distribution-media";
import { PlanningError } from "@/modules/planning/domain/contracts";
import { PublishingError } from "../domain/errors";

export function withPublishingErrors<T>(
  handler: (request: Request) => Promise<T>,
) {
  return async (request: Request): Promise<T> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof DistributionMediaUnavailableError)
        throw new IdentityError("CONFLICT", error.message, 409);
      if (error instanceof PlanningError)
        throw new IdentityError(
          error.status === 503
            ? "PROVIDER_UNAVAILABLE"
            : error.status === 409
              ? "CONFLICT"
              : error.status === 403
                ? "FORBIDDEN"
                : error.status === 404
                  ? "NOT_FOUND"
                  : "VALIDATION_ERROR",
          error.message,
          error.status,
        );
      if (!(error instanceof PublishingError)) throw error;
      const status =
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "FORBIDDEN"
            ? 403
            : error.code === "CONFLICT"
              ? 409
              : error.code === "PROVIDER_UNAVAILABLE"
                ? 503
                : 400;
      const code =
        error.code === "PROVIDER_UNAVAILABLE"
          ? "PROVIDER_UNAVAILABLE"
          : error.code;
      throw new IdentityError(code, error.message, status);
    }
  };
}
