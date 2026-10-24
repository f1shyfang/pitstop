import { z } from "zod";
import { BrandError } from "../../../../../modules/brand/domain/errors";
import { PRIVATE_HEADERS, readJson } from "../../../../../modules/brand/presentation/http";
import { getBrandComposition } from "../../../../../modules/brand/presentation/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  try {
    const composition = getBrandComposition();
    if (!composition.refreshRunner) throw new BrandError("dependency_unavailable", "Brand job runner is not configured.", 503);
    const body = await readJson(request);
    const parsed = z.object({ maxJobs: z.number().int().min(1).max(10).default(1) }).strict().safeParse(body);
    if (!parsed.success) throw new BrandError("validation", "maxJobs must be between 1 and 10.", 422);
    // The installed runner must call requireServiceCapability(request, "brand.jobs.run").
    return Response.json({ data: await composition.refreshRunner.run(request, parsed.data.maxJobs), meta: { requestId } }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    if (error instanceof BrandError) return Response.json({ error: { code: error.code === "validation" ? "VALIDATION_ERROR" : "PROVIDER_UNAVAILABLE", message: error.message, requestId } }, { status: error.status, headers: PRIVATE_HEADERS });
    return Response.json({ error: { code: "INTERNAL_ERROR", message: "Brand job request failed.", requestId } }, { status: 500, headers: PRIVATE_HEADERS });
  }
}
