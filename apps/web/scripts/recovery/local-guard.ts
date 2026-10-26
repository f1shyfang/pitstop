import { createRequire } from "node:module";
import { resolve } from "node:path";

export const ALLOWED_RECOVERY_DATABASE_NAMES = new Set([
  "slowlane_metadata_prefix_20261026",
  "slowlane_metadata_registered_20261026",
]);

export function assertLocalConnectionUrl(
  rawUrl: string,
  expectedDatabaseName?: string,
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Recovery database URL must be a valid PostgreSQL URL");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!new Set(["localhost", "127.0.0.1", "::1"]).has(host)) {
    throw new Error(
      `Recovery database host must be local; refusing host '${host}'`,
    );
  }
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const allowed = expectedDatabaseName
    ? databaseName === expectedDatabaseName
    : ALLOWED_RECOVERY_DATABASE_NAMES.has(databaseName);
  if (!allowed) {
    throw new Error(
      `Recovery database name '${databaseName}' is not in the isolated metadata recovery reservation set`,
    );
  }
  return url;
}

export type Query = (
  sql: string,
  params?: unknown[],
) => Promise<Record<string, unknown>[]>;
export type Close = () => Promise<void>;

type PostgresClient = {
  options: {
    parsers: Record<string, (value: string) => string>;
    serializers: Record<string, (value: string) => string>;
  };
  unsafe(sql: string, params: unknown[]): Promise<Record<string, unknown>[]>;
  end(options?: { timeout: number }): Promise<void>;
};
type PostgresFactory = (
  url: string,
  options: Record<string, unknown>,
) => PostgresClient;

/**
 * Selects the driver with the same precedence as drizzle-kit 0.31.11: `pg`
 * first, then `postgres`. The selected package name is included in receipts.
 */
export async function connectWithKitDriver(url: string): Promise<{
  driver: "pg" | "postgres";
  query: Query;
  close: Close;
}> {
  assertLocalConnectionUrl(url);
  const webRoot = resolve(import.meta.dirname, "../..");
  const kitRequire = createRequire(
    resolve(webRoot, "node_modules/drizzle-kit/bin.cjs"),
  );
  try {
    const pgPath = kitRequire.resolve("pg");
    const pg = kitRequire(pgPath) as {
      Client: new (options: {
        connectionString: string;
      }) => {
        connect(): Promise<void>;
        query(
          sql: string,
          params?: unknown[],
        ): Promise<{ rows: Record<string, unknown>[] }>;
        end(): Promise<void>;
      };
    };
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    return {
      driver: "pg",
      query: async (sql, params = []) => (await client.query(sql, params)).rows,
      close: () => client.end(),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND")
      throw error;
  }

  const appRequire = createRequire(resolve(webRoot, "package.json"));
  const postgresModule = appRequire("postgres") as
    | { default?: PostgresFactory }
    | PostgresFactory;
  const postgres =
    typeof postgresModule === "function"
      ? postgresModule
      : postgresModule.default;
  if (!postgres)
    throw new Error("Could not resolve drizzle-kit selected postgres driver");
  const client = postgres(url, { max: 1, prepare: false });
  for (const type of ["1184", "1082", "1083", "1114"]) {
    client.options.parsers[type] = (value: string) => value;
    client.options.serializers[type] = (value: string) => value;
  }
  return {
    driver: "postgres",
    query: async (sql, params = []) => client.unsafe(sql, params),
    close: () => client.end({ timeout: 5 }),
  };
}

export type LocalDatabaseIdentity = {
  name: string;
  oid: string;
  currentUser: string;
  owner: string;
};

export async function assertDisposableOwnedDatabase(
  query: Query,
  expectedOid: string,
  expectedDatabaseName: string,
  expectedRole: string,
): Promise<LocalDatabaseIdentity> {
  if (!/^\d+$/.test(expectedOid))
    throw new Error(
      "Expected database OID must be supplied as a positive integer string",
    );
  const [identity] = await query(`
    SELECT current_database() AS name,
           current_user AS current_user,
           d.oid::text AS oid,
           pg_get_userbyid(d.datdba) AS owner
      FROM pg_database d
     WHERE d.datname = current_database()
  `);
  if (!identity) throw new Error("Could not identify connected database");
  const result = {
    name: String(identity.name),
    oid: String(identity.oid),
    currentUser: String(identity.current_user),
    owner: String(identity.owner),
  };
  if (result.name !== expectedDatabaseName)
    throw new Error(`Unexpected database name '${result.name}'`);
  if (result.oid !== expectedOid)
    throw new Error(
      `Database OID changed: expected ${expectedOid}, got ${result.oid}`,
    );
  if (result.currentUser !== expectedRole)
    throw new Error(
      `Connected role '${result.currentUser}' does not match granted role '${expectedRole}'`,
    );
  if (result.currentUser !== result.owner)
    throw new Error(
      `Connected role '${result.currentUser}' does not own database '${result.name}'`,
    );
  return result;
}

export async function assertEmptyOwnedDatabase(query: Query): Promise<void> {
  const [row] = await query(`
    SELECT count(*)::int AS count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  `);
  if (Number(row?.count ?? -1) !== 0) {
    throw new Error(
      `Disposable database is not empty; found ${String(row?.count)} relations`,
    );
  }
  const [schemaCount] = await query(`
    SELECT count(*)::int AS count
      FROM pg_namespace
     WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'public')
       AND nspname NOT LIKE 'pg_toast%'
  `);
  if (Number(schemaCount?.count ?? -1) !== 0) {
    throw new Error(
      `Disposable database contains user schemas; found ${String(schemaCount?.count)}`,
    );
  }
  const [extensionCount] = await query(
    `SELECT count(*)::int AS count FROM pg_extension WHERE extname <> 'plpgsql'`,
  );
  if (Number(extensionCount?.count ?? -1) !== 0) {
    throw new Error(
      `Disposable database contains nondefault extensions; found ${String(extensionCount?.count)}`,
    );
  }
}
