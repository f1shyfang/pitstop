import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { identityRoute, readBinaryBody } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import {
  decideSocialAttestations,
  reviewSocialAttestations,
} from "@/modules/brand/application/social-attestations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ workspaceId: string }> };
async function run(request: Request, context: Params, write: boolean) {
  return identityRoute(async () => {
    const actor = await requireActor();
    const { workspaceId } = await context.params;
    if (!z.uuid().safeParse(workspaceId).success)
      throw new IdentityError("VALIDATION_ERROR", "Invalid workspace.");
    const scope = { actor, workspaceId };
    if (!write)
      return getDb().transaction((tx) => reviewSocialAttestations(tx, scope));
    const maxBytes = 65536;
    const bytes = await readBinaryBody(request, {
      maxBytes,
      contentType: "application/json",
    });
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new IdentityError("VALIDATION_ERROR", "Use valid JSON.");
    }
    return getDb().transaction((tx) =>
      decideSocialAttestations(tx, scope, raw),
    );
  })(request);
}
export const GET = (request: Request, context: Params) =>
  run(request, context, false);
export const POST = (request: Request, context: Params) =>
  run(request, context, true);
