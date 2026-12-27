import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { socialGrantChangeSchema } from "@/modules/creative/social-posts/domain/contracts";
import {
  readSocialPermissionsInTransaction,
  setSocialPermissionsInTransaction,
} from "@/modules/identity/application/social-access";

export const runtime = "nodejs";
const workspace = z.strictObject({ workspaceId: z.uuid() });
const target = workspace.extend({ actorId: z.uuid() });

function query<T>(request: Request, schema: z.ZodType<T>) {
  const params = new URL(request.url).searchParams;
  const values = Object.fromEntries(params);
  const parsed = schema.safeParse(values);
  if (!parsed.success || params.size !== Object.keys(values).length)
    throw new IdentityError("VALIDATION_ERROR", "Invalid permission scope.");
  return parsed.data;
}

export const GET = identityRoute(async (request) => {
  const { workspaceId, actorId } = query(request, target);
  return getDb().transaction(async (tx) => {
    const actor = await requireActor({ tx });
    return readSocialPermissionsInTransaction(
      tx,
      { actor, workspaceId },
      actorId,
    );
  });
});

export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const { workspaceId } = query(request, workspace);
  const change = await readJson(request, socialGrantChangeSchema);
  return getDb().transaction(async (tx) => {
    const actor = await requireActor({ tx });
    return setSocialPermissionsInTransaction(
      tx,
      { actor, workspaceId },
      change,
    );
  });
});
