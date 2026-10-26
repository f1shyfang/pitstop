import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  assertCatalogMatchesUnion,
  assertUnsupportedSemanticsThrough,
  captureCatalog,
  UNSUPPORTED_SEMANTICS,
} from "./catalog";
import {
  loadGrant,
  preflightReplayAndPullGrants,
  verifyHarnessCheckout,
} from "./grant";
import {
  assertDisposableOwnedDatabase,
  assertEmptyOwnedDatabase,
  assertLocalConnectionUrl,
  assertPostgresServerVersion,
  connectWithKitDriver,
} from "./local-guard";
import {
  CANONICAL_MIGRATIONS,
  RECOVERY_SOURCE,
  sha256,
  validateOrderedPrefix,
  verifyManifest,
} from "./manifest";
import { assertExpectedUnion, collectSchemaUnion } from "./schema-union";
import { assertToolchain } from "./toolchain";

export type ReplayOptions = {
  prefixCount: number;
  grantFile: string;
  webRoot: string;
  outputRoot: string;
  afterCatalog?: (index: number) => Promise<void>;
};

export async function replayCanonicalPrefix(
  options: ReplayOptions,
): Promise<void> {
  validateOrderedPrefix(options.prefixCount);
  const replayGrant = await loadGrant(options.grantFile, "prefix-replay");
  const pullGrant = await loadGrant(options.grantFile, "drizzle-pull");
  await verifyHarnessCheckout(options.webRoot, replayGrant.harnessCommit);
  const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
  if (!url)
    throw new Error(
      "Set only SLOWLANE_METADATA_DATABASE_URL from the root grant; DATABASE_URL fallback is forbidden",
    );
  const { replay: grant } = preflightReplayAndPullGrants(
    replayGrant,
    pullGrant,
    url,
  );
  assertLocalConnectionUrl(
    url,
    grant.database.name,
    grant.database.host,
    grant.database.port,
    grant.database.role,
  );
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const connection = await connectWithKitDriver(url);
  try {
    if (connection.driver !== toolchain.driverResolution)
      throw new Error("Connected driver differs from installed Kit resolution");
    const identity = await assertDisposableOwnedDatabase(
      connection.query,
      grant.database.expectedOid,
      grant.database.name,
      grant.database.role,
    );
    const serverVersion = await assertPostgresServerVersion(
      connection.query,
      "18.6",
    );
    await assertEmptyOwnedDatabase(connection.query);
    await mkdir(options.outputRoot, { recursive: true });
    await writeFile(
      resolve(options.outputRoot, "replay-start-receipt.json"),
      `${JSON.stringify(
        {
          source: RECOVERY_SOURCE,
          harnessCommit: grant.harnessCommit,
          startedAt: new Date().toISOString(),
          connectionTarget: {
            host: grant.database.host,
            port: grant.database.port,
            role: grant.database.role,
          },
          database: identity,
          driver: connection.driver,
          drizzleKit: toolchain.drizzleKit,
          drizzleOrm: toolchain.drizzleOrm,
          serverVersion,
          manifest,
        },
        null,
        2,
      )}\n`,
      { flag: "wx" },
    );

    for (const [index, [file, expectedHash]] of CANONICAL_MIGRATIONS.slice(
      0,
      options.prefixCount,
    ).entries()) {
      const sql = await readFile(
        resolve(options.webRoot, "drizzle", file),
        "utf8",
      );
      const actualHash = sha256(sql);
      if (actualHash !== expectedHash)
        throw new Error(`Migration changed before replay: ${file}`);
      await connection.query(sql);
      const catalog = await captureCatalog(connection.query);
      assertUnsupportedSemanticsThrough(catalog, index);
      if (index === 12) {
        const union = collectSchemaUnion();
        assertExpectedUnion(union);
        assertCatalogMatchesUnion(catalog, union.tables, union.enums);
      }
      const prefix = String(index).padStart(4, "0");
      await writeFile(
        resolve(options.outputRoot, `${prefix}-catalog.json`),
        `${JSON.stringify(
          {
            source: RECOVERY_SOURCE,
            harnessCommit: grant.harnessCommit,
            connectionTarget: {
              host: grant.database.host,
              port: grant.database.port,
              role: grant.database.role,
            },
            prefix: file,
            migrationSha256: actualHash,
            capturedAt: new Date().toISOString(),
            database: identity,
            driver: connection.driver,
            drizzleKit: toolchain.drizzleKit,
            drizzleOrm: toolchain.drizzleOrm,
            serverVersion,
            catalog,
            unsupportedSemantics: UNSUPPORTED_SEMANTICS.filter(
              (item) =>
                index >= Number.parseInt(item.migration.slice(0, 4), 10),
            ),
          },
          null,
          2,
        )}\n`,
        { flag: "wx" },
      );
      await options.afterCatalog?.(index);
    }
  } finally {
    await connection.close();
  }
}
