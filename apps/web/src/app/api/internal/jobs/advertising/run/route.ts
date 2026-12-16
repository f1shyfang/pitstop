import { z } from "zod";
import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireServiceCapability } from "@/lib/jobs/service";
import { runAdvertisingJobBatch } from "@/modules/advertising/application/server-composition";
import { configuredRemoteAdvertisingStopRuntime } from "@/modules/advertising/infrastructure/remote-stop-runtime";

export const runtime = "nodejs";

export const POST = identityRoute(async (request) => {
  const capability = requireServiceCapability(request, "advertising.jobs.run");
  const input = await readJson(
    request,
    z.union([
      z
        .object({
          limit: z.number().int().min(1).max(25).optional(),
          budgetMs: z.number().int().min(1_000).max(30_000).optional(),
        })
        .strict(),
      z
        .object({
          stopId: z.uuid(),
          budgetMs: z.number().int().min(1_000).max(30_000).optional(),
          readOnly: z.boolean().optional(),
        })
        .strict(),
    ]),
  );
  if ("stopId" in input)
    return configuredRemoteAdvertisingStopRuntime().run(
      capability,
      input.stopId,
      { budgetMs: input.budgetMs, readOnly: input.readOnly },
    );
  return runAdvertisingJobBatch(capability, input);
});
