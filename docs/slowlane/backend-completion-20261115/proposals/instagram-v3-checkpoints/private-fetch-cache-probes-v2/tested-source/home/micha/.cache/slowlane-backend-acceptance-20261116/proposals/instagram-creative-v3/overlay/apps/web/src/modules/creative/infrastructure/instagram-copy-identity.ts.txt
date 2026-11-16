import "server-only";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "@/modules/creative/domain/contracts";
import { appendCreativeAudit } from "@/modules/creative/infrastructure/audit";
import {
  creativeSqlRows,
  creativeSqlStatement,
} from "@/modules/creative/infrastructure/drizzle-sql-bridge";
import {
  type InstagramCopyBudget,
  withInstagramCopyTransaction,
} from "./instagram-copy-budget";

export function createInstagramCopyIdentity(
  db: AppDb,
  workspaceId: string,
  budget: InstagramCopyBudget,
): CreativeIdentityPort {
  async function scoped<T>(
    request: Request,
    required: "owner" | "member",
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ) {
    const match = new URL(request.url).pathname.match(
      /^\/api\/workspaces\/([^/]+)\/creative(?:\/|$)/,
    );
    if (!match || decodeURIComponent(match[1]) !== workspaceId)
      throw new Error("instagram_copy_scope_mismatch");
    return withInstagramCopyTransaction(db, budget, async (tx) => {
      const actor = await requireActor({ tx });
      budget.remaining();
      const context = await requireWorkspaceInTransaction(
        tx,
        actor,
        workspaceId,
        required,
      );
      const principal: CreativePrincipal = {
        actorId: context.actor.userId,
        workspaceId: context.workspaceId,
        permissions: new Set(["read", "write", "generate", "archive"]),
      };
      const bound: CreativeTransaction = {
        appTx: tx,
        workspaceContext: context,
        async unsafe<T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) {
          return creativeSqlRows<T>(
            await tx.execute(creativeSqlStatement(query, values)),
          );
        },
        audit: (event) =>
          appendCreativeAudit(tx, {
            ...event,
            workspaceId: principal.workspaceId,
            actorId: principal.actorId,
          }),
      };
      return run(principal, bound);
    });
  }
  return {
    guardMutation,
    withWorkspaceRead: (request, run) => scoped(request, "member", run),
    withWorkspaceMutation: scoped,
  };
}
