import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import {
  assertMigrationLedgerPrefix,
  readRegisteredMigrations,
  runRegisteredMigrations,
} from "./schema-parity-migration-ledger";

const web = fileURLToPath(new URL("../../../", import.meta.url));
const source = join(web, "drizzle");
const journal = JSON.parse(
  readFileSync(join(source, "meta/_journal.json"), "utf8"),
);

describe("registered migration ledger admission", () => {
  it("binds every journal entry to actual SQL and accepts future entries without a fixed head", () => {
    const registered = readRegisteredMigrations(source);
    expect(registered).toHaveLength(journal.entries.length);
    const temp = mkdtempSync(join(tmpdir(), "slowlane-ledger-source-"));
    try {
      mkdirSync(join(temp, "meta"));
      const entries = journal.entries.slice(0, 2);
      for (const entry of entries)
        writeFileSync(
          join(temp, `${entry.tag}.sql`),
          readFileSync(join(source, `${entry.tag}.sql`)),
        );
      const future = {
        ...entries[1],
        idx: 2,
        tag: "9999_future",
        when: entries[1].when + 1,
      };
      writeFileSync(join(temp, "9999_future.sql"), "SELECT 1;");
      const save = (value: unknown[]) =>
        writeFileSync(
          join(temp, "meta/_journal.json"),
          JSON.stringify({ ...journal, entries: value }),
        );
      save([...entries, future]);
      expect(readRegisteredMigrations(temp).slice(0, 2)).toEqual(
        registered.slice(0, 2),
      );
      writeFileSync(join(temp, `${entries[0].tag}.sql`), "SELECT 2;");
      expect(readRegisteredMigrations(temp)[0].hash).not.toBe(
        registered[0].hash,
      );
      save([...entries, { ...future, when: entries[1].when }]);
      expect(() => readRegisteredMigrations(temp)).toThrow("timestamps");
      save([...entries, { ...future, tag: entries[0].tag }]);
      expect(() => readRegisteredMigrations(temp)).toThrow("duplicate");
      save([...entries, { ...future, idx: 4 }]);
      expect(() => readRegisteredMigrations(temp)).toThrow("contiguous");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("rejects configuration bypass arguments before reading environment or connecting", () => {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(web, "src/lib/db/schema-parity-migration-ledger.ts"),
        "--config",
        "/tmp/untrusted.config.ts",
      ],
      { cwd: web, encoding: "utf8" },
    );
    expect(child.status).toBe(1);
    expect(child.stderr).toContain(
      "does not accept alternate configuration arguments",
    );
  });
});

const nativeUrl = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
if (process.env.SCHEMA_PARITY_NATIVE_REQUIRED === "true" && !nativeUrl)
  throw new Error("explicit allocated model URL required for ledger rehearsal");

describe.skipIf(!nativeUrl)("native PostgreSQL registered ledger guard", () => {
  it("proves the timestamp-only weakness, exact-prefix admission, rejection and real migrator rollback", async () => {
    assert(nativeUrl);
    const allocation = nativeAllocationForUrl(nativeUrl);
    assert(allocation, "explicit native allocation manifest required");
    const suffix = randomUUID().replaceAll("-", "");
    const application = `parity_ledger_app_${suffix}`;
    const ledger = `parity_ledger_log_${suffix}`;
    const client = postgres(nativeUrl, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: `${application},public`,
        statement_timeout: 15000,
        lock_timeout: 3000,
      },
    });
    const temp = mkdtempSync(join(tmpdir(), "slowlane-ledger-native-"));
    const options = {
      migrationsSchema: ledger,
      applicationSchemas: [application],
    };
    const migrationConfig = {
      migrationsFolder: temp,
      migrationsSchema: ledger,
    };
    const receipts: Record<string, unknown> = {
      allocation,
      application,
      ledger,
      cases: [] as unknown[],
    };
    const cases = receipts.cases as unknown[];
    let owned = false;
    const save = (entries: unknown[]) =>
      writeFileSync(
        join(temp, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries }),
      );
    const check = () =>
      assertMigrationLedgerPrefix(
        client,
        readRegisteredMigrations(temp),
        options,
      );
    const reject = async (name: string, message: string) => {
      const before =
        await client`SELECT id,hash,created_at::text FROM ${client(ledger)}.__drizzle_migrations ORDER BY id`;
      await expect(check()).rejects.toThrow(message);
      expect(
        await client`SELECT id,hash,created_at::text FROM ${client(ledger)}.__drizzle_migrations ORDER BY id`,
      ).toEqual(before);
      cases.push({ name, rejected: true, ledgerUnchanged: true });
    };
    try {
      const [identity] = await client`
        SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
               current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
               inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
      assertNativeDatabaseIdentity(allocation, identity as typeof allocation);
      await client.unsafe(`CREATE SCHEMA "${application}"`);
      owned = true;
      mkdirSync(join(temp, "meta"));
      const prefix = journal.entries.slice(0, 2);
      for (const entry of prefix) {
        const sql = readFileSync(join(source, `${entry.tag}.sql`), "utf8");
        assert(
          !/\bpublic\s*\.|"public"\s*\.|CREATE\s+(SCHEMA|EXTENSION)|search_path/iu.test(
            sql,
          ),
          "fixture prefix must stay inside the owned search path",
        );
        writeFileSync(join(temp, `${entry.tag}.sql`), sql);
      }
      save(prefix.slice(0, 1));
      expect(await check()).toEqual({ applied: 0, pending: 1 });
      await migrate(drizzle(client), migrationConfig);
      expect(await check()).toEqual({ applied: 1, pending: 0 });
      cases.push({ name: "fresh-exact-source-SQL", applied: 1 });
      await client`INSERT INTO ${client(application)}.users (email) VALUES ('ledger-fixture@example.test')`;
      save(prefix);
      expect(await check()).toEqual({ applied: 1, pending: 1 });
      await migrate(drizzle(client), migrationConfig);
      expect(await check()).toEqual({ applied: 2, pending: 0 });
      expect(
        (await client`SELECT email FROM ${client(application)}.users`)[0].email,
      ).toBe("ledger-fixture@example.test");
      cases.push({
        name: "known-prefix-upgrade",
        applied: 2,
        dataPreserved: true,
      });
      const beforeRerun =
        await client`SELECT * FROM ${client(ledger)}.__drizzle_migrations ORDER BY id`;
      await migrate(drizzle(client), migrationConfig);
      expect(await check()).toEqual({ applied: 2, pending: 0 });
      expect(
        await client`SELECT * FROM ${client(ledger)}.__drizzle_migrations ORDER BY id`,
      ).toEqual(beforeRerun);
      cases.push({ name: "rerun", ledgerUnchanged: true });

      // This is the original failure mechanism: Drizzle consults only the newest timestamp.
      await client`INSERT INTO ${client(ledger)}.__drizzle_migrations (hash,created_at) VALUES ('unknown-history',${prefix[1].when + 1})`;
      await migrate(drizzle(client), migrationConfig);
      expect(
        (
          await client`SELECT count(*)::int AS count FROM ${client(ledger)}.__drizzle_migrations`
        )[0].count,
      ).toBe(3);
      console.info(
        "REPRO: plain Drizzle accepted unknown future ledger and returned success without applying SQL",
      );
      cases.push({
        name: "unguarded-unknown-future-ledger-reproduction",
        plainDrizzleReturnedSuccess: true,
        unknownRowRetained: true,
      });
      await reject("unknown-future-ledger", "exceeds registered history");
      await client`DELETE FROM ${client(ledger)}.__drizzle_migrations WHERE hash='unknown-history'`;
      await client`INSERT INTO ${client(ledger)}.__drizzle_migrations (hash,created_at) SELECT hash,created_at FROM ${client(ledger)}.__drizzle_migrations WHERE id=1`;
      await reject("duplicate-ledger-row", "exceeds registered history");
      await client`DELETE FROM ${client(ledger)}.__drizzle_migrations WHERE id>2`;
      await client`ALTER TABLE ${client(ledger)}.__drizzle_migrations ADD COLUMN unexpected text`;
      await reject(
        "ambiguous-ledger-shape",
        "unexpected migration ledger columns",
      );
      await client`ALTER TABLE ${client(ledger)}.__drizzle_migrations DROP COLUMN unexpected`;
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET hash='unknown-history' WHERE id=2`;
      await reject("same-time-hash-mismatch", "hash mismatch");
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET hash=${readRegisteredMigrations(source)[1].hash} WHERE id=2`;
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET created_at=${prefix[0].when} WHERE id=2`;
      await reject("duplicate-timestamp", "timestamp prefix");
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET created_at=${prefix[1].when} WHERE id=2`;
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET created_at=created_at+1 WHERE id=1`;
      await reject("changed-timestamp", "timestamp prefix");
      await client`UPDATE ${client(ledger)}.__drizzle_migrations SET created_at=${prefix[0].when} WHERE id=1`;
      await client`DELETE FROM ${client(ledger)}.__drizzle_migrations WHERE id=1`;
      await reject("missing-first-entry", "timestamp prefix");
      await client`INSERT INTO ${client(ledger)}.__drizzle_migrations (id,hash,created_at) VALUES (1,${readRegisteredMigrations(source)[0].hash},${prefix[0].when})`;

      const future = {
        ...prefix[1],
        idx: 2,
        tag: "9998_rollback_first",
        when: prefix[1].when + 1,
      };
      const failure = {
        ...future,
        idx: 3,
        tag: "9999_rollback_failure",
        when: future.when + 1,
      };
      writeFileSync(
        join(temp, `${future.tag}.sql`),
        'CREATE TABLE "ledger_rollback_first" (id integer);',
      );
      writeFileSync(
        join(temp, `${failure.tag}.sql`),
        'CREATE TABLE "ledger_rollback_partial" (id integer);\n--> statement-breakpoint\nSELECT 1/0;',
      );
      save([...prefix, future, failure]);
      expect(await check()).toEqual({ applied: 2, pending: 2 });
      await expect(migrate(drizzle(client), migrationConfig)).rejects.toThrow();
      expect(
        await client`SELECT * FROM ${client(ledger)}.__drizzle_migrations ORDER BY id`,
      ).toEqual(beforeRerun);
      expect(
        (
          await client`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${application} AND c.relname LIKE 'ledger_rollback_%'`
        )[0].count,
      ).toBe(0);
      cases.push({
        name: "partial-DDL-failure",
        allPendingDDLRolledBack: true,
        ledgerUnchanged: true,
      });

      save(prefix);
      await client`DELETE FROM ${client(ledger)}.__drizzle_migrations`;
      await reject("empty-ledger-nonempty-database", "nonempty database");
      await client.unsafe(`DROP SCHEMA "${ledger}" CASCADE`);
      await expect(check()).rejects.toThrow("nonempty database");
      cases.push({ name: "missing-ledger-nonempty-database", rejected: true });
      console.info(
        "FIXED: preflight rejected unknown, mismatched, duplicate, missing and non-prefix history; native rollback preserved both source-prefix rows",
      );
    } finally {
      if (owned) {
        await client.unsafe(`DROP SCHEMA IF EXISTS "${ledger}" CASCADE`);
        await client.unsafe(`DROP SCHEMA "${application}" CASCADE`);
        expect(
          (
            await client`SELECT count(*)::int AS count FROM pg_namespace WHERE nspname IN (${application},${ledger})`
          )[0].count,
        ).toBe(0);
        receipts.cleanedOwnedSchemas = true;
      }
      await client.end();
      rmSync(temp, { recursive: true, force: true });
      if (process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY) {
        mkdirSync(process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY, {
          recursive: true,
        });
        writeFileSync(
          join(
            process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY,
            "parity-ledger-native.json",
          ),
          `${JSON.stringify(receipts, null, 2)}\n`,
        );
      }
    }
  }, 30000);

  it("holds one shared session lock through native migration and postflight across different source prefixes", async () => {
    assert(nativeUrl);
    const allocation = nativeAllocationForUrl(nativeUrl);
    assert(allocation, "explicit native allocation manifest required");
    const suffix = randomUUID().replaceAll("-", "");
    const application = `parity_ledger_race_app_${suffix}`;
    const ledger = `parity_ledger_race_log_${suffix}`;
    const writer = postgres(nativeUrl, {
      max: 1,
      prepare: false,
      connection: {
        search_path: `${application},public`,
        statement_timeout: 15000,
        lock_timeout: 3000,
      },
    });
    const guardOptions = {
      max: 1,
      prepare: false,
      connection: {
        default_transaction_read_only: true,
        statement_timeout: 15000,
      },
    };
    const older = postgres(nativeUrl, guardOptions);
    const newer = postgres(nativeUrl, guardOptions);
    const temp = mkdtempSync(join(tmpdir(), "slowlane-ledger-race-"));
    const options = {
      migrationsSchema: ledger,
      applicationSchemas: [application],
    };
    const cases: unknown[] = [];
    let owned = false;
    try {
      const [identity] =
        await writer`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
      assertNativeDatabaseIdentity(allocation, identity as typeof allocation);
      await writer.unsafe(`CREATE SCHEMA "${application}"`);
      owned = true;
      const configurations = [1, 2].map((count) => {
        const folder = join(temp, String(count));
        mkdirSync(join(folder, "meta"), { recursive: true });
        const entries = journal.entries.slice(0, count);
        for (const entry of entries) {
          const sql = readFileSync(join(source, `${entry.tag}.sql`), "utf8");
          assert(
            !/\bpublic\s*\.|"public"\s*\.|CREATE\s+(SCHEMA|EXTENSION)|search_path/iu.test(
              sql,
            ),
          );
          writeFileSync(join(folder, `${entry.tag}.sql`), sql);
        }
        writeFileSync(
          join(folder, "meta/_journal.json"),
          JSON.stringify({ ...journal, entries }),
        );
        return { migrationsFolder: folder, migrationsSchema: ledger };
      });
      const histories = configurations.map((config) =>
        readRegisteredMigrations(config.migrationsFolder),
      );
      const [oldBackend] = await older`SELECT pg_backend_pid() AS pid`;
      const [newBackend] = await newer`SELECT pg_backend_pid() AS pid`;
      const waitForBlocked = async (pid: number) => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [state] =
            await writer`SELECT count(*)::int AS waiting FROM pg_locks WHERE pid=${pid} AND locktype='advisory' AND NOT granted`;
          if (state.waiting === 1) return;
          await delay(5);
        }
        throw new Error(
          `backend ${pid} did not wait on the shared migration advisory lock`,
        );
      };

      await expect(
        runRegisteredMigrations(older, histories[0], options, async () => {}),
      ).rejects.toThrow("still pending");
      cases.push({
        name: "false-success-with-pending-migrations",
        rejectedByPostflight: true,
      });

      const race = async (newerFirst: boolean) => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const firstClient = newerFirst ? newer : older;
        const secondClient = newerFirst ? older : newer;
        const firstIndex = newerFirst ? 1 : 0;
        const secondIndex = newerFirst ? 0 : 1;
        const events: string[] = [];
        let secondCallback = false;
        const first = runRegisteredMigrations(
          firstClient,
          histories[firstIndex],
          options,
          async () => {
            events.push("first-entered");
            entered.resolve();
            await release.promise;
            await migrate(drizzle(writer), configurations[firstIndex]);
            events.push("first-migrated");
          },
        );
        // Attach rejection handling immediately so an assertion failure cannot leak a rejection.
        const firstResult = first.then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
        await entered.promise;
        const second = runRegisteredMigrations(
          secondClient,
          histories[secondIndex],
          options,
          async () => {
            secondCallback = true;
            events.push("second-entered");
            await migrate(drizzle(writer), configurations[secondIndex]);
            events.push("second-migrated");
          },
        );
        const secondResult = second.then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
        let waitFailure: unknown;
        try {
          await waitForBlocked(newerFirst ? oldBackend.pid : newBackend.pid);
          expect(secondCallback).toBe(false);
          events.push("second-blocked-on-shared-key");
        } catch (error) {
          waitFailure = error;
        } finally {
          release.resolve();
        }
        const [firstOutcome, outcome] = await Promise.all([
          firstResult,
          secondResult,
        ]);
        if (waitFailure) throw waitFailure;
        expect(firstOutcome.error).toBeUndefined();
        if (newerFirst) {
          expect(outcome.error).toBeInstanceOf(Error);
          expect(String(outcome.error)).toContain("exceeds registered history");
          expect(secondCallback).toBe(false);
        } else {
          expect(outcome.error).toBeUndefined();
          expect(outcome.value).toEqual({ applied: 2, pending: 0 });
          expect(secondCallback).toBe(true);
          expect(events.indexOf("second-entered")).toBeGreaterThan(
            events.indexOf("first-migrated"),
          );
        }
        expect(
          await assertMigrationLedgerPrefix(writer, histories[1], options),
        ).toEqual({ applied: 2, pending: 0 });
        cases.push({
          name: newerFirst
            ? "newer-prefix-wins-old-source-rejected-after-lock"
            : "older-prefix-wins-new-source-upgrades-after-lock",
          advisoryWaitObserved: true,
          events,
          oldSourceChildPrevented: newerFirst,
        });
      };
      await race(false);
      await writer.unsafe(`DROP SCHEMA "${ledger}" CASCADE`);
      await writer.unsafe(`DROP SCHEMA "${application}" CASCADE`);
      await writer.unsafe(`CREATE SCHEMA "${application}"`);
      await race(true);

      await expect(
        runRegisteredMigrations(newer, histories[1], options, async () => {
          await writer`UPDATE ${writer(ledger)}.__drizzle_migrations SET hash='unknown-postflight-history' WHERE id=2`;
        }),
      ).rejects.toThrow("hash mismatch");
      await writer`UPDATE ${writer(ledger)}.__drizzle_migrations SET hash=${histories[1][1].hash} WHERE id=2`;
      cases.push({
        name: "postflight-unknown-history",
        rejectedByPostflight: true,
      });
      const [locks] =
        await writer`SELECT count(*)::int AS count FROM pg_locks WHERE pid IN (${oldBackend.pid},${newBackend.pid}) AND locktype='advisory'`;
      expect(locks.count).toBe(0);
      cases.push({
        name: "session-locks-released-after-success-and-rejection",
        remainingLocks: locks.count,
      });
      console.info(
        "RACE FIXED: native shared advisory lock serialized different source prefixes; stale source rejected after lock; postflight rejected false success and unknown hashes",
      );
    } finally {
      if (owned) {
        await writer.unsafe(`DROP SCHEMA IF EXISTS "${ledger}" CASCADE`);
        await writer.unsafe(`DROP SCHEMA "${application}" CASCADE`);
        expect(
          (
            await writer`SELECT count(*)::int AS count FROM pg_namespace WHERE nspname IN (${application},${ledger})`
          )[0].count,
        ).toBe(0);
      }
      await Promise.all([older.end(), newer.end(), writer.end()]);
      rmSync(temp, { recursive: true, force: true });
      if (process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY) {
        mkdirSync(process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY, {
          recursive: true,
        });
        writeFileSync(
          join(
            process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY,
            "parity-ledger-race.json",
          ),
          `${JSON.stringify({ allocation, application, ledger, cases, cleanedOwnedSchemas: owned }, null, 2)}\n`,
        );
      }
    }
  }, 30000);

  it.skipIf(!process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL)(
    "accepts the real current canonical ledger through a read-only connection",
    async () => {
      const canonicalUrl = process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL;
      assert(canonicalUrl && canonicalUrl !== nativeUrl);
      const allocation = nativeAllocationForUrl(canonicalUrl);
      assert(allocation);
      const client = postgres(canonicalUrl, {
        max: 1,
        prepare: false,
        connection: {
          default_transaction_read_only: true,
          statement_timeout: 15000,
        },
      });
      try {
        const [identity] =
          await client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
        assertNativeDatabaseIdentity(allocation, identity as typeof allocation);
        expect(
          (
            await client`SELECT current_setting('transaction_read_only') AS enabled`
          )[0].enabled,
        ).toBe("on");
        const registered = readRegisteredMigrations(source);
        const receipt = await assertMigrationLedgerPrefix(client, registered);
        expect(receipt).toEqual({ applied: registered.length, pending: 0 });
        if (process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY) {
          mkdirSync(process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY, {
            recursive: true,
          });
          writeFileSync(
            join(
              process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY,
              "parity-ledger-canonical-readonly.json",
            ),
            `${JSON.stringify({ allocation, transactionReadOnly: true, receipt, registered }, null, 2)}\n`,
          );
        }
      } finally {
        await client.end();
      }
    },
  );
});
