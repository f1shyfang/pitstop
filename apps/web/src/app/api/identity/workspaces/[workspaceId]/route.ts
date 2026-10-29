import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import {
  getWorkspace,
  renameWorkspace,
} from "@/modules/identity/application/workspaces";

const body = z
  .object({
    name: z.string().min(1).max(100),
    version: z.number().int().positive(),
  })
  .strict();
function wid(request: Request) {
  const id = new URL(request.url).pathname.split("/").at(-1);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return id;
}
export const runtime = "nodejs";
export const GET = identityRoute(async (request) =>
  getWorkspace(await requireActor(), wid(request)),
);
export const PATCH = identityRoute(async (request) => {
  guardMutation(request);
  return renameWorkspace(
    await requireActor(),
    wid(request),
    await readJson(request, body),
  );
});
