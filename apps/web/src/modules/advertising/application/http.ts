import { IdentityError } from "@/lib/api/errors";
import { AdvertisingValidationError } from "../domain/advertising";

export function advertisingHttpError(error: unknown): never {
  if (error instanceof AdvertisingValidationError) {
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Check the highlighted fields.",
      400,
      Object.fromEntries(
        error.issues.slice(0, 20).map((issue) => [issue.path, issue.message]),
      ),
    );
  }
  throw error;
}

export function workspaceIdFrom(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const index = parts.indexOf("advertising");
  const workspaceId = parts[index + 1];
  if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(workspaceId))
    throw new IdentityError("VALIDATION_ERROR", "A workspace ID is required.");
  return workspaceId;
}

export function pathId(
  request: Request,
  part: "campaigns" | "ad-sets" | "ads",
) {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const index = parts.indexOf(part);
  const id = parts[index + 1];
  if (!id || !/^[0-9a-f-]{36}$/i.test(id))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid resource ID is required.",
    );
  return id;
}

