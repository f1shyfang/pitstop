import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrandService } from "../application/brand-service";
import { BrandError } from "../domain/errors";
import {
  createBrandDatabase,
  DrizzleBrandRepository,
} from "./drizzle-brand-repository";

const databaseUrl =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
const nativeSuite = databaseUrl ? describe : describe.skip;

nativeSuite("Brand concurrency on native PostgreSQL", () => {
  const schemaName = `brand_native_${randomUUID().replace(/-/gu, "")}`;
  const workspaceIds = [randomUUID(), randomUUID(), randomUUID()];
  const client = databaseUrl
    ? postgres(databaseUrl, { max: 1, prepare: false })
    : null;
  let isNativePostgres = false;
  let connectionA: ReturnType<typeof createBrandDatabase> | null = null;
  let connectionB: ReturnType<typeof createBrandDatabase> | null = null;
  let serviceA: BrandService | null = null;
  let serviceB: BrandService | null = null;

  beforeAll(async () => {
    if (!client || !databaseUrl) return;
    const [server] = await client<{ version: string }[]>`
      SELECT version() AS version
    `;
    isNativePostgres = !/pglite|emscripten|wasm/i.test(server?.version ?? "");
    if (!isNativePostgres) return;

    await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await client.unsafe(`SET search_path TO "${schemaName}", public`);
    await client.unsafe(
      "CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)",
    );
    for (const workspaceId of workspaceIds)
      await client`INSERT INTO identity_workspaces (id) VALUES (${workspaceId}::uuid)`;
    const migration = await readFile(
      new URL("../../../../drizzle/0003_brand.sql", import.meta.url),
      "utf8",
    );
    await client.unsafe(migration);
    await client.unsafe(`
      CREATE FUNCTION planning_canonical_jsonb(value jsonb) RETURNS text
        LANGUAGE SQL IMMUTABLE AS $$ SELECT value::text $$;
      CREATE TABLE planning_briefs (id uuid);
      CREATE TABLE planning_requests (id uuid);
      CREATE TABLE planning_request_attempts (id uuid);
      CREATE TABLE creative_quotes (
        id uuid NOT NULL,
        workspace_id uuid NOT NULL,
        CONSTRAINT creative_quotes_workspace_id_uq UNIQUE (workspace_id, id)
      );
    `);
    const brandKitMigration = await readFile(
      new URL(
        "../../../../drizzle/0013_brand_demo_refresh_admission.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await client.unsafe(brandKitMigration);

    const scopedUrl = new URL(databaseUrl);
    scopedUrl.searchParams.set(
      "options",
      `-c search_path=${schemaName},public`,
    );
    connectionA = createBrandDatabase(scopedUrl.toString(), {
      maxConnections: 2,
    });
    connectionB = createBrandDatabase(scopedUrl.toString(), {
      maxConnections: 2,
    });
    serviceA = new BrandService(new DrizzleBrandRepository(connectionA.db));
    serviceB = new BrandService(new DrizzleBrandRepository(connectionB.db));
  });

  afterAll(async () => {
    if (connectionA) await connectionA.close();
    if (connectionB) await connectionB.close();
    if (client) {
      if (isNativePostgres) {
        await client.unsafe("SET search_path TO public");
        await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      }
      await client.end();
    }
  });

  function assertNativeSetup(context: { skip: () => void }) {
    if (!isNativePostgres) context.skip();
    if (!client || !serviceA || !serviceB)
      throw new Error(
        "Native PostgreSQL concurrency test setup is incomplete.",
      );
  }

  function expectOneConflict(outcomes: PromiseSettledResult<unknown>[]) {
    const winners = outcomes.filter(
      (outcome) => outcome.status === "fulfilled",
    );
    const losers = outcomes.filter((outcome) => outcome.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const loser = losers[0];
    if (!loser || loser.status !== "rejected")
      throw new Error("Expected exactly one rejected concurrent write.");
    expect(loser.reason).toBeInstanceOf(BrandError);
    expect(loser.reason).toMatchObject({ code: "conflict", status: 409 });
  }

  it("commits one matching idempotent profile mutation across two connections", async (context) => {
    assertNativeSetup(context);
    const workspaceId = workspaceIds[0];
    if (!workspaceId || !serviceA || !serviceB || !client)
      throw new Error("Native PostgreSQL fixture is incomplete.");
    const actorId = randomUUID();
    const input = {
      workspaceId,
      actorId,
      idempotencyKey: randomUUID(),
      expectedRevision: 0,
      patch: { name: "Concurrent idempotent update" },
    };

    const outcomes = await Promise.all([
      serviceA.patchProfile(input),
      serviceB.patchProfile(input),
    ]);
    expect(outcomes.map((outcome) => outcome.replayed).sort()).toEqual([
      false,
      true,
    ]);
    expect(outcomes.map((outcome) => outcome.profile.revision)).toEqual([1, 1]);
    expect(
      await client`SELECT count(*)::int AS count FROM brand_command_receipts WHERE workspace_id = ${workspaceId}::uuid AND actor_id = ${actorId}::uuid`,
    ).toEqual([{ count: 1 }]);
    expect((await serviceA.getProfile(workspaceId)).revision).toBe(1);
  });

  it("allows one of two same-revision rule writes at the ten-rule cap", async (context) => {
    assertNativeSetup(context);
    const workspaceId = workspaceIds[1];
    if (!workspaceId || !serviceA || !serviceB || !client)
      throw new Error("Native PostgreSQL fixture is incomplete.");
    const actorId = randomUUID();
    let revision = 0;
    for (let index = 0; index < 9; index += 1) {
      const saved = await serviceA.addRule({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        rule: { kind: "do", text: `Concurrent cap rule ${index}` },
      });
      revision = saved.profile.revision;
    }
    expect(revision).toBe(9);

    const outcomes = await Promise.allSettled([
      serviceA.addRule({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        rule: { kind: "do", text: "Concurrent cap rule A" },
      }),
      serviceB.addRule({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        rule: { kind: "do", text: "Concurrent cap rule B" },
      }),
    ]);
    expectOneConflict(outcomes);
    const profile = await serviceA.getProfile(workspaceId);
    expect(profile.revision).toBe(10);
    expect(profile.rules.filter((rule) => rule.kind === "do")).toHaveLength(10);
    expect(
      await client`SELECT count(*)::int AS count FROM brand_rules WHERE workspace_id = ${workspaceId}::uuid AND kind = 'do'`,
    ).toEqual([{ count: 10 }]);
  });

  it("allows one of two same-revision product writes at the 24-product cap", async (context) => {
    assertNativeSetup(context);
    const workspaceId = workspaceIds[2];
    if (!workspaceId || !serviceA || !serviceB || !client)
      throw new Error("Native PostgreSQL fixture is incomplete.");
    const actorId = randomUUID();
    let revision = 0;
    for (let index = 0; index < 23; index += 1) {
      const saved = await serviceA.createProduct({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        product: { name: `Concurrent cap product ${index}` },
      });
      revision = saved.profile.revision;
    }
    expect(revision).toBe(23);

    const outcomes = await Promise.allSettled([
      serviceA.createProduct({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        product: { name: "Concurrent cap product A" },
      }),
      serviceB.createProduct({
        workspaceId,
        actorId,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
        product: { name: "Concurrent cap product B" },
      }),
    ]);
    expectOneConflict(outcomes);
    const profile = await serviceA.getProfile(workspaceId);
    expect(profile.revision).toBe(24);
    expect(
      profile.products.filter((product) => !product.archivedAt),
    ).toHaveLength(24);
    expect(
      await client`SELECT count(*)::int AS count FROM brand_products WHERE workspace_id = ${workspaceId}::uuid AND archived_at IS NULL`,
    ).toEqual([{ count: 24 }]);
  });

  it("enforces the active refresh unique index across two native sessions", async (context) => {
    assertNativeSetup(context);
    const workspaceId = workspaceIds[0];
    if (!databaseUrl || !workspaceId || !client)
      throw new Error("Native PostgreSQL fixture is incomplete.");
    const [profile] = await client<{ id: string }[]>`
      INSERT INTO brand_profiles (workspace_id) VALUES (${workspaceId}::uuid)
      ON CONFLICT (workspace_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id
      RETURNING id::text AS id
    `;
    if (!profile) throw new Error("Brand profile fixture is unavailable.");

    const scopedUrl = new URL(databaseUrl);
    scopedUrl.searchParams.set(
      "options",
      `-c search_path=${schemaName},public`,
    );
    const sessionA = postgres(scopedUrl.toString(), { max: 1, prepare: false });
    const sessionB = postgres(scopedUrl.toString(), { max: 1, prepare: false });
    try {
      const attempts = await Promise.allSettled([
        sessionA`
          INSERT INTO brand_refresh_jobs (workspace_id,profile_id,initiated_by,website_snapshot,base_knowledge_revision,status)
          VALUES (${workspaceId}::uuid,${profile.id}::uuid,${randomUUID()}::uuid,'https://example.test',0,'queued')
        `,
        sessionB`
          INSERT INTO brand_refresh_jobs (workspace_id,profile_id,initiated_by,website_snapshot,base_knowledge_revision,status)
          VALUES (${workspaceId}::uuid,${profile.id}::uuid,${randomUUID()}::uuid,'https://example.test',0,'running')
        `,
      ]);
      expect(
        attempts.filter((attempt) => attempt.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        attempts.filter((attempt) => attempt.status === "rejected"),
      ).toHaveLength(1);
      expect(
        await client<{ count: number }[]>`
          SELECT count(*)::int AS count FROM brand_refresh_jobs
          WHERE workspace_id = ${workspaceId}::uuid AND status IN ('queued','running')
        `,
      ).toEqual([{ count: 1 }]);
    } finally {
      await sessionA.end();
      await sessionB.end();
    }
  });
});
