import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import {
  createWorkspace,
  listWorkspaces,
} from "@/modules/identity/application/core";
import { parseLimit } from "@/modules/identity/domain/cursor";

const body = z
  .object({ name: z.string().min(1).max(100), operationId: z.string().uuid() })
  .strict();
export const runtime = "nodejs";
export const GET = identityRoute(async (request) => {
  const actor = await requireActor();
  const url = new URL(request.url);
  return listWorkspaces(
    actor,
    url.searchParams.get("cursor") ?? undefined,
    parseLimit(url.searchParams.get("limit")),
  );
});
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const bodyValue = await readJson(request, body);
  const actor = await requireActor();
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;
  try {
    workspace = await createWorkspace(actor, bodyValue);
  } catch (error) {
    if (error instanceof PilotPersistenceError)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Pilot storage is unavailable.",
      );
    throw error;
  }
  return { workspace };
});
