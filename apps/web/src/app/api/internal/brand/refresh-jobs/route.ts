import { z } from "zod";
import { IdentityError } from "../../../../../lib/api/errors";
import { identityRoute } from "../../../../../lib/api/route";
import { readJson } from "../../../../../lib/api/validation";
import { getBrandComposition } from "../../../../../modules/brand/presentation/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = identityRoute(async (request: Request) => {
  const composition = getBrandComposition();
  if (!composition.refreshRunner)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Brand job runner is not configured.",
    );
  const body = await readJson(
    request,
    z.object({ maxJobs: z.number().int().min(1).max(10).default(1) }).strict(),
  );
  return composition.refreshRunner.run(request, body.maxJobs);
});
