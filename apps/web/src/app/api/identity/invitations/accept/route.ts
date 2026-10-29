import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { acceptInvitation } from "@/modules/identity/application/invitations";
export const runtime = "nodejs";
export const POST = identityRoute(async (request) => {
  guardMutation(request);
  const { token } = await readJson(
    request,
    z.object({ token: z.string().min(1).max(512) }).strict(),
  );
  return acceptInvitation(token);
});
