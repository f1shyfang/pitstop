import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type postgres from "postgres";
import { creativeDeletionNativeTarget } from "@/test/creative-deletion-native-target";

type Environment = Readonly<Record<string, string | undefined>>;

/** This opt-in is independent of the historical, server-pinned rehearsals.
 * Resolve authority before constructing a client. Do not accept a generic URL
 * or combine the dedicated grant with another target. */
export function identityNativeTarget(env: Environment = process.env) {
  const raw = env.IDENTITY_CANONICAL_TEST_DATABASE_URL;
  if (raw === undefined) return undefined;
  assert(
    !Object.keys(env).some(
      (key) =>
        env[key] !== undefined &&
        (/^SLOWLANE_(?:TEST_IDENTITY_(?:ACTOR_PREFERENCES|ACTOR_PROVISIONING|PROVENANCE)|IDENTITY_NOOP)_/.test(
          key,
        ) ||
          [
            "TEST_DATABASE_URL",
            "TEST_DATABASE_URL_UNPOOLED",
            "PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL",
          ].includes(key)),
    ),
    "Identity requires a single dedicated test target",
  );
  const target = creativeDeletionNativeTarget(raw, env);
  const url = new URL(raw);
  assert(
    ![
      "/test_identitycanonical_20261105",
      "/test_mvp_workspace_20261105",
    ].includes(url.pathname),
    "Use the dedicated historical allocation for this target",
  );
  const role = decodeURIComponent(url.username);
  const started = env.IDENTITY_CANONICAL_POSTMASTER_START;
  assert(started, "Identity server start attestation required");
  return {
    raw,
    url,
    role,
    database: url.pathname.slice(1),
    async attest(admin: ReturnType<typeof postgres>) {
      const [row] = await admin`
        SELECT current_setting('data_directory') AS directory, current_setting('server_version_num') AS version,
          current_database() AS database, current_user AS role, host(inet_server_addr()) AS address,
          inet_server_port() AS port, d.oid::text AS oid, pg_postmaster_start_time()::text AS started,
          session_user AS session_role, current_setting('role') AS active_role, pg_get_userbyid(d.datdba) AS owner
        FROM pg_database d WHERE d.datname=current_database()`;
      assert(
        row &&
          row.started === started &&
          row.active_role === "none" &&
          row.session_role === role &&
          row.owner === role,
        "Identity session or postmaster changed",
      );
      target.assertIdentity({
        directory: row.directory,
        version: row.version,
        database: row.database,
        role: row.role,
        address: row.address,
        port: row.port,
        oid: row.oid,
      });
      target.assertExtensions(
        await admin<{ extname: string; extversion: string; nspname: string }[]>`
          SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
          WHERE e.extname IN ('vector','pgcrypto')`,
      );
    },
  };
}

/** Older preference and invitation fixtures only have 0000-0002. Run every
 * registered migration inside the owned schema, including explicit locks. */
export async function migrateIdentitySchema(
  client: ReturnType<typeof postgres>,
  namespace: string,
) {
  assert(/^[a-z_]+_[a-f0-9]{32}$/.test(namespace));
  const root = resolve(import.meta.dirname, "../../../..");
  const { entries } = JSON.parse(
    await readFile(resolve(root, "drizzle/meta/_journal.json"), "utf8"),
  );
  const { canonicalSql } = JSON.parse(
    await readFile(resolve(root, "drizzle-native-baseline.json"), "utf8"),
  );
  assert(
    Array.isArray(entries) &&
      entries.length &&
      entries.length === canonicalSql.length,
  );
  await client.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL search_path TO "${namespace}", public`);
    const [row] = await tx`SELECT current_schema() AS namespace`;
    assert.equal(row.namespace, namespace);
    for (const [idx, entry] of entries.entries()) {
      const pin = canonicalSql[idx];
      assert(
        entry.idx === idx &&
          entry.tag === pin.tag &&
          entry.when === pin.when &&
          /^\d{4}_[a-z0-9_]+$/.test(entry.tag),
      );
      const source = await readFile(
        resolve(root, `drizzle/${entry.tag}.sql`),
        "utf8",
      );
      assert.equal(
        createHash("sha256").update(source).digest("hex"),
        pin.sha256,
        entry.tag,
      );
      const sql = source
        .replace(
          /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
          "",
        )
        .replaceAll('"public".', `"${namespace}".`)
        .replaceAll(/\bpublic\./g, `"${namespace}".`);
      for (const statement of sql
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await tx.unsafe(statement);
    }
  });
}
