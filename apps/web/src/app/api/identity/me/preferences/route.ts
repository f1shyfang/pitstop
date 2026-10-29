import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { updateActorPreferences } from "@/modules/identity/application/preferences";

const body = z
  .object({
    version: z.number().int().positive(),
    selectedWorkspaceId: z.string().uuid().nullable().optional(),
    timezone: z
      .enum([
        "Australia/Sydney",
        "Australia/Perth",
        "Pacific/Auckland",
        "Europe/London",
        "America/New_York",
        "America/Los_Angeles",
        "UTC",
      ])
      .optional(),
    region: z
      .enum(["AU", "NZ", "GB", "US", "CA", "SG", "IN"])
      .nullable()
      .optional(),
  })
  .strict();
export const runtime = "nodejs";
export const PATCH = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(request, body);
  const actor = await requireActor();
  return updateActorPreferences(getDb(), actor, input);
});
