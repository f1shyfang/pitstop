import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import {
  createWorkspace,
  listWorkspaces,
} from "@/modules/identity/application/core";

const body = z
  .object({ name: z.string().min(1).max(100), operationId: z.string().uuid() })
  .strict();
export const runtime = "nodejs";
export const GET = identityRoute(async (request) => {
  const actor = await requireActor();
  return listWorkspaces(
    actor,
    new URL(request.url).searchParams.get("cursor") ?? undefined,
  );
});
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const bodyValue = await readJson(request, body);
  const actor = await requireActor();
  const workspace = await createWorkspace(actor, bodyValue);
  return { workspace };
});
