import { z } from "zod";
import { notFound } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import {
  bindDatasetSchema,
  bindDatasetWorkspace,
  resolveDatasetBindingInTransaction,
} from "@/modules/identity/application/dataset-bindings";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ workspaceId: string }> };
export async function GET(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  return identityRoute(async () => {
    const actor = await requireActor();
    if (!z.uuid().safeParse(workspaceId).success) throw notFound();
    return getDb().transaction((tx) =>
      resolveDatasetBindingInTransaction(tx, actor, workspaceId),
    );
  })(request);
}
export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  return identityRoute(async (incoming) => {
    guardMutation(incoming);
    if (!z.uuid().safeParse(workspaceId).success) throw notFound();
    return bindDatasetWorkspace(
      await requireActor(),
      workspaceId,
      await readJson(incoming, bindDatasetSchema),
    );
  })(request);
}
