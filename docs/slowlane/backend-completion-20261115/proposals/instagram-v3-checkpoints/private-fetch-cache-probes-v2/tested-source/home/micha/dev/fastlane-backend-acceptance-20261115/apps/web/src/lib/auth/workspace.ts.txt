import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Role } from "@/lib/api/contracts";
import { IdentityError, notFound } from "@/lib/api/errors";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { type WorkspaceId, workspaceId } from "@/modules/identity/domain/ids";
import type { Actor } from "./actor";
export type WorkspaceContext = Readonly<{
  workspaceId: WorkspaceId;
  actor: Actor;
  role: Role;
}>;
async function check(
  tx: AppTx,
  actor: Actor,
  raw: string,
  required?: "member" | "owner",
  lock = false,
): Promise<WorkspaceContext> {
  const wid = workspaceId(raw);
  if (lock)
    await tx.execute(
      sql`select id from identity_workspaces where id = ${raw} for update`,
    );
  const [ws] = await tx
    .select({
      id: identityWorkspaces.id,
      ownerUserId: identityWorkspaces.ownerUserId,
    })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, raw))
    .limit(1);
  if (!ws) throw notFound();
  const [membership] = await tx
    .select({ userId: identityMemberships.userId })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, raw),
        eq(identityMemberships.userId, actor.userId),
      ),
    )
    .limit(1);
  if (!membership) throw notFound();
  const role: Role = ws.ownerUserId === actor.userId ? "owner" : "member";
  if (required === "owner" && role !== "owner")
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  return { workspaceId: wid, actor, role };
}
export async function requireWorkspace(
  actor: Actor,
  id: string,
  required: "member" | "owner" = "member",
): Promise<WorkspaceContext> {
  return getDb().transaction((tx) => check(tx, actor, id, required));
}
export async function requireWorkspaceInTransaction(
  tx: AppTx,
  actor: Actor,
  id: string,
  required: "member" | "owner" = "member",
): Promise<WorkspaceContext> {
  return check(tx, actor, id, required, true);
}
export async function withWorkspaceMutation<T>(
  actor: Actor,
  id: string,
  required: "member" | "owner",
  run: (tx: AppTx, ctx: WorkspaceContext) => Promise<T>,
): Promise<T> {
  return withWorkspaceMutationInDb(getDb(), actor, id, required, run);
}
export async function withWorkspaceMutationInDb<T>(
  db: AppDb,
  actor: Actor,
  id: string,
  required: "member" | "owner",
  run: (tx: AppTx, ctx: WorkspaceContext) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) =>
    run(tx, await requireWorkspaceInTransaction(tx, actor, id, required)),
  );
}
