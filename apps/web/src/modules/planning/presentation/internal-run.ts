import "server-only";
import { randomUUID } from "node:crypto";
import type { ServiceCapability } from "@/lib/jobs/service";

export type PlanningJobCapability = ServiceCapability;
export type PlanningJobControls = { maxJobs: number };

export function createPlanningInternalRunHandler(input: {
  authorize(
    request: Request,
    purpose: "planning.jobs.run",
  ): Promise<PlanningJobCapability>;
  run(
    capability: PlanningJobCapability,
    controls: PlanningJobControls,
  ): Promise<unknown>;
}) {
  return async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    if (request.method !== "POST")
      return error(
        405,
        "METHOD_NOT_ALLOWED",
        "Use POST for the internal runner.",
        requestId,
      );
    try {
      // Authenticate the purpose-scoped bearer capability before reading controls or touching job storage.
      const capability = await input.authorize(request, "planning.jobs.run");
      if (capability.purpose !== "planning.jobs.run")
        return error(
          403,
          "FORBIDDEN",
          "Planning runner scope is required.",
          requestId,
        );
      const controls = await readControls(request);
      return Response.json(
        { data: await input.run(capability, controls), meta: { requestId } },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (cause) {
      const status =
        typeof cause === "object" &&
        cause !== null &&
        "status" in cause &&
        typeof cause.status === "number"
          ? cause.status
          : 503;
      const code =
        typeof cause === "object" &&
        cause !== null &&
        "code" in cause &&
        typeof cause.code === "string"
          ? cause.code
          : "PROVIDER_UNAVAILABLE";
      const message =
        status === 401
          ? "Service authentication required."
          : status === 403
            ? "Planning runner scope is disabled."
            : "Planning runner is unavailable.";
      return error(status, code, message, requestId);
    }
  };
}

async function readControls(request: Request): Promise<PlanningJobControls> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json")
    throw Object.assign(new Error("JSON required"), {
      status: 415,
      code: "VALIDATION_ERROR",
    });
  const reader = request.body?.getReader();
  if (!reader)
    throw Object.assign(new Error("Body required"), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024) {
      await reader.cancel();
      throw Object.assign(new Error("Too large"), {
        status: 413,
        code: "VALIDATION_ERROR",
      });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => key !== "maxJobs")
  ) {
    throw Object.assign(new Error("Invalid controls"), {
      status: 422,
      code: "VALIDATION_ERROR",
    });
  }
  const value = (body as Record<string, unknown>).maxJobs ?? 5;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 5)
    throw Object.assign(new Error("Invalid batch size"), {
      status: 422,
      code: "VALIDATION_ERROR",
    });
  return { maxJobs: Number(value) };
}

function error(
  status: number,
  code: string,
  message: string,
  requestId: string,
): Response {
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}
