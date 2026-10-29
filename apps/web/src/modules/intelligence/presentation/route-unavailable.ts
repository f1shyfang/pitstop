import { failure } from "./http";

/** Production stays fail-closed until Identity's shared actor/workspace runtime is present. */
export function identityUnavailable(request: Request) {
  const requestId =
    request.headers.get("x-request-id")?.slice(0, 128) ?? crypto.randomUUID();
  return failure(
    "PROVIDER_UNAVAILABLE",
    "Intelligence workspace access is not configured.",
    requestId,
    503,
  );
}
