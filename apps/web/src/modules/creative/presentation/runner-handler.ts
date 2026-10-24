import { z } from "zod";

const runnerBodySchema = z.object({ limit: z.number().int().min(1).max(50).default(10) }).strict();

export interface CreativeJobRunner {
  runBatch(limit?: number): Promise<{ claimed: number; completed: number }>;
}

export function createCreativeRunnerHandler(dependencies: {
  authorize: (request: Request) => Promise<void>;
  runner: CreativeJobRunner;
  logError?: (error: unknown) => void;
}) {
  return async function POST(request: Request) {
    try {
      await dependencies.authorize(request);
    } catch {
      return Response.json({ error: { code: "UNAUTHENTICATED", message: "Service access is required." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    let body: unknown = {};
    try {
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (contentLength > 2048) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Runner request is too large." } }, { status: 400 });
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 2048) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Runner request is too large." } }, { status: 400 });
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Runner request must be valid JSON." } }, { status: 400 });
    }
    const parsed = runnerBodySchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Invalid runner limit." } }, { status: 400 });
    try {
      const result = await dependencies.runner.runBatch(parsed.data.limit);
      return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      dependencies.logError?.(error);
      return Response.json({ error: { code: "INTERNAL_ERROR", message: "Creative runner failed." } }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
  };
}
