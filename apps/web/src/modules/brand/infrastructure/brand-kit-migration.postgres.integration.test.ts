import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

type JournalEntry = { idx: number; tag: string; when: number };
type Journal = { entries: JournalEntry[] };
type SqlExecutor = { unsafe(query: string): Promise<unknown> };

const enabled = process.env.BRAND_NATIVE_UPGRADE_ACCEPTANCE === "true";
const nativeUpgradeDescribe = enabled ? describe : describe.skip;
const migrationsFolder = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const expectedPrefix = [
  "0000_create_users",
  "0001_sudden_salo",
  "0002_wakeful_mongu",
  "0003_identity_foundation",
  "0004_identity_dataset_bridge",
  "0005_chat_history",
  "0006_recovery_domains",
];

function assertCiUrl(value: string | undefined, expectedDatabase: string): URL {
  if (!value) throw new Error("Native Brand upgrade database URL is required.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Native Brand upgrade database URL is invalid.");
  }
  if (
    url.protocol !== "postgres:" ||
    url.hostname !== "127.0.0.1" ||
    decodeURIComponent(url.username) !== "brand_kit_ci" ||
    decodeURIComponent(url.password) !== "brand_kit_ci_password" ||
    decodeURIComponent(url.pathname.slice(1)) !== expectedDatabase ||
    url.search ||
    url.hash ||
    !/^\d{1,5}$/.test(url.port) ||
    Number(url.port) < 1 ||
    Number(url.port) > 65535
  ) {
    throw new Error(
      "Native Brand upgrade URL is not the disposable CI target.",
    );
  }
  return url;
}

async function executeMigration(target: SqlExecutor, source: string) {
  const statements = source
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) await target.unsafe(statement);
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitFor<T>(
  promise: Promise<T>,
  timeoutMs: number,
  description: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(description)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

nativeUpgradeDescribe("Brand migration upgrade on native PostgreSQL", () => {
  it("preserves 0013-era Brand data, repairs active jobs, and holds the repair lock through commit", async () => {
    if (process.env.CI !== "true") {
      throw new Error("Native Brand upgrade acceptance requires CI=true.");
    }

    const migrationUrl = assertCiUrl(process.env.DATABASE_URL, "brand_kit_ci");
    const migrationUrlUnpooled = assertCiUrl(
      process.env.DATABASE_URL_UNPOOLED,
      "brand_kit_ci",
    );
    const testUrl = assertCiUrl(
      process.env.TEST_DATABASE_URL,
      "test_brand_kit_ci",
    );
    const testUrlUnpooled = assertCiUrl(
      process.env.TEST_DATABASE_URL_UNPOOLED,
      "test_brand_kit_ci",
    );
    if (
      migrationUrl.href !== migrationUrlUnpooled.href ||
      testUrl.href !== testUrlUnpooled.href ||
      migrationUrl.hostname !== testUrl.hostname ||
      migrationUrl.port !== testUrl.port ||
      migrationUrl.username !== testUrl.username ||
      migrationUrl.password !== testUrl.password
    ) {
      throw new Error(
        "Native Brand upgrade URLs do not share the guarded CI service.",
      );
    }

    const control = postgres(testUrl.href, {
      max: 1,
      connect_timeout: 5,
      idle_timeout: 1,
      prepare: false,
    });
    let databaseName: string | undefined;
    let generatedDatabaseCreated = false;
    let generatedDatabaseVerified = false;
    let databaseClient: ReturnType<typeof postgres> | undefined;
    let migrationClient: ReturnType<typeof postgres> | undefined;
    let claimant: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    const releaseMigration = deferred<void>();
    let migrationPromise: Promise<unknown> | undefined;
    let claimPromise: Promise<unknown> | undefined;

    let testFailed = false;
    let testFailure: unknown;
    try {
      await control.unsafe("SET statement_timeout = '10s'");
      const [identity] = await control<
        {
          database: string;
          current_role: string;
          version: string;
          can_create_database: boolean;
          is_superuser: boolean;
          can_create_public_objects: boolean;
        }[]
      >`
          SELECT current_database() AS database,
                 current_user AS current_role,
                 version() AS version,
                 role.rolcreatedb AS can_create_database,
                 role.rolsuper AS is_superuser,
                 has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public_objects
          FROM pg_catalog.pg_roles AS role
          WHERE role.rolname = current_user
        `;
      if (
        identity?.database !== "test_brand_kit_ci" ||
        identity.current_role !== "brand_kit_ci" ||
        !/^PostgreSQL 16(?:\.|\s)/.test(identity.version) ||
        identity.can_create_database !== true ||
        identity.is_superuser !== true ||
        identity.can_create_public_objects !== true
      ) {
        throw new Error(
          "Native Brand upgrade service identity or privileges failed validation.",
        );
      }

      const journal = JSON.parse(
        await readFile(migrationsFolder + "meta/_journal.json", "utf8"),
      ) as Journal;
      const prefixEntries = journal.entries.slice(0, 8);
      expect(prefixEntries).toHaveLength(8);
      expect(prefixEntries.map((entry) => entry.idx)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7,
      ]);
      expect(prefixEntries.map((entry) => entry.tag)).toEqual([
        ...expectedPrefix,
        "0013_brand_demo_refresh_admission",
      ]);
      let previousWhen = 0;
      for (const entry of prefixEntries) {
        expect(Number.isSafeInteger(entry.when)).toBe(true);
        expect(entry.when).toBeGreaterThan(previousWhen);
        previousWhen = entry.when;
      }

      const seenTags = new Set(prefixEntries.map((entry) => entry.tag));
      let previousMigrationNumber = Number(prefixEntries[7]?.tag.slice(0, 4));
      for (const [offset, entry] of journal.entries.slice(8).entries()) {
        expect(entry.idx).toBe(offset + 8);
        expect(entry.tag).toMatch(/^\d{4}_[a-z0-9_]+$/);
        expect(seenTags.has(entry.tag)).toBe(false);
        seenTags.add(entry.tag);

        const migrationNumber = Number(entry.tag.slice(0, 4));
        expect(Number.isSafeInteger(migrationNumber)).toBe(true);
        expect(migrationNumber).toBeGreaterThan(previousMigrationNumber);
        previousMigrationNumber = migrationNumber;

        expect(Number.isSafeInteger(entry.when)).toBe(true);
        expect(entry.when).toBeGreaterThan(previousWhen);
        previousWhen = entry.when;

        await readFile(migrationsFolder + entry.tag + ".sql", "utf8");
      }

      // This fixture applies the unchanged Brand 0013 migration to rows
      // created from canonical main migrations 0000 through 0006. It does not
      // claim an old-data upgrade test for 0014 or later migrations.

      databaseName = "test_brand_upgrade_" + randomUUID().replace(/-/gu, "");
      if (!/^test_brand_upgrade_[0-9a-f]{32}$/.test(databaseName)) {
        throw new Error("Generated native upgrade database name was invalid.");
      }
      const [existing] = await control<{ count: number }[]>`
          SELECT count(*)::int AS count
          FROM pg_catalog.pg_database
          WHERE datname = ${databaseName}
        `;
      if (existing?.count !== 0) {
        throw new Error("Generated native upgrade database already exists.");
      }

      await control.unsafe("SET statement_timeout = '10s'");
      await control.unsafe(
        'CREATE DATABASE "' + databaseName + '" TEMPLATE template0',
      );
      generatedDatabaseCreated = true;
      const upgradeUrl = new URL(testUrl.href);
      upgradeUrl.pathname = "/" + databaseName;
      const database = postgres(upgradeUrl.href, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 1,
        prepare: false,
      });
      databaseClient = database;
      migrationClient = postgres(upgradeUrl.href, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 1,
        prepare: false,
      });
      claimant = postgres(upgradeUrl.href, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 1,
        prepare: false,
      });
      observer = postgres(upgradeUrl.href, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 1,
        prepare: false,
      });

      const [upgradeIdentity] = await database<
        {
          database: string;
          current_role: string;
          version: string;
          database_owner: string;
        }[]
      >`
          SELECT current_database() AS database,
                 current_user AS current_role,
                 version() AS version,
                 owner.rolname AS database_owner
          FROM pg_catalog.pg_database AS db
          JOIN pg_catalog.pg_roles AS owner ON owner.oid = db.datdba
          WHERE db.datname = current_database()
        `;
      if (
        upgradeIdentity?.database !== databaseName ||
        upgradeIdentity.current_role !== "brand_kit_ci" ||
        upgradeIdentity.database_owner !== "brand_kit_ci" ||
        !/^PostgreSQL 16(?:\.|\s)/.test(upgradeIdentity.version)
      ) {
        throw new Error(
          "Generated native upgrade database identity failed validation.",
        );
      }
      generatedDatabaseVerified = true;

      for (const entry of journal.entries.slice(0, 7)) {
        const migration = await readFile(
          migrationsFolder + entry.tag + ".sql",
          "utf8",
        );
        await database.begin(async (transaction) => {
          await transaction.unsafe("SET LOCAL statement_timeout = '60s'");
          await executeMigration(transaction, migration);
        });
      }

      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const profileId = randomUUID();
      const productId = randomUUID();
      const firstPhotoId = randomUUID();
      const secondPhotoId = randomUUID();
      const generalDemoId = randomUUID();
      const firstPhotoLinkId = randomUUID();
      const secondPhotoLinkId = randomUUID();
      const generalDemoLinkId = randomUUID();
      const productDemoId = randomUUID();
      const oldestJobId = randomUUID();
      const newerJobId = randomUUID();
      const staleClaimToken = randomUUID();
      const replacementClaimToken = randomUUID();

      await database.unsafe(
        "INSERT INTO users (id, email) VALUES ($1::uuid, $2)",
        [actorId, "brand-upgrade@example.test"],
      );
      await database.begin(async (transaction) => {
        await transaction.unsafe(
          "INSERT INTO identity_workspaces (id, name, owner_user_id) VALUES ($1::uuid, $2, $3::uuid)",
          [workspaceId, "Native Brand upgrade fixture", actorId],
        );
        await transaction.unsafe(
          "INSERT INTO identity_memberships (workspace_id, user_id) VALUES ($1::uuid, $2::uuid)",
          [workspaceId, actorId],
        );
      });
      await database.unsafe(
        "INSERT INTO brand_profiles (id, workspace_id) VALUES ($1::uuid, $2::uuid)",
        [profileId, workspaceId],
      );
      await database.unsafe(
        "INSERT INTO brand_products (id, workspace_id, profile_id, name) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)",
        [productId, workspaceId, profileId, "Upgrade fixture product"],
      );
      await database.unsafe(
        "INSERT INTO brand_media_links (id, workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'v1', 'product_image', $5::uuid, 0)",
        [firstPhotoLinkId, workspaceId, profileId, firstPhotoId, productId],
      );
      await database.unsafe(
        "INSERT INTO brand_media_links (id, workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'v1', 'product_image', $5::uuid, 1)",
        [secondPhotoLinkId, workspaceId, profileId, secondPhotoId, productId],
      );
      await database.unsafe(
        "INSERT INTO brand_media_links (id, workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'v1', 'demo', NULL, 0)",
        [generalDemoLinkId, workspaceId, profileId, generalDemoId],
      );
      await database.unsafe(
        "INSERT INTO brand_refresh_jobs (id, workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, job_revision, status, attempt_count, created_at, updated_at) VALUES ($1::uuid, $3::uuid, $4::uuid, $5::uuid, 'https://example.test', 0, 1, 'queued', 0, '2026-01-01T00:00:00Z', now()), ($2::uuid, $3::uuid, $4::uuid, $5::uuid, 'https://example.test', 0, 2, 'running', 1, '2026-01-01T00:00:01Z', now())",
        [oldestJobId, newerJobId, workspaceId, profileId, actorId],
      );
      await database.unsafe(
        "UPDATE brand_refresh_jobs SET claim_token = $2::uuid, lease_expires_at = now() + interval '1 minute' WHERE id = $1::uuid",
        [newerJobId, staleClaimToken],
      );

      const migrationSql = await readFile(
        migrationsFolder + "0013_brand_demo_refresh_admission.sql",
        "utf8",
      );
      await migrationClient.unsafe("SET statement_timeout = '60s'");
      await migrationClient.unsafe(
        "SET application_name = 'brand-upgrade-migration'",
      );
      const migrationReady = deferred<number>();
      migrationPromise = migrationClient
        .begin(async (transaction) => {
          await transaction.unsafe("SET LOCAL statement_timeout = '60s'");
          await executeMigration(transaction, migrationSql);
          const [backend] = await transaction<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid
          `;
          if (typeof backend?.pid !== "number") {
            throw new Error(
              "Native Brand migration backend identity was unavailable.",
            );
          }
          migrationReady.resolve(backend.pid);
          await releaseMigration.promise;
        })
        .catch((error: unknown) => {
          migrationReady.reject(error);
          throw error;
        });
      let migrationBackendPid: number;
      try {
        migrationBackendPid = await waitFor(
          migrationReady.promise,
          30_000,
          "Native Brand upgrade migration did not reach the held-lock checkpoint.",
        );
      } catch (error) {
        releaseMigration.resolve();
        throw error;
      }

      await claimant.unsafe("SET statement_timeout = '15s'");
      await claimant.unsafe("SET application_name = 'brand-upgrade-claim'");
      const [claimSession] = await claimant<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
      if (typeof claimSession?.pid !== "number") {
        throw new Error("Native Brand claim backend identity was unavailable.");
      }
      const claimBackendPid = claimSession.pid;
      let claimState: "pending" | "complete" | "failed" = "pending";
      let claimFailure: unknown;
      claimPromise = claimant
        .unsafe(
          "UPDATE brand_refresh_jobs SET status = 'running', claim_token = $2::uuid, attempt_count = attempt_count + 1, lease_expires_at = now() + interval '1 minute', job_revision = job_revision + 1, updated_at = now() WHERE id = $1::uuid AND status = 'queued' RETURNING id",
          [oldestJobId, replacementClaimToken],
        )
        .then(
          (result) => {
            claimState = "complete";
            return result;
          },
          (error: unknown) => {
            claimState = "failed";
            claimFailure = error;
            return undefined;
          },
        );

      await observer.unsafe("SET statement_timeout = '5s'");
      let observedBlocking = false;
      const blockingDeadline = Date.now() + 10_000;
      while (Date.now() < blockingDeadline) {
        const [activity] = await observer<
          { pid: number; blockers: number[]; wait_event_type: string | null }[]
        >`
            SELECT pid,
                   pg_blocking_pids(pid) AS blockers,
                   wait_event_type
            FROM pg_catalog.pg_stat_activity
            WHERE datname = current_database()
              AND pid = ${claimBackendPid}
          `;
        if (
          activity &&
          activity.blockers.includes(migrationBackendPid) &&
          activity.wait_event_type === "Lock"
        ) {
          observedBlocking = true;
          break;
        }
        if (claimState !== "pending") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(observedBlocking).toBe(true);

      releaseMigration.resolve();
      await migrationPromise;
      const claimResult = await waitFor(
        Promise.resolve(claimPromise),
        10_000,
        "Native Brand claim did not resume after migration commit.",
      );
      if (claimFailure)
        throw new Error("Native Brand claim failed after migration commit.");
      expect(claimResult).toHaveLength(1);

      const preservedMedia = await database<
        {
          usage: string;
          id: string;
          asset_id: string;
          product_id: string | null;
          ordinal: number;
        }[]
      >`
          SELECT id, usage, asset_id, product_id, ordinal
          FROM brand_media_links
          WHERE workspace_id = ${workspaceId}::uuid
            AND profile_id = ${profileId}::uuid
          ORDER BY usage, ordinal
        `;
      expect(
        preservedMedia
          .filter((link) => link.usage === "product_image")
          .map((link) => [
            link.id,
            link.asset_id,
            link.product_id,
            link.ordinal,
          ]),
      ).toEqual([
        [firstPhotoLinkId, firstPhotoId, productId, 0],
        [secondPhotoLinkId, secondPhotoId, productId, 1],
      ]);
      expect(
        preservedMedia.find((link) => link.asset_id === generalDemoId),
      ).toMatchObject({
        id: generalDemoLinkId,
        usage: "demo",
        product_id: null,
        ordinal: 0,
      });

      await database.unsafe(
        "INSERT INTO brand_media_links (workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal) VALUES ($1::uuid, $2::uuid, $3::uuid, 'v1', 'demo', $4::uuid, 0)",
        [workspaceId, profileId, productDemoId, productId],
      );
      const productCollection = await database<
        { usage: string; product_id: string | null; ordinal: number }[]
      >`
          SELECT usage, product_id, ordinal
          FROM brand_media_links
          WHERE workspace_id = ${workspaceId}::uuid
            AND profile_id = ${profileId}::uuid
            AND product_id = ${productId}::uuid
          ORDER BY usage, ordinal
        `;
      expect(
        productCollection.map((link) => [link.usage, link.ordinal]),
      ).toEqual([
        ["demo", 0],
        ["product_image", 0],
        ["product_image", 1],
      ]);

      await expect(
        database.unsafe(
          "INSERT INTO brand_media_links (workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal) VALUES ($1::uuid, $2::uuid, $3::uuid, 'v1', 'demo', $4::uuid, 1)",
          [workspaceId, profileId, randomUUID(), productId],
        ),
      ).rejects.toMatchObject({ code: "23505" });

      const jobs = await database<
        {
          id: string;
          status: string;
          error_code: string | null;
          job_revision: number;
          claim_token: string | null;
          lease_expires_at: Date | null;
        }[]
      >`
          SELECT id, status, error_code, job_revision, claim_token, lease_expires_at
          FROM brand_refresh_jobs
          WHERE workspace_id = ${workspaceId}::uuid
          ORDER BY created_at, id
        `;
      expect(jobs[0]).toMatchObject({
        id: oldestJobId,
        status: "running",
        job_revision: 2,
      });
      expect(jobs[1]).toMatchObject({
        id: newerJobId,
        status: "failed",
        error_code: "SUPERSEDED",
        job_revision: 3,
        lease_expires_at: null,
      });
      expect(jobs[1]?.claim_token).not.toBe(staleClaimToken);
      expect(jobs[1]?.claim_token).not.toBeNull();

      const staleCompletion = await database.unsafe(
        "UPDATE brand_refresh_jobs SET status = 'succeeded', updated_at = now() WHERE id = $1::uuid AND status = 'running' AND claim_token = $2::uuid RETURNING id",
        [newerJobId, staleClaimToken],
      );
      expect(staleCompletion).toHaveLength(0);

      await expect(
        database.unsafe(
          "INSERT INTO brand_refresh_jobs (workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, status) VALUES ($1::uuid, $2::uuid, $3::uuid, 'https://example.test', 0, 'queued')",
          [workspaceId, profileId, actorId],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    } catch (error: unknown) {
      testFailed = true;
      testFailure = error;
    }

    releaseMigration.resolve();
    const pending = [migrationPromise, claimPromise].filter(
      (promise): promise is Promise<unknown> => promise !== undefined,
    );
    await waitFor(
      Promise.allSettled(pending),
      10_000,
      "Native Brand upgrade cleanup timed out while draining database operations.",
    ).catch(() => undefined);
    await Promise.allSettled([
      databaseClient?.end({ timeout: 2 }),
      migrationClient?.end({ timeout: 2 }),
      claimant?.end({ timeout: 2 }),
      observer?.end({ timeout: 2 }),
    ]);

    let cleanupFailure: unknown;
    try {
      if (
        generatedDatabaseCreated &&
        generatedDatabaseVerified &&
        databaseName
      ) {
        await control.unsafe("SET statement_timeout = '10s'");
        const [owned] = await control.unsafe(
          "SELECT count(*)::int AS count FROM pg_catalog.pg_database WHERE datname = $1",
          [databaseName],
        );
        if (owned?.count === 1) {
          const [sessions] = await control.unsafe(
            "SELECT count(*)::int AS count FROM pg_catalog.pg_stat_activity WHERE datname = $1",
            [databaseName],
          );
          if (sessions?.count !== 0) {
            throw new Error(
              "Native Brand upgrade database still has active sessions.",
            );
          }
          await control.unsafe('DROP DATABASE "' + databaseName + '"');
        }
      }
    } catch (error: unknown) {
      cleanupFailure = error;
    }

    try {
      await control.end({ timeout: 2 });
    } catch (error: unknown) {
      cleanupFailure ??= error;
    }

    if (testFailed) {
      if (cleanupFailure) {
        throw new AggregateError(
          [testFailure, cleanupFailure],
          "Native Brand upgrade failed and cleanup also failed.",
        );
      }
      throw testFailure;
    }
    if (cleanupFailure) throw cleanupFailure;
  }, 120_000);
});
