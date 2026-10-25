import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { PublishingError } from "../domain/errors";

export function withPublishingErrors<T>(
  handler: (request: Request) => Promise<T>,
) {
  return async (request: Request): Promise<T> => {
    try {
      return await handler(request);
    } catch (error) {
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
