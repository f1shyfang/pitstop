import "server-only";
import { sql as drizzleSql } from "drizzle-orm";
import { getDb, type AppTx } from "@/lib/db";
import { serviceCapabilityForCli, withServiceWorkspaceMutation } from "@/lib/jobs/service";
import type { CreativeSql, CreativeSqlTransaction } from "./postgres-creative-repository";

type Executor = Pick<AppTx, "execute">;

function fragments(query: string, values: readonly unknown[]) {
  const parts = query.split(/(\$\d+)/g).filter(Boolean);
  const result = parts.map((part) => {
    const match = part.match(/^\$(\d+)$/);
    if (!match) return drizzleSql.raw(part);
    const index = Number(match[1]) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= values.length) throw new Error("Invalid Creative SQL parameter reference.");
    return drizzleSql`${values[index]}`;
  });
  return drizzleSql.join(result, drizzleSql.empty());
}

function bind(executor: Executor): CreativeSqlTransaction {
  return {
    async unsafe<T extends Record<string, unknown>>(query: string, values: readonly unknown[] = []) {
      const rows = await executor.execute(fragments(query, values));
      return Array.from(rows as unknown as Iterable<T>);
    },
  };
}

/** Adapts the owned parameterized SQL repositories to the shared Drizzle AppDb. */
export function createAppCreativeSql(): CreativeSql {
  const database = getDb();
  return {
    ...bind(database),
    async begin<T>(callback: (transaction: CreativeSqlTransaction) => Promise<T>) {
      return database.transaction((tx) => callback(bind(tx)));
    },
    async withServiceWorkspace<T>(workspaceId: string, actorId: string, callback: (transaction: CreativeSqlTransaction) => Promise<T>) {
      const capability = serviceCapabilityForCli("creative.jobs.run");
      return withServiceWorkspaceMutation(capability, { workspaceId, initiatorUserId: actorId }, "member", (tx) => callback(bind(tx)));
    },
  };
}
