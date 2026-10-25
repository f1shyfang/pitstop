import "server-only";
import { guardMutation } from "@/lib/api/route";
import { notFound } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { type AppTx } from "@/lib/db";
import type { CreativeIdentityPort, CreativePrincipal, CreativeTransaction } from "../domain/contracts";

function workspaceIdFromRequest(request: Request): string {
  const match = new URL(request.url).pathname.match(/^\/api\/workspaces\/([^/]+)\/creative(?:\/|$)/);
  if (!match) throw notFound();
  try { return decodeURIComponent(match[1]); } catch { throw notFound(); }
}

function bindTransaction(tx: AppTx): CreativeTransaction {
  return {
    async unsafe<T extends Record<string, unknown>>(query: string, values: readonly unknown[] = []) {
      const fragments = query.split(/(\$\d+)/g).filter(Boolean).map((part) => {
        const match = part.match(/^\$(\d+)$/);
        if (match) return sql`${values[Number(match[1]) - 1]}`;
        return sql.raw(part);
      });
      const rows = await tx.execute(sql.join(fragments, sql.empty()));
      return Array.from(rows as unknown as Iterable<T>);
    },
  };
}

// Keep Drizzle SQL construction local to this adapter; no query values are concatenated into SQL text.
import { sql } from "drizzle-orm";

export const sharedCreativeIdentity: CreativeIdentityPort = {
  guardMutation,
  async withWorkspaceRead<T>(request: Request, run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>) {
    const actor = await requireActor();
    const workspaceId = workspaceIdFromRequest(request);
    return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
      run({ actorId: context.actor.userId, workspaceId: context.workspaceId, permissions: new Set(["read", "write", "generate", "archive"]) }, bindTransaction(tx)),
    );
  },
  async withWorkspaceMutation<T>(request: Request, required: "member" | "owner", run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>) {
    const actor = await requireActor();
    const workspaceId = workspaceIdFromRequest(request);
    return withWorkspaceMutation(actor, workspaceId, required, (tx, context) =>
      run({ actorId: context.actor.userId, workspaceId: context.workspaceId, permissions: new Set(["read", "write", "generate", "archive"]) }, bindTransaction(tx)),
    );
  },
};
