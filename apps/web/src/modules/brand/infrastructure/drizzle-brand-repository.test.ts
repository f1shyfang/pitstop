import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createBrandDatabase, DrizzleBrandRepository } from "./drizzle-brand-repository";
import { BrandService } from "../application/brand-service";

const databaseUrl = process.env.TEST_DATABASE_URL;
const databaseSuite = databaseUrl ? describe : describe.skip;

databaseSuite("DrizzleBrandRepository against isolated PostgreSQL", () => {
  const workspaceA = "00000000-0000-4000-8000-000000000101";
  const workspaceB = "00000000-0000-4000-8000-000000000102";
  const schemaName = `brand_test_${randomUUID().replace(/-/gu, "")}`;
  const client = databaseUrl ? postgres(databaseUrl, { max: 3, prepare: false }) : null;
  const connection = databaseUrl ? createBrandDatabase(databaseUrl) : null;
  const service = connection ? new BrandService(new DrizzleBrandRepository(connection.db)) : null;

  beforeAll(async () => {
    if (!client || !service) return;
    await client.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await client.unsafe(`SET search_path TO "${schemaName}"`);
    await connection?.setSearchPath(schemaName);
    const migration = await readFile(new URL("./0003_brand.sql", import.meta.url), "utf8");
    await client.unsafe(migration);
  });

  afterAll(async () => {
    if (connection) await connection.close();
    if (client) {
      await client.unsafe("SET search_path TO public");
      await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  });

  it("persists and reloads a profile, stable rule IDs, and tenant-scoped reads", async () => {
    if (!service) throw new Error("Database suite requires TEST_DATABASE_URL.");
    const user1 = "00000000-0000-4000-8000-000000000211";
    const created = await service.patchProfile({ workspaceId: workspaceA, actorId: user1, idempotencyKey: crypto.randomUUID(), expectedRevision: 0, patch: { name: "Acme", website: "https://example.com" } });
    const rule = await service.addRule({ workspaceId: workspaceA, actorId: user1, idempotencyKey: crypto.randomUUID(), expectedRevision: created.profile.revision, rule: { kind: "do", text: "Use plain words" } });
    await service.patchProfile({ workspaceId: workspaceA, actorId: user1, idempotencyKey: crypto.randomUUID(), expectedRevision: rule.profile.revision, patch: { country: "Australia" } });
    const loaded = await service.getProfile(workspaceA);
    expect(loaded.fields.name?.value).toBe("Acme");
    expect(loaded.rules[0]?.id).toBe(rule.result.id);
    expect((await service.getProfile(workspaceB)).fields).toEqual({});
  });

  it("replays matching receipts, rejects mismatched reuse, and replaces expired receipts", async () => {
    if (!service || !client) throw new Error("Database suite requires TEST_DATABASE_URL.");
    const key = crypto.randomUUID();
    const input = { workspaceId: workspaceB, actorId: "00000000-0000-4000-8000-000000000212", idempotencyKey: key, expectedRevision: 0, patch: { name: "Replay" } };
    const first = await service.patchProfile(input);
    const replay = await service.patchProfile(input);
    expect(replay.replayed).toBe(true);
    await expect(service.patchProfile({ ...input, patch: { name: "Different" } })).rejects.toThrow("different command");
    await client`update brand_command_receipts set created_at = now() - interval '25 hours' where workspace_id = ${workspaceB} and idempotency_key = ${key}::uuid`;
    const expiredReplay = await service.patchProfile({ ...input, expectedRevision: first.profile.revision });
    expect(expiredReplay.replayed).toBe(false);
  });

  it("rejects stale aggregate revisions without overwriting current state", async () => {
    if (!service) throw new Error("Database suite requires TEST_DATABASE_URL.");
    const initial = await service.getProfile(workspaceB);
    const first = await service.patchProfile({ workspaceId: workspaceB, actorId: "00000000-0000-4000-8000-000000000213", idempotencyKey: crypto.randomUUID(), expectedRevision: initial.revision, patch: { country: "NZ" } });
    await expect(service.patchProfile({ workspaceId: workspaceB, actorId: "00000000-0000-4000-8000-000000000214", idempotencyKey: crypto.randomUUID(), expectedRevision: initial.revision, patch: { niche: "test" } })).rejects.toThrow("changed");
    expect((await service.getProfile(workspaceB)).revision).toBe(first.profile.revision);
  });
});
