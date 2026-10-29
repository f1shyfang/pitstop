import "server-only";
import { notFound } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { appendCreativeAudit } from "./audit";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";

function workspaceIdFromRequest(request: Request): string {
  const match = new URL(request.url).pathname.match(
    /^\/api\/workspaces\/([^/]+)\/creative(?:\/|$)/,
  );
  if (!match) throw notFound();
  try {
    return decodeURIComponent(match[1]);
  } catch {
    throw notFound();
  }
}

function bindTransaction(
  tx: AppTx,
  principal: CreativePrincipal,
): CreativeTransaction {
  return {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const rows = await tx.execute(creativeSqlStatement(query, values));
      return creativeSqlRows<T>(rows);
    },
    async audit(event) {
      return appendCreativeAudit(tx, {
        ...event,
        workspaceId: principal.workspaceId,
        actorId: principal.actorId,
      });
    },
  };
}

export const sharedCreativeIdentity: CreativeIdentityPort = {
  guardMutation,
  async withWorkspaceRead<T>(
    request: Request,
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ) {
    const actor = await requireActor();
    const workspaceId = workspaceIdFromRequest(request);
    return withWorkspaceMutation(
      actor,
      workspaceId,
      "member",
      (tx, context) => {
        const principal = {
          actorId: context.actor.userId,
          workspaceId: context.workspaceId,
          permissions: new Set([
            "read",
            "write",
            "generate",
            "archive",
          ]) as ReadonlySet<"read" | "write" | "generate" | "archive">,
        };
        return run(principal, bindTransaction(tx, principal));
      },
    );
  },
  async withWorkspaceMutation<T>(
    request: Request,
    required: "member" | "owner",
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ) {
    const actor = await requireActor();
    const workspaceId = workspaceIdFromRequest(request);
    return withWorkspaceMutation(
      actor,
      workspaceId,
      required,
      (tx, context) => {
        const principal = {
          actorId: context.actor.userId,
          workspaceId: context.workspaceId,
          permissions: new Set([
            "read",
            "write",
            "generate",
            "archive",
          ]) as ReadonlySet<"read" | "write" | "generate" | "archive">,
        };
        return run(principal, bindTransaction(tx, principal));
      },
    );
  },
};
