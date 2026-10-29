import type { ErrorCode } from "./contracts";
export class IdentityError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status = statusFor(code),
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "IdentityError";
  }
}
export function statusFor(code: ErrorCode): number {
  return {
    UNAUTHENTICATED: 401,
    NOT_FOUND: 404,
    FORBIDDEN: 403,
    VALIDATION_ERROR: 400,
    CONFLICT: 409,
    INVITATION_INVALID: 422,
    RATE_LIMITED: 429,
    PROVIDER_UNAVAILABLE: 503,
    INTERNAL_ERROR: 500,
  }[code];
}
export const notFound = () =>
  new IdentityError("NOT_FOUND", "Resource not found");
export const conflict = (
  message = "This item changed. Refresh and try again.",
) => new IdentityError("CONFLICT", message);
