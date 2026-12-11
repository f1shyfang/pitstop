import { z } from "zod";
import {
  GeneratedOutputDeletionError,
  type GeneratedOutputDeletionInput,
  type GeneratedOutputDeletionReceipt,
} from "../application/generated-output-deletion";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import {
  errorResponse,
  readBoundedJson,
  sharedIdentityErrorResponse,
  successResponse,
} from "./http-utils";

const command = z
  .object({ expectedVersion: z.number().int().positive().max(2147483645) })
  .strict();
export function createGeneratedOutputDeletionHandler(dependencies: {
  identity: CreativeIdentityPort;
  admit(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    input: GeneratedOutputDeletionInput,
  ): Promise<GeneratedOutputDeletionReceipt>;
  logError?: (error: unknown) => void;
}) {
  return async (request: Request, mediaId: string): Promise<Response> => {
    try {
      dependencies.identity.guardMutation(request);
      if (!z.string().uuid().safeParse(mediaId).success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Invalid media identifier.",
          400,
        );
      const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
      if (idempotencyKey.trim().length < 8 || idempotencyKey.length > 200)
        return errorResponse(
          "VALIDATION_ERROR",
          "A bounded deletion idempotency key is required.",
          400,
        );
      let body: unknown;
      try {
        body = await readBoundedJson(request, 1024);
      } catch {
        return errorResponse(
          "VALIDATION_ERROR",
          "A bounded JSON deletion request is required.",
          400,
        );
      }
      const parsed = command.safeParse(body);
      if (!parsed.success)
        return errorResponse(
          "VALIDATION_ERROR",
          "Invalid media deletion request.",
          400,
        );
      const result = await dependencies.identity.withWorkspaceMutation(
        request,
        "member",
        (principal, tx) =>
          dependencies.admit(tx, principal, {
            mediaId: mediaId.toLowerCase(),
            expectedVersion: parsed.data.expectedVersion,
            idempotencyKey,
          }),
      );
      return successResponse(result, 202);
    } catch (error) {
      const identity = sharedIdentityErrorResponse(error);
      if (identity) return identity;
      if (error instanceof GeneratedOutputDeletionError)
        return errorResponse(
          error.code,
          error.message,
          {
            NOT_FOUND: 404,
            CONFLICT: 409,
            FORBIDDEN: 403,
            PROVIDER_UNAVAILABLE: 503,
          }[error.code],
        );
      dependencies.logError?.(error);
      return errorResponse(
        "INTERNAL_ERROR",
        "Media deletion could not be admitted.",
        500,
      );
    }
  };
}
