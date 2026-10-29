import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";

export const runtime = "nodejs";

export const POST = identityRoute(async (request) => {
  guardMutation(request);
  await requireActor();
  throw new IdentityError("VALIDATION_ERROR", "Use identity bootstrap.", 410);
});
