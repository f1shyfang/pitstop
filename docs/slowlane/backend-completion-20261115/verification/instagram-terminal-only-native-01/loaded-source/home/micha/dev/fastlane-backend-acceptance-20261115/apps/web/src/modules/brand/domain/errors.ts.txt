export type BrandErrorCode =
  | "validation"
  | "conflict"
  | "not_found"
  | "forbidden"
  | "dependency_unavailable";

const brandErrorMarker = Symbol.for("slowlane.brand.error");
const brandErrorStatuses: Readonly<Record<BrandErrorCode, readonly number[]>> =
  {
    validation: [400, 413],
    conflict: [409],
    not_found: [404],
    forbidden: [403],
    dependency_unavailable: [503],
  };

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

Object.defineProperty(BrandError.prototype, brandErrorMarker, {
  value: true,
});

/** Recognizes Brand errors retained across module reloads without trusting names. */
export function isBrandError(error: unknown): error is BrandError {
  if (!(error instanceof Error) || typeof error.message !== "string")
    return false;

  let prototype: object | null = Object.getPrototypeOf(error);
  let branded = false;
  while (prototype && prototype !== Error.prototype) {
    if (
      Object.hasOwn(prototype, brandErrorMarker) &&
      (prototype as Record<symbol, unknown>)[brandErrorMarker] === true
    ) {
      branded = true;
      break;
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  if (!branded) return false;

  const candidate = error as Error & {
    code?: unknown;
    status?: unknown;
  };
  if (
    typeof candidate.code !== "string" ||
    !Object.hasOwn(brandErrorStatuses, candidate.code) ||
    typeof candidate.status !== "number"
  )
    return false;

  return brandErrorStatuses[candidate.code as BrandErrorCode].includes(
    candidate.status,
  );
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
