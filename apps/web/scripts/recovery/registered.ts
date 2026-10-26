import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  assertCatalogMatchesUnion,
  assertUnsupportedSemanticsThrough,
  captureCatalog,
  catalogsMatchApplicationObjects,
} from "./catalog";
import { assertUrlMatchesGrant, loadGrant } from "./grant";
import {
  assertDisposableOwnedDatabase,
  assertEmptyOwnedDatabase,
  assertLocalConnectionUrl,
  connectWithKitDriver,
} from "./local-guard";
import {
  CANONICAL_MIGRATIONS,
  RECOVERY_SOURCE,
  sha256,
  verifyManifest,
} from "./manifest";
import { webRelativeWorkPath } from "./paths";
import { assertExpectedUnion, collectSchemaUnion } from "./schema-union";
import { localToolEnv } from "./tool-env";
import { assertToolchain } from "./toolchain";

const execFileAsync = promisify(execFile);

type JournalEntry = {
  idx: number;
  when: number;
  tag: string;
  version: string;
  breakpoints: boolean;
};
type LedgerRow = { hash: string; created_at: number | string };

export function assertRegisteredAdmission(): void {
  throw new Error(
    "NOT ADMITTED: registered fresh/upgrade execution is blocked until full snapshot-to-catalog object parity, deferred-constraint behavioral proof, and partial-failure ledger behavior are implemented and independently reviewed",
  );
}

export async function createRegisteredConfig(
  webRoot: string,
  drizzleRoot: string,
  mode: "registered-fresh" | "registered-upgrade",
): Promise<{ directory: string; configPath: string; configArg: string }> {
  const configRoot = resolve(webRoot, "scripts/recovery/.work/configs");
  await mkdir(configRoot, { recursive: true });
  const directory = await mkdtemp(join(configRoot, `${mode}-`));
  const configPath = join(directory, "migrate.config.ts");
  const outRel = webRelativeWorkPath(webRoot, drizzleRoot);
  await writeFile(
    configPath,
    [
      'import { defineConfig } from "drizzle-kit";',
      "export default defineConfig({",
      `  out: ${JSON.stringify(outRel)},`,
      '  dialect: "postgresql",',
      "  dbCredentials: { url: process.env.SLOWLANE_METADATA_DATABASE_URL },",
      "});",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  return { directory, configPath, configArg: relative(webRoot, configPath) };
}

export async function assertCandidateHistory(
  drizzleRoot: string,
): Promise<JournalEntry[]> {
  const journal = JSON.parse(
    await readFile(join(drizzleRoot, "meta/_journal.json"), "utf8"),
  ) as {
    version: string;
    dialect: string;
    entries: JournalEntry[];
  };
  if (
    journal.version !== "7" ||
    journal.dialect !== "postgresql" ||
    journal.entries.length !== 13
  ) {
    throw new Error(
      "Registered migration gate requires a complete 13-entry PostgreSQL v7 history",
    );
  }
  let previousWhen = 0;
  for (const [index, entry] of journal.entries.entries()) {
    const [file, hash] = CANONICAL_MIGRATIONS[index];
    if (
      entry.idx !== index ||
      entry.tag !== file.replace(/\.sql$/, "") ||
      entry.version !== "7" ||
      !entry.breakpoints
    ) {
      throw new Error(
        `Candidate journal entry ${index} is not the exact canonical migration`,
      );
    }
    if (!Number.isSafeInteger(entry.when) || entry.when <= previousWhen)
      throw new Error(`Journal timestamp ${index} does not strictly increase`);
    previousWhen = entry.when;
    const bytes = await readFile(join(drizzleRoot, `${entry.tag}.sql`));
    if (sha256(bytes) !== hash)
      throw new Error(
        `Candidate registered SQL differs from canonical hash: ${file}`,
      );
  }
  return journal.entries;
}

async function readLedger(
  query: (sql: string) => Promise<Record<string, unknown>[]>,
): Promise<LedgerRow[]> {
  const exists = await query(
    "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present",
  );
  if (!exists[0]?.present) return [];
  return (await query(
    'SELECT hash, created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at',
  )) as unknown as LedgerRow[];
}

function assertLedgerPrefix(
  rows: LedgerRow[],
  entries: JournalEntry[],
  through: number,
): void {
  if (rows.length !== through + 1)
    throw new Error(
      `Applied migration ledger has ${rows.length} rows; expected ${through + 1}`,
    );
  for (let index = 0; index <= through; index += 1) {
    const expectedSql = CANONICAL_MIGRATIONS[index][1];
    if (
      rows[index].hash !== expectedSql ||
      Number(rows[index].created_at) !== entries[index].when
    ) {
      throw new Error(
        `Applied migration ledger row ${index} does not match canonical SQL hash and journal timestamp`,
      );
    }
  }
}

async function runRegisteredGate(options: {
  mode: "registered-fresh" | "registered-upgrade";
  baseIndex: number;
  grantFile: string;
  webRoot: string;
  drizzleRoot: string;
  catalogRoot: string;
  finalPrefixCatalogFile: string;
  outputRoot: string;
}): Promise<void> {
  assertRegisteredAdmission();
  const grant = await loadGrant(options.grantFile, options.mode);
  const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
  if (!url)
    throw new Error(
      "Set only SLOWLANE_METADATA_DATABASE_URL from the root grant; DATABASE_URL fallback is forbidden",
    );
  assertUrlMatchesGrant(url, grant);
  assertLocalConnectionUrl(url, grant.database.name);
  if (options.mode === "registered-fresh" && options.baseIndex !== -1)
    throw new Error("Fresh gate base index must be -1");
  if (
    options.mode === "registered-upgrade" &&
    (options.baseIndex < 2 || options.baseIndex > 11)
  ) {
    throw new Error(
      "Upgrade gate requires a preserved canonical prefix from 0002 through 0011",
    );
  }
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const entries = await assertCandidateHistory(options.drizzleRoot);
  const union = collectSchemaUnion();
  assertExpectedUnion(union);

  const connection = await connectWithKitDriver(url);
  try {
    const identity = await assertDisposableOwnedDatabase(
      connection.query,
      grant.database.expectedOid,
      grant.database.name,
      grant.database.role,
    );
    const beforeCatalog = await captureCatalog(connection.query);
    const beforeLedger = await readLedger(connection.query);
    if (options.mode === "registered-fresh") {
      await assertEmptyOwnedDatabase(connection.query);
    } else {
      const baseReceipt = JSON.parse(
        await readFile(
          resolve(
            options.catalogRoot,
            `${String(options.baseIndex).padStart(4, "0")}-catalog.json`,
          ),
          "utf8",
        ),
      ) as {
        catalog?: unknown;
      };
      if (
        !catalogsMatchApplicationObjects(
          baseReceipt.catalog as Parameters<
            typeof catalogsMatchApplicationObjects
          >[0],
          beforeCatalog,
        )
      )
        throw new Error(
          "Upgrade database catalog does not match its granted canonical prefix",
        );
      assertLedgerPrefix(beforeLedger, entries, options.baseIndex);
    }

    const config = await createRegisteredConfig(
      options.webRoot,
      options.drizzleRoot,
      options.mode,
    );
    const result = await execFileAsync(
      "pnpm",
      ["exec", "drizzle-kit", "migrate", "--config", config.configArg],
      {
        cwd: options.webRoot,
        env: localToolEnv({ SLOWLANE_METADATA_DATABASE_URL: url }),
        maxBuffer: 16 * 1024 * 1024,
      },
    );

    const afterCatalog = await captureCatalog(connection.query);
    assertUnsupportedSemanticsThrough(afterCatalog, 12);
    assertCatalogMatchesUnion(afterCatalog, union.tables, union.enums);
    const finalExpected = JSON.parse(
      await readFile(options.finalPrefixCatalogFile, "utf8"),
    ) as { catalog?: unknown };
    if (
      !catalogsMatchApplicationObjects(
        finalExpected.catalog as Parameters<
          typeof catalogsMatchApplicationObjects
        >[0],
        afterCatalog,
      )
    )
      throw new Error(
        "Registered migration catalog differs from canonical replay prefix 0012",
      );
    const afterLedger = await readLedger(connection.query);
    assertLedgerPrefix(afterLedger, entries, 12);

    await execFileAsync(
      "pnpm",
      ["exec", "drizzle-kit", "migrate", "--config", config.configArg],
      {
        cwd: options.webRoot,
        env: localToolEnv({ SLOWLANE_METADATA_DATABASE_URL: url }),
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    const rerunCatalog = await captureCatalog(connection.query);
    const rerunLedger = await readLedger(connection.query);
    if (
      !catalogsMatchApplicationObjects(rerunCatalog, afterCatalog) ||
      JSON.stringify(rerunLedger) !== JSON.stringify(afterLedger)
    ) {
      throw new Error(
        "Registered migrator rerun changed catalog or applied ledger",
      );
    }
    await writeFile(
      resolve(options.outputRoot, `${options.mode}-receipt.json`),
      `${JSON.stringify(
        {
          source: RECOVERY_SOURCE,
          mode: options.mode,
          baseIndex: options.baseIndex,
          database: identity,
          driver: connection.driver,
          drizzleKit: toolchain.drizzleKit,
          drizzleOrm: toolchain.drizzleOrm,
          manifest,
          beforeCatalog,
          afterCatalog,
          ledger: afterLedger,
          firstRunStdout: result.stdout,
          firstRunStderr: result.stderr,
          idempotentRerun: true,
          note: "Requires a separate root grant and review. Partial-failure transactional behavior remains an explicit follow-up gate.",
        },
        null,
        2,
      )}\n`,
      { flag: "wx" },
    );
  } finally {
    await connection.close();
  }
}

export function registeredFresh(
  options: Omit<Parameters<typeof runRegisteredGate>[0], "mode" | "baseIndex">,
): Promise<void> {
  return runRegisteredGate({
    ...options,
    mode: "registered-fresh",
    baseIndex: -1,
  });
}

export function registeredUpgrade(
  baseIndex: number,
  options: Omit<Parameters<typeof runRegisteredGate>[0], "mode" | "baseIndex">,
): Promise<void> {
  return runRegisteredGate({
    ...options,
    mode: "registered-upgrade",
    baseIndex,
  });
}
