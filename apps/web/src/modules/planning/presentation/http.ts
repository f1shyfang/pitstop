import "server-only";
import {
  type PlanningCapability,
  PlanningError,
  type PlanningScope,
  requireCapability,
  requireObject,
} from "../domain/contracts";

export type PlanningHttpCommand = {
  method: string;
  segments: string[];
  query: URLSearchParams;
  body: Record<string, unknown> | null;
  scope: PlanningScope;
  idempotencyKey: string | null;
};

export interface PlanningHttpPorts {
  resolveScope(
    request: Request,
    required: PlanningCapability,
  ): Promise<PlanningScope>;
  guardMutation(request: Request): void;
  dispatch(
    command: PlanningHttpCommand,
  ): Promise<{ data: unknown; status?: number }>;
}

const readOnly = new Set(["GET", "HEAD"]);
const routes: Array<{
  method: string;
  path: RegExp;
  capability: PlanningCapability;
}> = [
  {
    method: "GET",
    path: /^campaigns\/[^/]+\/research$/u,
    capability: "planning.read",
  },
  {
    method: "POST",
    path: /^campaigns\/[^/]+\/research$/u,
    capability: "planning.approve",
  },
  {
    method: "GET",
    path: /^relay-policy-accounts$/u,
    capability: "planning.approve",
  },
  { method: "GET", path: /^objective$/u, capability: "planning.read" },
  { method: "PATCH", path: /^objective$/u, capability: "planning.edit" },
  {
    method: "GET",
    path: /^(accounts|audiences|angles|angle-suggestions|campaigns|threads|calendar|review-queue|preferences|relay-policies)$/u,
    capability: "planning.read",
  },
  {
    method: "POST",
    path: /^(audiences|angles|campaigns|threads|angle-suggestions)$/u,
    capability: "planning.edit",
  },
  {
    method: "PATCH",
    path: /^relay-policies\/[^/]+$/u,
    capability: "planning.approve",
  },
  {
    method: "PATCH",
    path: /^(audiences|angles|campaigns|threads|preferences)(\/[^/]+)?$/u,
    capability: "planning.edit",
  },
  {
    method: "POST",
    path: /^(audiences|angles)\/[^/]+\/archive$/u,
    capability: "planning.edit",
  },
  {
    method: "POST",
    path: /^campaigns\/[^/]+\/(review|revise|archive)$/u,
    capability: "planning.edit",
  },
  {
    method: "POST",
    path: /^campaigns\/[^/]+\/approve$/u,
    capability: "planning.approve",
  },
  {
    method: "GET",
    path: /^campaigns\/[^/]+(\/briefs)?$/u,
    capability: "planning.read",
  },
  { method: "GET", path: /^briefs\/[^/]+$/u, capability: "planning.read" },
  {
    method: "GET",
    path: /^threads\/[^/]+(\/messages)?$/u,
    capability: "planning.read",
  },
  {
    method: "POST",
    path: /^threads\/[^/]+\/messages$/u,
    capability: "planning.chat",
  },
  { method: "PATCH", path: /^threads\/[^/]+$/u, capability: "planning.edit" },
  { method: "GET", path: /^requests\/[^/]+$/u, capability: "planning.read" },
  {
    method: "POST",
    path: /^requests\/[^/]+\/(retry|cancel)$/u,
    capability: "planning.chat",
  },
  {
    method: "POST",
    path: /^proposals\/[^/]+\/(accept|reject)$/u,
    capability: "planning.edit",
  },
  {
    method: "GET",
    path: /^suggestion-results\/[^/]+$/u,
    capability: "planning.read",
  },
  {
    method: "POST",
    path: /^suggestion-results\/[^/]+\/accept$/u,
    capability: "planning.edit",
  },
];

export function createPlanningHttpHandler(ports: PlanningHttpPorts) {
  return async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      const segments = url.pathname.split("/").filter(Boolean).slice(2);
      const path = segments.join("/");
      const method = request.method.toUpperCase();
      const match = routes.find(
        (item) => item.method === method && item.path.test(path),
      );
      if (!match)
        return failure(
          404,
          "NOT_FOUND",
          "Planning route not found.",
          requestId,
        );
      if (!readOnly.has(method)) ports.guardMutation(request);
      const scope = await ports.resolveScope(request, match.capability);
      requireCapability(scope, match.capability);
      const body = readOnly.has(method) ? null : await readBody(request);
      const idempotencyKey = request.headers.get("Idempotency-Key");
      if (!readOnly.has(method) && !idempotencyKey) {
        throw new PlanningError(
          "INVALID_INPUT",
          "Idempotency-Key is required.",
          400,
        );
      }
      const result = await ports.dispatch({
        method,
        segments,
        query: url.searchParams,
        body,
        scope,
        idempotencyKey,
      });
      return Response.json(
        { data: result.data, meta: { requestId } },
        {
          status: result.status ?? 200,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    } catch (error) {
      if (error instanceof PlanningError)
        return failure(
          error.status,
          canonicalErrorCode(error.code),
          error.message,
          requestId,
          error.fieldErrors,
        );
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        typeof error.status === "number"
      ) {
        const code =
          error.status === 401
            ? "UNAUTHENTICATED"
            : error.status === 403
              ? "FORBIDDEN"
              : error.status === 404
                ? "NOT_FOUND"
                : error.status === 409
                  ? "CONFLICT"
                  : error.status === 422
                    ? "VALIDATION_ERROR"
                    : error.status === 429
                      ? "RATE_LIMITED"
                      : error.status >= 500
                        ? "PROVIDER_UNAVAILABLE"
                        : "VALIDATION_ERROR";
        const safeMessage =
          code === "UNAUTHENTICATED"
            ? "Sign in to continue."
            : code === "FORBIDDEN"
              ? "You cannot do that in this workspace."
              : code === "NOT_FOUND"
                ? "Resource not found."
                : code === "CONFLICT"
                  ? "This item changed. Refresh and try again."
                  : code === "VALIDATION_ERROR"
                    ? "The request is invalid."
                    : code === "RATE_LIMITED"
                      ? "Try again shortly."
                      : "Planning is temporarily unavailable.";
        return failure(error.status, code, safeMessage, requestId);
      }
      return failure(
        503,
        "FOUNDATION_UNAVAILABLE",
        "Planning is temporarily unavailable for this workspace.",
        requestId,
      );
    }
  };
}

function canonicalErrorCode(
  code: PlanningError["code"],
):
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE" {
  switch (code) {
    case "NOT_FOUND":
      return "NOT_FOUND";
    case "RATE_LIMITED":
      return "RATE_LIMITED";
    case "FORBIDDEN":
      return "FORBIDDEN";
    case "INVALID_INPUT":
      return "VALIDATION_ERROR";
    case "VERSION_CONFLICT":
    case "INVALID_TRANSITION":
    case "IDEMPOTENCY_CONFLICT":
    case "ATTEMPT_LIMIT":
    case "OUTCOME_UNKNOWN":
      return "CONFLICT";
    case "FOUNDATION_UNAVAILABLE":
    case "DEPENDENCY_UNAVAILABLE":
      return "PROVIDER_UNAVAILABLE";
  }
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new PlanningError("INVALID_INPUT", "Send a JSON request body.", 415);
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > 16_384)
    throw new PlanningError(
      "INVALID_INPUT",
      "Request body exceeds the current shared 16 KiB limit.",
      413,
    );
  const reader = request.body?.getReader();
  if (!reader)
    throw new PlanningError("INVALID_INPUT", "Request body is required.", 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 16_384) {
      await reader.cancel();
      throw new PlanningError(
        "INVALID_INPUT",
        "Request body exceeds the current shared 16 KiB limit.",
        413,
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    throw new PlanningError(
      "INVALID_INPUT",
      "Request body is not valid JSON.",
      400,
    );
  }
  return requireObject(parsed);
}

function failure(
  status: number,
  code: string,
  message: string,
  requestId: string,
  fields?: Record<string, string[]>,
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        requestId,
        ...(fields
          ? {
              fields: Object.fromEntries(
                Object.entries(fields).map(([key, values]) => [
                  key,
                  values[0] ?? "Invalid value.",
                ]),
              ),
            }
          : {}),
      },
    },
    {
      status,
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
