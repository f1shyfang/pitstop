export type ProvisioningErrorCode =
  | "invalid_request"
  | "unauthenticated"
  | "workspace_access_denied"
  | "not_found"
  | "conflict"
  | "provider_unavailable"
  | "billing_unavailable"
  | "entitlement_denied"
  | "dependency_unavailable"
  | "internal_error";

export class ProvisioningError extends Error {
  constructor(
    readonly code: ProvisioningErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ProvisioningError";
  }
}

export const invalidRequest = (message = "Invalid request") =>
  new ProvisioningError("invalid_request", message, 400);
export const unauthenticated = () =>
  new ProvisioningError("unauthenticated", "Sign in is required", 401);
export const forbidden = () =>
  new ProvisioningError(
    "workspace_access_denied",
    "Workspace access denied",
    403,
  );
export const notFound = () =>
  new ProvisioningError("not_found", "Resource not found", 404);
export const conflict = (
  message = "The resource has changed. Refresh and try again.",
) => new ProvisioningError("conflict", message, 409);
export const unavailable = (
  code:
    | "provider_unavailable"
    | "billing_unavailable"
    | "dependency_unavailable",
  message: string,
) => new ProvisioningError(code, message, 503);
