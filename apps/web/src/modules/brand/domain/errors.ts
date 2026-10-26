export type BrandErrorCode =
  | "validation"
  | "conflict"
  | "not_found"
  | "forbidden"
  | "dependency_unavailable";

export class BrandError extends Error {
  constructor(
    readonly code: BrandErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BrandError";
  }
}

export const validationError = (message: string) =>
  new BrandError("validation", message, 400);
export const conflictError = (message: string) =>
  new BrandError("conflict", message, 409);
export const notFoundError = () =>
  new BrandError("not_found", "Brand resource not found.", 404);
export const forbiddenError = () =>
  new BrandError("forbidden", "Write access is required.", 403);
export const unavailableError = (
  message = "This Brand capability is not configured.",
) => new BrandError("dependency_unavailable", message, 503);
