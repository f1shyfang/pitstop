export class PublishingError extends Error {
  constructor(
    readonly code:
      | "VALIDATION_ERROR"
      | "CONFLICT"
      | "NOT_FOUND"
      | "PROVIDER_UNAVAILABLE"
      | "FORBIDDEN",
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "PublishingError";
  }
}
