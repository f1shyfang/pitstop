import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppTx } from "@/lib/db";
import { workspaceId } from "@/modules/identity/domain/ids";
import { createCreativeAssetPort } from "./creative-asset";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const connectionString =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
const enabled = Boolean(connectionString);
const schema = `creative_asset_test_${randomUUID().replaceAll("-", "")}`;
let client: ReturnType<typeof postgres> | undefined;
let database: ReturnType<typeof drizzle> | undefined;

describe.skipIf(!enabled)("Creative asset PostgreSQL lock integration", () => {
  beforeAll(async () => {
    const parsed = new URL(connectionString as string);
    const databaseName = decodeURIComponent(parsed.pathname.slice(1));
    const explicitlyConfirmedName = process.env.TEST_DATABASE_NAME?.trim();
    if (
      !/^(test|creative_test|creative_ci)[_-]/i.test(databaseName) &&
      explicitlyConfirmedName !== databaseName
    ) {
      throw new Error(
        "TEST_DATABASE_URL must target a dedicated database whose name starts with test_, creative_test_, or creative_ci_.",
      );
    }
    client = postgres(connectionString as string, {
      max: 4,
      onnotice: () => {},
    });
    await client.unsafe(`CREATE SCHEMA ${schema}`);
    const setup = await client.reserve();
    try {
      await setup.unsafe(`SET search_path TO ${schema}`);
      await setup.unsafe(await readFile(migrationPath, "utf8"));
    } finally {
      await setup.release();
    }
    database = drizzle(client);
  });

  afterAll(async () => {
    if (!client) return;
    await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end({ timeout: 5 });
  });

  it("keeps row locks through persist so concurrent revocation waits", async () => {
    if (!database || !client) {
      throw new Error("Dedicated PostgreSQL test database is not connected.");
    }
    const wid = randomUUID();
    const actorId = randomUUID();
    const assetId = randomUUID();
    await database.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET search_path TO ${schema}`));
      await tx.execute(sql`
        INSERT INTO creative_media (
          workspace_id, created_by, id, object_key, context, declared_bytes,
          byte_size, mime, checksum_sha256, storage_version, status,
          upload_state, quota_state, expires_at, width, height
        ) VALUES (
          ${wid}, ${actorId}, ${assetId}, ${`private/${wid}/${assetId}`},
          'library', 4096, 4096, 'image/png', ${"c".repeat(64)},
          'object-version-1', 'ready', 'complete', 'committed',
          now() + interval '1 day', 1600, 900
        )
      `);
    });

    let markEntered: (() => void) | undefined;
    let releasePersist: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const holdPersist = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    const port = createCreativeAssetPort();
    const association = database.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET search_path TO ${schema}`));
      return port.withReadyAssets(
        tx as AppTx,
        [
          {
            workspaceId: workspaceId(wid),
            assetId,
            usage: "general_photo",
            expectedVersion: "1",
            constraints: {
              allowedMimeTypes: ["image/png"],
              maxBytes: 10 * 1024 * 1024,
              maxWidth: 4096,
              maxHeight: 4096,
              maxPixels: 40_000_000,
            },
          },
        ],
        async () => {
          markEntered?.();
          await holdPersist;
          return "associated";
        },
      );
    });

    await entered;
    let revocationFinished = false;
    const revocation = database.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET search_path TO ${schema}`));
      await tx.execute(
        sql`UPDATE creative_media SET status = 'archived', version = version + 1 WHERE workspace_id = ${wid} AND id = ${assetId}`,
      );
      revocationFinished = true;
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(revocationFinished).toBe(false);
    } finally {
      releasePersist?.();
    }
    await Promise.all([association, revocation]);
    expect(revocationFinished).toBe(true);

    const [row] = await client.unsafe<{ status: string; version: number }[]>(
      `SELECT status, version FROM ${schema}.creative_media WHERE workspace_id = $1 AND id = $2`,
      [wid, assetId],
    );
    expect(row).toMatchObject({ status: "archived", version: 2 });
  });
});
