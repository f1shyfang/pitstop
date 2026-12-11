import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { updateActorPreferences } from "@/modules/identity/application/preferences";
import { ACTOR_TIME_ZONES } from "@/modules/identity/domain/prefs";

const body = z
  .object({
    version: z.number().int().positive(),
    selectedWorkspaceId: z.string().uuid().nullable().optional(),
    timezone: z.enum(ACTOR_TIME_ZONES).optional(),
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
