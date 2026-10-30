import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

const EXPECTED = Object.freeze({
  host: "127.0.0.1",
  migrationDatabase: "brand_kit_ci",
  testDatabase: "test_brand_kit_ci",
  user: "brand_kit_ci",
  password: "brand_kit_ci_password",
});

export function validateBrandCiTarget(env) {
  const required = [
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "TEST_DATABASE_URL",
    "TEST_DATABASE_URL_UNPOOLED",
  ];
  const values = Object.fromEntries(
    required.map((name) => {
      const value = env[name];
      if (!value) throw new Error(`${name} is required for native CI.`);
      return [name, value];
    }),
  );
  if (
    values.DATABASE_URL !== values.DATABASE_URL_UNPOOLED ||
    values.TEST_DATABASE_URL !== values.TEST_DATABASE_URL_UNPOOLED
  ) {
    throw new Error(
      "Pooled and unpooled URLs must match within each CI database.",
    );
  }

  const migrationUrl = parseAndValidateUrl(
    values.DATABASE_URL,
    EXPECTED.migrationDatabase,
  );
  const testUrl = parseAndValidateUrl(
    values.TEST_DATABASE_URL,
    EXPECTED.testDatabase,
  );
  for (const property of ["hostname", "port", "username", "password"]) {
    if (migrationUrl[property] !== testUrl[property]) {
      throw new Error("Migration and test URLs must use the same CI service.");
    }
  }
  return {
    migrationUrl: values.DATABASE_URL,
    testUrl: values.TEST_DATABASE_URL,
  };
}

export async function verifyFreshBrandCiDatabase(env) {
  const { migrationUrl, testUrl } = validateBrandCiTarget(env);
  const migrationClient = createClient(migrationUrl);
  let serverVersion;
  try {
    const [identity] = await migrationClient`
      SELECT current_database() AS database,
             current_user AS role,
             version() AS version
    `;
    if (
      identity?.database !== EXPECTED.migrationDatabase ||
      identity?.role !== EXPECTED.user ||
      !/^PostgreSQL 16(?:\.|\s)/.test(identity.version)
    ) {
      throw new Error(
        "Connected migration database did not match the fresh PostgreSQL 16 service.",
      );
    }
    serverVersion = identity.version;
    await assertFreshDatabase(migrationClient);

    const [existingTestDatabase] = await migrationClient`
      SELECT count(*)::int AS count
      FROM pg_catalog.pg_database
      WHERE datname = ${EXPECTED.testDatabase}
    `;
    if (existingTestDatabase?.count !== 0) {
      throw new Error(
        "CI PostgreSQL service already contains the test database.",
      );
    }
    await migrationClient.unsafe(`CREATE DATABASE "${EXPECTED.testDatabase}"`);

    const sourceHead = env.GITHUB_SHA;
    if (sourceHead && !/^[0-9a-f]{40}$/i.test(sourceHead)) {
      throw new Error("GITHUB_SHA must be a full source commit SHA.");
    }
    console.log(`Verified native PostgreSQL ${serverVersion}`);
    console.log(
      `Verified fresh migration database=${identity.database}, role=${identity.role}`,
    );
    if (sourceHead) console.log(`Preflight event GITHUB_SHA=${sourceHead}`);
  } finally {
    await migrationClient.end({ timeout: 2 });
  }

  const testClient = createClient(testUrl);
  try {
    const [identity] = await testClient`
      SELECT current_database() AS database,
             current_user AS role,
             version() AS version
    `;
    if (
      identity?.database !== EXPECTED.testDatabase ||
      identity?.role !== EXPECTED.user ||
      !/^PostgreSQL 16(?:\.|\s)/.test(identity.version)
    ) {
      throw new Error(
        "Connected test database did not match the fresh CI service.",
      );
    }
    await assertFreshDatabase(testClient);
    console.log(
      `Verified fresh test database=${identity.database}, role=${identity.role}`,
    );
  } finally {
    await testClient.end({ timeout: 2 });
  }
}

function parseAndValidateUrl(value, expectedDatabase) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The CI database URL is invalid.");
  }
  if (url.protocol !== "postgres:") {
    throw new Error("Native CI requires postgres:// URLs.");
  }
  if (url.search || url.hash) {
    throw new Error(
      "Native CI database URLs must not override service connection options.",
    );
  }
  if (url.hostname !== EXPECTED.host) {
    throw new Error(
      "Native CI database host must be the loopback service host.",
    );
  }
  if (decodeURIComponent(url.pathname.slice(1)) !== expectedDatabase) {
    throw new Error(
      "Native CI database name does not match its disposable service database.",
    );
  }
  if (
    decodeURIComponent(url.username) !== EXPECTED.user ||
    decodeURIComponent(url.password) !== EXPECTED.password
  ) {
    throw new Error(
      "Native CI database credentials do not match the disposable service.",
    );
  }
  if (
    !/^\d+$/.test(url.port) ||
    Number(url.port) < 1 ||
    Number(url.port) > 65535
  ) {
    throw new Error("Native CI requires the mapped PostgreSQL service port.");
  }
  return url;
}

function createClient(url) {
  return postgres(url, {
    max: 1,
    connect_timeout: 5,
    idle_timeout: 1,
    prepare: false,
  });
}

async function assertFreshDatabase(client) {
  const [catalog] = await client`
    SELECT
      (SELECT count(*)::int
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname NOT IN ('pg_catalog', 'information_schema')
         AND namespace.nspname NOT LIKE 'pg_%'
         AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')) AS relation_count,
      (SELECT count(*)::int
       FROM pg_catalog.pg_namespace AS namespace
       WHERE namespace.nspname NOT IN ('pg_catalog', 'information_schema', 'public')
         AND namespace.nspname NOT LIKE 'pg_%') AS schema_count
  `;
  if (catalog?.relation_count !== 0 || catalog?.schema_count !== 0) {
    throw new Error(
      "CI PostgreSQL database is not fresh; migrations were not run.",
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await verifyFreshBrandCiDatabase(process.env);
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Native CI database verification failed.",
    );
    process.exitCode = 1;
  }
}
