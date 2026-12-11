import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import { CreativeAssetUnavailableError } from "@/modules/creative/infrastructure/creative-asset";
import { DistributionMediaUnavailableError } from "@/modules/creative/infrastructure/distribution-media";
import { PlanningError } from "@/modules/planning/domain/contracts";
import { PublishingError } from "../domain/errors";
import { OAuthExchangeError } from "../infrastructure/oauth-protocols";
import {
  ProviderRequestNotStartedError,
  ProviderRequestUnknownError,
} from "../infrastructure/transport";

export function withPublishingErrors<T>(
  handler: (request: Request) => Promise<T>,
) {
  return async (request: Request): Promise<T> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof PilotPersistenceError)
        throw new IdentityError(
          error.code === "PILOT_RECOVERY_ALREADY_EXISTS"
            ? "CONFLICT"
            : "PROVIDER_UNAVAILABLE",
          error.message,
          error.code === "PILOT_RECOVERY_ALREADY_EXISTS" ? 409 : 503,
        );
      if (
        error instanceof OAuthExchangeError ||
        error instanceof ProviderRequestUnknownError ||
        error instanceof ProviderRequestNotStartedError
      )
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          error instanceof ProviderRequestNotStartedError
            ? "Authorization was not sent before its deadline. Reload the connection status."
            : error instanceof OAuthExchangeError &&
                error.effect === "definite_no_effect"
              ? "The provider rejected this authorization. Start a new connection."
              : "The provider outcome is uncertain. This authorization will not be retried automatically.",
          503,
        );
      if (
        error instanceof DistributionMediaUnavailableError ||
        error instanceof CreativeAssetUnavailableError
      )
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
      throw new IdentityError(code, error.message, status, error.fields);
    }
  };
}
