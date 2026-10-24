import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalDb = globalThis as typeof globalThis & {
  __slowlanePostgres?: ReturnType<typeof postgres>;
  __slowlaneDb?: ReturnType<typeof drizzle<typeof schema>>;
};
let client = globalDb.__slowlanePostgres;
let database = globalDb.__slowlaneDb;
export type AppDb = NonNullable<typeof database>;
export type AppTx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];
export function getDb(): AppDb {
  if (!database) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Database configuration unavailable");
    client = postgres(url, {
      max: 5,
      prepare: false,
      connect_timeout: 10,
      idle_timeout: 20,
      connection: { statement_timeout: 10_000, lock_timeout: 5_000 },
    });
    database = drizzle(client, { schema });
    if (process.env.NODE_ENV !== "production") {
      globalDb.__slowlanePostgres = client;
      globalDb.__slowlaneDb = database;
    }
  }
  return database;
}
export async function closeDb(): Promise<void> {
  if (client) await client.end({ timeout: 5 });
  client = undefined;
  database = undefined;
  delete globalDb.__slowlanePostgres;
  delete globalDb.__slowlaneDb;
}
