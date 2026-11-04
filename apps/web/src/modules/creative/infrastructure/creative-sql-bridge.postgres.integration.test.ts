import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import { creativeSqlStatement } from "./drizzle-sql-bridge";
import type { MediaSql } from "./media/postgres-media-repository";
import { createPostgresMediaUploadRepository } from "./media/postgres-media-repository";
import { createPostgresMediaSetRepository } from "./media/postgres-media-set-repository";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const claimFenceFixturePath = fileURLToPath(
  new URL("./creative-claim-fence-test.sql", import.meta.url),
);
const connectionString =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
const enabled = Boolean(connectionString);
const schema = `creative_bridge_test_${randomUUID().replaceAll("-", "")}`;
let sql: ReturnType<typeof postgres> | undefined;
let db: ReturnType<typeof drizzle<typeof dbSchema>> | undefined;

function bridge(tx: AppTx): CreativeSqlTransaction & MediaSql {
  return {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const rows = await tx.execute(creativeSqlStatement(query, values));
      return Array.from(rows as unknown as Iterable<T>);
    },
  };
}

describe.skipIf(!enabled)("Creative SQL bridge PostgreSQL integration", () => {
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
    sql = postgres(connectionString as string, { max: 1, onnotice: () => {} });
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    await sql.unsafe(`SET search_path TO ${schema}`);
    await sql.unsafe(await readFile(migrationPath, "utf8"));
    await sql.unsafe(await readFile(claimFenceFixturePath, "utf8"));
    db = drizzle(sql, { schema: dbSchema });
  });

  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("creates and replaces set members with one, two, and several UUIDs through AppTx.execute", async () => {
    if (!sql || !db)
      throw new Error("Dedicated PostgreSQL test database is not connected.");
    const database = db;
    const connection = sql;
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const mediaIds = Array.from({ length: 5 }, () => randomUUID());
    const firstMediaId = mediaIds[0];
    if (!firstMediaId) throw new Error("Expected at least one test media ID.");
    for (const [index, mediaId] of mediaIds.entries()) {
      await connection.unsafe(
        `INSERT INTO creative_media
          (workspace_id,created_by,id,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,
           upload_state,quota_state,status,expires_at)
         VALUES ($1,$2,$3,$4,$5,'library',1024,1024,'image/png',repeat('a',64),'complete','committed','ready',now()+interval '1 day')`,
        [
          workspaceId,
          actorId,
          mediaId,
          `private/${workspaceId}/${index}`,
          `version-${index}`,
        ],
      );
    }

    const oneMemberSet = await database.transaction((tx) =>
      createPostgresMediaSetRepository(bridge(tx)).create({
        workspaceId,
        actorId,
        name: "One member",
        mediaType: "image",
        members: [{ mediaId: firstMediaId, mediaVersion: 1, position: 0 }],
      }),
    );
    expect(oneMemberSet.members).toEqual([
      { mediaId: mediaIds[0], mediaVersion: 1, position: 0 },
    ]);

    const twoMemberSet = await database.transaction((tx) =>
      createPostgresMediaSetRepository(bridge(tx)).replaceMembers({
        workspaceId,
        actorId,
        setId: oneMemberSet.id,
        expectedVersion: 1,
        members: mediaIds
          .slice(1, 3)
          .map((mediaId, position) => ({ mediaId, mediaVersion: 1, position })),
      }),
    );
    expect(twoMemberSet.members).toHaveLength(2);

    const manyMemberSet = await database.transaction((tx) =>
      createPostgresMediaSetRepository(bridge(tx)).replaceMembers({
        workspaceId,
        actorId,
        setId: oneMemberSet.id,
        expectedVersion: 2,
        members: mediaIds
          .slice(0, 5)
          .map((mediaId, position) => ({ mediaId, mediaVersion: 1, position })),
      }),
    );
    expect(manyMemberSet.members.map((member) => member.mediaId)).toEqual(
      mediaIds,
    );
  });

  it("round-trips upload expiry and quote expiry/approval Dates through real repositories and the bridge", async () => {
    if (!sql || !db)
      throw new Error("Dedicated PostgreSQL test database is not connected.");
    const database = db;
    const connection = sql;
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const uploadExpiry = new Date("2099-02-03T04:05:06.789Z");
    const stagingExpiry = new Date("2099-03-04T05:06:07.891Z");
    const quoteExpiry = new Date("2099-04-05T06:07:08.123Z");
    const approvedAt = new Date("2099-04-05T06:06:09.456Z");
    const intentId = randomUUID();
    const stagingId = randomUUID();
    const creativeId = randomUUID();
    const variantId = randomUUID();
    const draftInputHash = "d".repeat(64);

    await connection.unsafe(
      `INSERT INTO creative_creatives (workspace_id,id,created_by,updated_by,title,format_key,mode_key)
       VALUES ($1,$2,$3,$3,'Quote fixture','video','video')`,
      [workspaceId, creativeId, actorId],
    );
    await connection.unsafe(
      `INSERT INTO creative_variants (workspace_id,id,creative_id,created_by,draft_input_hash)
       VALUES ($1,$2,$3,$4,$5)`,
      [workspaceId, variantId, creativeId, actorId, draftInputHash],
    );

    await database.transaction(async (tx) => {
      const mediaRepository = createPostgresMediaUploadRepository(bridge(tx));
      await mediaRepository.createIntent({
        workspaceId,
        actorId,
        uploadId: intentId,
        objectKey: `private/${workspaceId}/intent`,
        context: "library",
        declaredBytes: 1024,
        reservationKey: `creative:upload:${intentId}`,
        expiresAt: uploadExpiry,
      });
      await mediaRepository.createStaging({
        workspaceId,
        actorId,
        uploadId: stagingId,
        objectKey: `private/${workspaceId}/staging`,
        context: "library",
        declaredBytes: 2048,
        reservationId: `quota:${stagingId}`,
        expiresAt: stagingExpiry,
      });
    });
    const uploadRows = await connection.unsafe<
      { id: string; expires_at: Date | string }[]
    >(
      `SELECT id,expires_at FROM creative_media WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
      [workspaceId, [intentId, stagingId]],
    );
    const expiryById = new Map(
      uploadRows.map((row) => [row.id, new Date(row.expires_at).toISOString()]),
    );
    expect(expiryById.get(intentId)).toBe(uploadExpiry.toISOString());
    expect(expiryById.get(stagingId)).toBe(stagingExpiry.toISOString());

    const generation = createPostgresGenerationRepository({
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        const rows = await database.execute(
          creativeSqlStatement(query, values),
        );
        return Array.from(rows as unknown as Iterable<T>);
      },
      async begin<T>(
        callback: (transaction: CreativeSqlTransaction) => Promise<T>,
      ) {
        return database.transaction((tx) => callback(bridge(tx)));
      },
    } as CreativeSql);
    let quoteId = "";
    await database.transaction(async (tx) => {
      const bound = bridge(tx);
      const quote = await generation.saveQuote({
        tx: bound,
        workspaceId,
        actorId,
        operation: "video",
        snapshot: {
          variantId,
          variantVersion: 1,
          variantInputHash: draftInputHash,
          annotationRevisionId: randomUUID(),
        },
        inputHash: "b".repeat(64),
        capabilityVersion: "provider-v1",
        billingQuoteId: `billing:${randomUUID()}`,
        price: { units: 1 },
        expiresAt: quoteExpiry,
      });
      quoteId = quote.id;
      await generation.consumeQuoteAndEnqueue({
        tx: bound,
        workspaceId,
        actorId,
        quoteId,
        billingReservationId: randomUUID(),
        idempotencyKey: `approve:${randomUUID()}`,
        requestHash: "request-hash",
        approvedAt,
      });
    });
    const [quoteRow] = await connection.unsafe<
      { expires_at: Date | string; approved_at: Date | string }[]
    >(
      `SELECT expires_at,approved_at FROM creative_quotes WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, quoteId],
    );
    if (!quoteRow)
      throw new Error("Generation repository did not persist the quote.");
    expect(new Date(quoteRow.expires_at).toISOString()).toBe(
      quoteExpiry.toISOString(),
    );
    expect(new Date(quoteRow.approved_at).toISOString()).toBe(
      approvedAt.toISOString(),
    );
  });
});
