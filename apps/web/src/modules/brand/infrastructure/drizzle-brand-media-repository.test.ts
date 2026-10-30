import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, eq, inArray } from "drizzle-orm";
import {
  getTableConfig,
  integer,
  PgDialect,
  pgTable,
  real,
  text,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BrandMediaService,
  type BrandReadyAssociationPort,
  type ReadyBrandAsset,
} from "../application/brand-media-service";
import { BrandService } from "../application/brand-service";
import { conflictError, notFoundError } from "../domain/errors";
import type { BrandMediaUsage } from "../domain/media";
import { DrizzleBrandMediaRepository } from "./drizzle-brand-media-repository";
import {
  createBrandDatabase,
  DrizzleBrandRepository,
} from "./drizzle-brand-repository";
import { brandMediaLinks } from "./media-schema";

const databaseUrl = process.env.TEST_DATABASE_URL;
const databaseSuite = databaseUrl ? describe : describe.skip;

describe("Brand media schema metadata", () => {
  it("isolates product photo and demo uniqueness and declares one demo per product", () => {
    const indexes = getTableConfig(brandMediaLinks).indexes;
    const assetIndex = indexes.find(
      (index) =>
        index.config.name === "brand_media_links_collection_asset_product_uq",
    );
    const orderIndex = indexes.find(
      (index) =>
        index.config.name === "brand_media_links_collection_order_product_uq",
    );
    const demoIndex = indexes.find(
      (index) => index.config.name === "brand_media_links_product_demo_one_uq",
    );
    const columnNames = (index: (typeof indexes)[number] | undefined) =>
      index?.config.columns.map((column) =>
        "name" in column ? column.name : null,
      );

    expect(columnNames(assetIndex)).toEqual([
      "workspace_id",
      "profile_id",
      "product_id",
      "usage",
      "asset_id",
    ]);
    expect(columnNames(orderIndex)).toEqual([
      "workspace_id",
      "profile_id",
      "product_id",
      "usage",
      "ordinal",
    ]);
    expect(demoIndex?.config.unique).toBe(true);
    expect(demoIndex?.config.where).toBeDefined();
    const checks = getTableConfig(brandMediaLinks).checks;
    const collectionCheck = checks.find(
      (check) => check.name === "brand_media_links_collection_valid",
    );
    expect(collectionCheck).toBeDefined();
    const collectionExpression = new PgDialect().sqlToQuery(
      collectionCheck!.value,
    ).sql;
    expect(collectionExpression).toContain(
      `"brand_media_links"."usage" = 'demo'`,
    );
    expect(collectionExpression).toContain(
      `"brand_media_links"."usage" not in ('product_image','demo')`,
    );
  });
});

const testCreativeAssets = pgTable("test_creative_assets", {
  workspaceId: uuid("workspace_id").notNull(),
  assetId: uuid("asset_id").notNull(),
  version: varchar("version", { length: 160 }).notNull(),
  status: varchar("status", { length: 16 }).notNull(),
  mimeType: text("mime_type").notNull(),
  measuredBytes: integer("measured_bytes").notNull(),
  durationSeconds: real("duration_seconds"),
});

/** Test-only fixture adapter. It creates no production capability or media bytes. */
function createTransactionalTestCreativeAdapter() {
  const metrics = { inspectedAssetCount: 0, privatePreviewCalls: 0 };
  const port: BrandReadyAssociationPort = {
    associationLimit: async () => 50,
    async withReadyAssociation<T>(
      transaction: object,
      assets: Array<{
        workspaceId: string;
        assetId: string;
        usage: BrandMediaUsage;
        expectedVersion?: string;
      }>,
      persist: (readyAssets: ReadyBrandAsset[]) => Promise<T>,
    ): Promise<T> {
      const tx = transaction as Parameters<
        Parameters<
          ReturnType<typeof createBrandDatabase>["db"]["transaction"]
        >[0]
      >[0];
      const authoritative = new Map<string, ReadyBrandAsset>();
      // Lock in deterministic order and hold the supplied transaction locks through persist().
      for (const requested of [...assets].sort(
        (a, b) =>
          a.workspaceId.localeCompare(b.workspaceId) ||
          a.assetId.localeCompare(b.assetId),
      )) {
        const [row] = await tx
          .select()
          .from(testCreativeAssets)
          .where(
            and(
              eq(testCreativeAssets.workspaceId, requested.workspaceId),
              eq(testCreativeAssets.assetId, requested.assetId),
            ),
          )
          .for("update")
          .limit(1);
        if (!row || row.status !== "ready") throw notFoundError();
        if (
          requested.expectedVersion &&
          requested.expectedVersion !== row.version
        )
          throw conflictError("Creative asset version changed.");
        authoritative.set(row.assetId, {
          workspaceId: row.workspaceId,
          assetId: row.assetId,
          version: row.version,
          status: "ready",
          usage: requested.usage,
          mimeType: row.mimeType,
          measuredBytes: row.measuredBytes,
          durationSeconds: row.durationSeconds,
        });
      }
      const ready = assets.map(
        (requested) => authoritative.get(requested.assetId)!,
      );
      return persist(ready);
    },
    async inspect(transaction, workspaceId, assets) {
      metrics.inspectedAssetCount += assets.length;
      const tx = transaction as Parameters<
        Parameters<
          ReturnType<typeof createBrandDatabase>["db"]["transaction"]
        >[0]
      >[0];
      if (!assets.length) return [];
      const rows = await tx
        .select()
        .from(testCreativeAssets)
        .where(
          and(
            eq(testCreativeAssets.workspaceId, workspaceId),
            inArray(
              testCreativeAssets.assetId,
              assets.map((asset) => asset.assetId),
            ),
          ),
        );
      const byKey = new Map(
        rows.map((row) => [`${row.assetId}:${row.version}`, row]),
      );
      return assets.map((asset) => {
        const row = byKey.get(`${asset.assetId}:${asset.version}`);
        return row
          ? {
              workspaceId,
              assetId: row.assetId,
              version: row.version,
              status: row.status as "ready" | "pending" | "failed" | "revoked",
              mimeType: row.mimeType,
              measuredBytes: row.measuredBytes,
              durationSeconds: row.durationSeconds,
            }
          : {
              workspaceId,
              assetId: asset.assetId,
              version: asset.version,
              status: "foreign" as const,
              mimeType: null,
              measuredBytes: null,
              durationSeconds: null,
            };
      });
    },
    async privatePreview(transaction, workspaceId, assetId, version) {
      metrics.privatePreviewCalls += 1;
      const tx = transaction as Parameters<
        Parameters<
          ReturnType<typeof createBrandDatabase>["db"]["transaction"]
        >[0]
      >[0];
      const [asset] = await tx
        .select({ id: testCreativeAssets.assetId })
        .from(testCreativeAssets)
        .where(
          and(
            eq(testCreativeAssets.workspaceId, workspaceId),
            eq(testCreativeAssets.assetId, assetId),
            eq(testCreativeAssets.version, version),
            eq(testCreativeAssets.status, "ready"),
          ),
        )
        .limit(1);
      return asset
        ? `test-private-preview://${workspaceId}/${assetId}/${version}`
        : null;
    },
  };
  return {
    port,
    metrics,
    reset: () => {
      metrics.inspectedAssetCount = 0;
      metrics.privatePreviewCalls = 0;
    },
  };
}

databaseSuite("DrizzleBrandMediaRepository against isolated PostgreSQL", () => {
  const workspaceA = "00000000-0000-4000-8000-000000000201";
  const workspaceB = "00000000-0000-4000-8000-000000000202";
  const workspaceC = "00000000-0000-4000-8000-000000000203";
  const workspaceD = "00000000-0000-4000-8000-000000000204";
  const workspaceE = "00000000-0000-4000-8000-000000000205";
  const schemaName = `brand_media_test_${randomUUID().replace(/-/gu, "")}`;
  const client = databaseUrl
    ? postgres(databaseUrl, { max: 1, prepare: false })
    : null;
  const connection = databaseUrl
    ? createBrandDatabase(databaseUrl, { maxConnections: 1 })
    : null;
  const brandService = connection
    ? new BrandService(new DrizzleBrandRepository(connection.db))
    : null;
  const testCreative = createTransactionalTestCreativeAdapter();
  const mediaService = connection
    ? new BrandMediaService(
        new DrizzleBrandMediaRepository(),
        testCreative.port,
      )
    : null;

  beforeAll(async () => {
    if (!client || !connection) return;
    await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await client.unsafe(`SET search_path TO "${schemaName}"`);
    await connection.setSearchPath(schemaName);
    await client.unsafe(
      "CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)",
    );
    await client.unsafe(
      `INSERT INTO identity_workspaces (id) VALUES ('${workspaceA}'), ('${workspaceB}'), ('${workspaceC}'), ('${workspaceD}'), ('${workspaceE}')`,
    );
    const migration = await readFile(
      new URL("../../../../drizzle/0003_brand.sql", import.meta.url),
      "utf8",
    );
    await client.unsafe(migration);
    await client.unsafe(`
      CREATE TABLE test_creative_assets (
        workspace_id uuid NOT NULL,
        asset_id uuid NOT NULL,
        version varchar(160) NOT NULL,
        status varchar(16) NOT NULL,
        mime_type text NOT NULL,
        measured_bytes integer NOT NULL,
        duration_seconds real,
        PRIMARY KEY (workspace_id, asset_id)
      )
    `);
    await client.unsafe(`INSERT INTO test_creative_assets (workspace_id, asset_id, version, status, mime_type, measured_bytes, duration_seconds) VALUES
      ('${workspaceA}', '00000000-0000-4000-8000-000000000301', 'image-v1', 'ready', 'image/webp', 1000, NULL),
      ('${workspaceA}', '00000000-0000-4000-8000-000000000302', 'image-v2', 'ready', 'image/jpeg', 2000, NULL),
      ('${workspaceA}', '00000000-0000-4000-8000-000000000303', 'audio-v1', 'ready', 'audio/mpeg', 3000, 1.2),
      ('${workspaceA}', '00000000-0000-4000-8000-000000000304', 'audio-v2', 'ready', 'audio/mpeg', 4000, 1.4),
      ('${workspaceA}', '00000000-0000-4000-8000-000000000305', 'image-v1', 'ready', 'image/webp', 5000, NULL),
      ('${workspaceC}', '00000000-0000-4000-8000-000000000303', 'audio-v1', 'ready', 'audio/mpeg', 3000, 1.2),
      ('${workspaceC}', '00000000-0000-4000-8000-000000000304', 'audio-v2', 'ready', 'audio/mpeg', 4000, 1.4),
      ('${workspaceD}', '00000000-0000-4000-8000-000000000301', 'image-v1', 'ready', 'image/webp', 1000, NULL),
      ('${workspaceD}', '00000000-0000-4000-8000-000000000302', 'image-v2', 'ready', 'image/jpeg', 2000, NULL),
      ('${workspaceE}', '00000000-0000-4000-8000-000000000306', 'page-image-v1', 'ready', 'image/webp', 1000, NULL),
      ('${workspaceE}', '00000000-0000-4000-8000-000000000307', 'page-image-v2', 'ready', 'image/jpeg', 2000, NULL)`);
  });

  afterAll(async () => {
    if (connection) await connection.close();
    if (client) {
      await client.unsafe("SET search_path TO public");
      await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  });

  async function seedProfile(workspaceId: string, actorId: string) {
    if (!brandService)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    return brandService.patchProfile({
      workspaceId,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: 0,
      patch: { name: "Acme" },
    });
  }

  it("persists authoritative media versions, order, classification and detach without deleting Creative bytes", async () => {
    if (!connection || !mediaService || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const actorId = "00000000-0000-4000-8000-000000000401";
    const profile = await seedProfile(workspaceA, actorId);
    const firstAsset = "00000000-0000-4000-8000-000000000301";
    const secondAsset = "00000000-0000-4000-8000-000000000302";
    const thirdAsset = "00000000-0000-4000-8000-000000000305";
    const attached = await connection.db.transaction((transaction) =>
      mediaService.attach(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: profile.profile.revision,
        },
        {
          expectedRevision: profile.profile.revision,
          usage: "general_photo",
          assets: [
            { assetId: firstAsset, expectedAssetVersion: "image-v1" },
            { assetId: secondAsset },
            { assetId: thirdAsset },
          ],
        },
      ),
    );
    expect(attached.result.map((link) => link.assetVersion)).toEqual([
      "image-v1",
      "image-v2",
      "image-v1",
    ]);
    expect(attached.revision).toBe(profile.profile.revision + 1);

    const ordered = await connection.db.transaction((transaction) =>
      mediaService.order(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: attached.revision,
        },
        {
          expectedRevision: attached.revision,
          usage: "general_photo",
          linkIds: [
            attached.result[1]!.id,
            attached.result[0]!.id,
            attached.result[2]!.id,
          ],
        },
      ),
    );
    expect(ordered.revision).toBe(attached.revision + 1);
    const loaded = await connection.db.transaction((transaction) =>
      mediaService.list(
        { transaction, workspaceId: workspaceA },
        { usage: "general_photo", limit: 50 },
      ),
    );
    expect(loaded.items.map((link) => link.id)).toEqual([
      attached.result[1]!.id,
      attached.result[0]!.id,
      attached.result[2]!.id,
    ]);
    expect(loaded.items[0]?.isMain).toBe(false);

    const classified = await connection.db.transaction((transaction) =>
      mediaService.classify(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: ordered.revision,
        },
        {
          expectedRevision: ordered.revision,
          linkId: attached.result[1]!.id,
          usage: "logo",
        },
      ),
    );
    expect(classified.revision).toBe(ordered.revision + 1);
    expect(
      (
        await connection.db.transaction((transaction) =>
          mediaService.list(
            { transaction, workspaceId: workspaceA },
            { usage: "logo" },
          ),
        )
      ).items[0]?.usage,
    ).toBe("logo");

    const addedLogo = await connection.db.transaction((transaction) =>
      mediaService.attach(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: classified.revision,
        },
        {
          expectedRevision: classified.revision,
          usage: "logo",
          assets: [{ assetId: firstAsset }],
        },
      ),
    );

    const detachedLogo = await connection.db.transaction((transaction) =>
      mediaService.detach(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: addedLogo.revision,
        },
        { expectedRevision: addedLogo.revision, linkId: classified.result!.id },
      ),
    );

    const classifiedIntoSparseLogoCollection = await connection.db.transaction(
      (transaction) =>
        mediaService.classify(
          {
            transaction,
            workspaceId: workspaceA,
            actorId,
            idempotencyKey: randomUUID(),
            expectedRevision: detachedLogo.revision,
          },
          {
            expectedRevision: detachedLogo.revision,
            linkId: attached.result[2]!.id,
            usage: "logo",
          },
        ),
    );
    expect(classifiedIntoSparseLogoCollection.result?.ordinal).toBe(2);

    await client`update brand_media_links set ordinal = 1000 where id = ${addedLogo.result[0]!.id}::uuid`;
    await client`update brand_media_links set ordinal = 1001 where id = ${classifiedIntoSparseLogoCollection.result!.id}::uuid`;
    const reorderedHighOrdinals = await connection.db.transaction(
      (transaction) =>
        mediaService.order(
          {
            transaction,
            workspaceId: workspaceA,
            actorId,
            idempotencyKey: randomUUID(),
            expectedRevision: classifiedIntoSparseLogoCollection.revision,
          },
          {
            expectedRevision: classifiedIntoSparseLogoCollection.revision,
            usage: "logo",
            linkIds: [
              classifiedIntoSparseLogoCollection.result!.id,
              addedLogo.result[0]!.id,
            ],
          },
        ),
    );
    expect(reorderedHighOrdinals.result).toEqual([
      classifiedIntoSparseLogoCollection.result!.id,
      addedLogo.result[0]!.id,
    ]);

    const detached = await connection.db.transaction((transaction) =>
      mediaService.detach(
        {
          transaction,
          workspaceId: workspaceA,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: reorderedHighOrdinals.revision,
        },
        {
          expectedRevision: reorderedHighOrdinals.revision,
          linkId: attached.result[0]!.id,
        },
      ),
    );
    const remaining = await connection.db.transaction((transaction) =>
      mediaService.list({ transaction, workspaceId: workspaceA }),
    );
    expect(remaining.items).toHaveLength(2);
    expect(remaining.items.map((link) => link.usage)).toEqual(["logo", "logo"]);
    expect(detached.revision).toBe(reorderedHighOrdinals.revision + 1);
    const [bytesOwner] =
      await client`select status from test_creative_assets where workspace_id = ${workspaceA} and asset_id = ${firstAsset}::uuid`;
    expect(bytesOwner?.status).toBe("ready");
  });

  it("isolates associations across workspaces and rejects foreign Creative assets", async () => {
    if (!connection || !mediaService || !brandService)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const actorId = "00000000-0000-4000-8000-000000000402";
    const profile = await seedProfile(workspaceB, actorId);
    await expect(
      connection.db.transaction((transaction) =>
        mediaService.attach(
          {
            transaction,
            workspaceId: workspaceB,
            actorId,
            idempotencyKey: randomUUID(),
            expectedRevision: profile.profile.revision,
          },
          {
            expectedRevision: profile.profile.revision,
            usage: "logo",
            assets: [{ assetId: "00000000-0000-4000-8000-000000000301" }],
          },
        ),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      (
        await connection.db.transaction((transaction) =>
          mediaService.list({ transaction, workspaceId: workspaceB }),
        )
      ).items,
    ).toHaveLength(0);
    expect(
      (
        await connection.db.transaction((transaction) =>
          mediaService.list({ transaction, workspaceId: workspaceA }),
        )
      ).items.length,
    ).toBeGreaterThan(0);
  });

  it("replays the full pronunciation command before readiness and preserves a newer profile reference and mirror", async () => {
    if (!connection || !mediaService || !client || !brandService)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const actorId = "00000000-0000-4000-8000-000000000403";
    const initial = await seedProfile(workspaceC, actorId);
    const oldAsset = "00000000-0000-4000-8000-000000000303";
    const newAsset = "00000000-0000-4000-8000-000000000304";
    const oldKey = "00000000-0000-4000-8000-000000000411";
    const newKey = "00000000-0000-4000-8000-000000000412";
    const first = await connection.db.transaction((transaction) =>
      mediaService.setPronunciationAudio(
        {
          transaction,
          workspaceId: workspaceC,
          actorId,
          idempotencyKey: oldKey,
          expectedRevision: initial.profile.revision,
        },
        {
          expectedRevision: initial.profile.revision,
          text: "Acme",
          assetId: oldAsset,
        },
      ),
    );
    const second = await connection.db.transaction((transaction) =>
      mediaService.setPronunciationAudio(
        {
          transaction,
          workspaceId: workspaceC,
          actorId,
          idempotencyKey: newKey,
          expectedRevision: first.revision,
        },
        {
          expectedRevision: first.revision,
          text: "A-cme",
          assetId: newAsset,
        },
      ),
    );
    await client`update test_creative_assets set status = 'revoked' where workspace_id = ${workspaceC} and asset_id = ${oldAsset}::uuid`;
    const replay = await connection.db.transaction((transaction) =>
      mediaService.setPronunciationAudio(
        {
          transaction,
          workspaceId: workspaceC,
          actorId,
          idempotencyKey: oldKey,
          expectedRevision: initial.profile.revision,
        },
        {
          expectedRevision: initial.profile.revision,
          text: "Acme",
          assetId: oldAsset,
        },
      ),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.revision).toBe(first.revision);
    expect(second.revision).toBe(first.revision + 1);
    const profile = await brandService.getProfile(workspaceC);
    expect(profile.pronunciation.audio).toEqual({
      assetId: newAsset,
      version: "audio-v2",
    });
    expect(profile.pronunciation.confirmedFingerprint).toBeNull();
    const links = await connection.db.transaction(
      async (transaction) =>
        (
          await new DrizzleBrandMediaRepository().listPageState(
            workspaceC,
            transaction,
            { usage: "pronunciation", limit: 50 },
          )
        ).items,
    );
    expect(links.filter((item) => item.usage === "pronunciation")).toEqual([
      expect.objectContaining({
        assetId: newAsset,
        assetVersion: "audio-v2",
        usage: "pronunciation",
      }),
    ]);
  });

  it("creates keyset pages bound to the workspace and profile revision", async () => {
    if (!connection || !mediaService || !brandService)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const actorId = "00000000-0000-4000-8000-000000000404";
    const profile = await seedProfile(workspaceD, actorId);
    await connection.db.transaction((transaction) =>
      mediaService.attach(
        {
          transaction,
          workspaceId: workspaceD,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: profile.profile.revision,
        },
        {
          expectedRevision: profile.profile.revision,
          usage: "general_photo",
          assets: [
            { assetId: "00000000-0000-4000-8000-000000000301" },
            { assetId: "00000000-0000-4000-8000-000000000302" },
          ],
        },
      ),
    );
    const current = await brandService.getProfile(workspaceD);
    const page = await connection.db.transaction((transaction) =>
      mediaService.list(
        { transaction, workspaceId: workspaceD },
        { usage: "general_photo", limit: 1 },
      ),
    );
    expect(page.nextCursor).not.toBeNull();
    const next = await connection.db.transaction((transaction) =>
      mediaService.list(
        { transaction, workspaceId: workspaceD },
        { usage: "general_photo", limit: 1, cursor: page.nextCursor! },
      ),
    );
    expect(next.items.length).toBeLessThanOrEqual(1);
    await brandService.patchProfile({
      workspaceId: workspaceD,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: current.revision,
      patch: { country: "NZ" },
    });
    await expect(
      connection.db.transaction((transaction) =>
        mediaService.list(
          { transaction, workspaceId: workspaceD },
          { usage: "general_photo", limit: 1, cursor: page.nextCursor! },
        ),
      ),
    ).rejects.toThrow("changed");
    expect(profile.profile.revision + 1).toBe(current.revision);
  });

  it("bounds SQL and Creative work to one page plus its product's configured main-image candidates", async () => {
    if (!connection || !mediaService || !brandService || !client)
      throw new Error("Database suite requires TEST_DATABASE_URL.");
    const actorId = "00000000-0000-4000-8000-000000000405";
    const initial = await seedProfile(workspaceE, actorId);
    const archivedProduct = await brandService.createProduct({
      workspaceId: workspaceE,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: initial.profile.revision,
      product: { name: "Archived product" },
    });
    const archived = await brandService.archiveProduct({
      workspaceId: workspaceE,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: archivedProduct.profile.revision,
      productId: archivedProduct.result.id,
    });
    const activeProduct = await brandService.createProduct({
      workspaceId: workspaceE,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: archived.profile.revision,
      product: { name: "Current product" },
    });
    const firstAsset = "00000000-0000-4000-8000-000000000306";
    const secondAsset = "00000000-0000-4000-8000-000000000307";
    const attached = await connection.db.transaction((transaction) =>
      mediaService.attach(
        {
          transaction,
          workspaceId: workspaceE,
          actorId,
          idempotencyKey: randomUUID(),
          expectedRevision: activeProduct.profile.revision,
        },
        {
          expectedRevision: activeProduct.profile.revision,
          usage: "product_image",
          productId: activeProduct.result.id,
          assets: [{ assetId: firstAsset }, { assetId: secondAsset }],
        },
      ),
    );
    const [profileRow] =
      await client`select id from brand_profiles where workspace_id = ${workspaceE}::uuid`;
    expect(profileRow).toBeDefined();
    // Simulate a large history left behind by archived products. It must not enter
    // the page query or cause inspection/private-preview work.
    for (let ordinal = 0; ordinal < 250; ordinal += 1) {
      await client`insert into brand_media_links (workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal)
        values (${workspaceE}::uuid, ${profileRow!.id}::uuid, ${randomUUID()}::uuid, ${`old-${ordinal}`}, 'product_image', ${archivedProduct.result.id}::uuid, ${ordinal})`;
    }
    await client`update test_creative_assets set status = 'revoked' where workspace_id = ${workspaceE}::uuid and asset_id = ${firstAsset}::uuid`;

    testCreative.reset();
    const firstPage = await connection.db.transaction((transaction) =>
      mediaService.list(
        { transaction, workspaceId: workspaceE },
        {
          usage: "product_image",
          productId: activeProduct.result.id,
          limit: 1,
        },
      ),
    );
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.items[0]).toMatchObject({
      assetId: firstAsset,
      availability: "unavailable",
      isMain: false,
    });
    expect(firstPage.nextCursor).toBeTruthy();
    expect(testCreative.metrics.inspectedAssetCount).toBeLessThanOrEqual(2);
    expect(testCreative.metrics.privatePreviewCalls).toBeLessThanOrEqual(1);

    testCreative.reset();
    const secondPage = await connection.db.transaction((transaction) =>
      mediaService.list(
        { transaction, workspaceId: workspaceE },
        {
          usage: "product_image",
          productId: activeProduct.result.id,
          limit: 1,
          cursor: firstPage.nextCursor!,
        },
      ),
    );
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0]).toMatchObject({
      assetId: secondAsset,
      availability: "ready",
      isMain: true,
    });
    expect(secondPage.nextCursor).toBeNull();
    expect(testCreative.metrics.inspectedAssetCount).toBeLessThanOrEqual(2);
    expect(testCreative.metrics.privatePreviewCalls).toBeLessThanOrEqual(1);
    expect(attached.result).toHaveLength(2);
  });
});
