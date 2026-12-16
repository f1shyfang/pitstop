import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { createCreativeService } from "../application/creative-service";
import {
  type CreateVariant,
  type CreativePrincipal,
  type CreativeTransaction,
  createVariantSchema,
} from "../domain/contracts";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "../domain/variant-creation";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

const preference = vi.hoisted(() => ({ language: "Spanish", version: 7 }));
vi.mock("@/modules/identity/application/preferences", () => ({
  readWorkspacePreferenceRecord: async () => preference,
}));
const pool = setupPgliteTestPool();
const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002",
  creativeId = "10000000-0000-4000-8000-000000000003",
  creationId = "10000000-0000-4000-8000-000000000004";
async function fixture() {
  preference.language = "Spanish";
  preference.version = 7;
  const db = await pool.acquire();
  await db.exec(
    await readFile(
      new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
      "utf8",
    ),
  );
  await db.exec("CREATE TABLE creation_audits(action text,target_id text)");
  const principal: CreativePrincipal = {
    workspaceId,
    actorId,
    permissions: new Set(["read", "write"]),
  };
  const service = createCreativeService(createPostgresCreativeRepository());
  const run = <T>(
    fn: (tx: CreativeTransaction) => Promise<T>,
    who = principal,
  ) =>
    db.transaction(async (sql) =>
      fn({
        appTx: {} as never,
        workspaceContext: {
          workspaceId: who.workspaceId,
          actor: { userId: who.actorId },
        } as never,
        unsafe: async <T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) => (await sql.query<T>(query, [...values])).rows,
        audit: async (event) => {
          await sql.query("INSERT INTO creation_audits VALUES($1,$2)", [
            event.action,
            event.targetId,
          ]);
        },
      }),
    );
  await db.query(
    "INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key) VALUES($1,$2,$3,$3,'Owned draft','slideshow','slideshow')",
    [creativeId, workspaceId, actorId],
  );
  const parent = await run((tx) =>
    service.createVariant(tx, principal, creativeId, {
      input: { formatKey: "slideshow", modeKey: "slideshow", prompt: "Parent" },
      language: "en",
    }),
  );
  const command = {
    creationId,
    parentVariantId: parent.id,
    input: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      prompt: "Private edited prompt",
    },
    script: "Private edited script",
    languagePreference: { language: "es", version: 7 },
  } as CreateVariant;
  const save = (value = command, who = principal, id = creativeId) =>
    run((tx) => service.createVariant(tx, who, id, value), who);
  const state = async () => {
    const result: Record<string, unknown> = {};
    for (const table of [
      "creative_variants",
      "creative_scripts",
      "creative_annotation_revisions",
      "creative_annotation_heads",
      "creation_audits",
      "creative_jobs",
      "creative_quotes",
    ])
      result[table] = (
        await db.query(
          `SELECT to_jsonb(t) value FROM ${table} t ORDER BY to_jsonb(t)::text`,
        )
      ).rows;
    return result;
  };
  return { db, principal, service, run, parent, command, save, state };
}
it("hashes accepted request keys in locale-independent order while preserving source order", () => {
  const canonical = (fields: Record<string, unknown>) =>
    canonicalCreationJson(
      variantCreationIntent(
        { actorId, workspaceId },
        creativeId,
        createVariantSchema.parse({
          creationId,
          parentVariantId: creativeId,
          input: { metadata: fields },
        }),
      ),
    );
  const a = canonical({ ä: 0, z: 1, é: 2, "e\u0301": 3, arr: [2, 1] });
  expect(a).toContain('"metadata":{"arr":[2,1],"e\u0301":3,"z":1,"ä":0,"é":2}');
  expect(canonical({ "e\u0301": 3, é: 2, z: 1, ä: 0, arr: [2, 1] })).toBe(a);
  expect(canonical({ "e\u0301": 3, é: 2, z: 1, ä: 0, arr: [1, 2] })).not.toBe(
    a,
  );
});

it("returns exact committed child before re-resolving changed language or parent readiness", async () => {
  const f = await fixture();
  const first = await f.save();
  const before = await f.state();
  preference.language = "Japanese";
  preference.version = 8;
  await f.db.query(
    "UPDATE creative_variants SET lifecycle='archived' WHERE id=$1",
    [f.parent.id],
  );
  const replay = await f.save();
  expect(first.id).toBe(creationId);
  expect(replay).toMatchObject({
    id: creationId,
    replayed: true,
    writingLanguage: { language: "es", source: "workspace", version: 7 },
  });
  const after = await f.state();
  expect((after.creative_variants as unknown[]).length).toBe(
    (before.creative_variants as unknown[]).length,
  );
  expect(after.creation_audits).toEqual(before.creation_audits);
});
it("rejects changed original intent, actor and tenant without any effects", async () => {
  const f = await fixture();
  await f.save();
  const before = await f.state();
  for (const command of [
    { ...f.command, script: "Changed" },
    { ...f.command, languagePreference: undefined },
    { ...f.command, input: { ...f.command.input, prompt: "Changed" } },
  ])
    await expect(f.save(command)).rejects.toThrow();
  await expect(
    f.save(f.command, {
      ...f.principal,
      actorId: "10000000-0000-4000-8000-000000000099",
    }),
  ).rejects.toThrow();
  await expect(
    f.save(f.command, {
      ...f.principal,
      workspaceId: "10000000-0000-4000-8000-000000000098",
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("projects an exact bound creation receipt separately and preserves the parent draft", async () => {
  const f = await fixture();
  const parentBefore = (
    await f.run((tx) => f.service.listVariants(tx, f.principal, creativeId))
  )[0];
  const saved = await f.save();
  const rows = await f.run((tx) =>
    f.service.listVariants(tx, f.principal, creativeId),
  );
  expect(saved).toMatchObject({
    id: creationId,
    creationReceipt: {
      creationId,
      requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
  const child = rows.find((row) => row.id === creationId);
  expect(child?.input).not.toHaveProperty("creationReceipt");
  expect(child?.input).not.toHaveProperty("writingLanguage");
  expect(child?.creationReceipt).toEqual(saved.creationReceipt);
  expect(rows.find((row) => row.id === f.parent.id)).toEqual(parentBefore);
});
it("does not resurrect an archived creative on exact retry", async () => {
  const f = await fixture();
  await f.save();
  await f.db.query(
    "UPDATE creative_creatives SET archived_at=now() WHERE id=$1",
    [creativeId],
  );
  const before = await f.state();
  await expect(f.save()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("accepts only a keyed child contract and rejects caller-supplied receipts", () => {
  expect(
    createVariantSchema.safeParse({
      creationId,
      parentVariantId: creativeId,
      language: "en",
    }).success,
  ).toBe(true);
  expect(
    createVariantSchema.safeParse({ creationId, language: "en" }).success,
  ).toBe(false);
  expect(
    createVariantSchema.safeParse({
      input: { creationReceipt: { creationId, requestHash: "a".repeat(64) } },
    }).success,
  ).toBe(false);
});
it("does not confuse an existing UUID/content row with an original child command", async () => {
  const f = await fixture();
  const before = await f.state();
  await expect(
    f.save({ ...f.command, creationId: f.parent.id }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("retains existing lifecycle and admits a separate intentional key", async () => {
  const f = await fixture();
  const first = await f.save();
  const second = await f.save({
    ...f.command,
    creationId: "10000000-0000-4000-8000-000000000005",
  });
  expect(second.id).not.toBe(first.id);
  await f.db.query(
    "UPDATE creative_variants SET lifecycle='failed' WHERE id=$1",
    [first.id],
  );
  const before = await f.state();
  expect(await f.save()).toMatchObject({
    id: first.id,
    lifecycle: "failed",
    replayed: true,
  });
  expect(await f.state()).toEqual(before);
});
it("rolls back every child effect when the creation audit fails", async () => {
  const f = await fixture();
  await f.db.exec(
    `CREATE FUNCTION reject_child_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.target_id='${creationId}' THEN RAISE EXCEPTION 'controlled child audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_child_audit BEFORE INSERT ON creation_audits FOR EACH ROW EXECUTE FUNCTION reject_child_audit();`,
  );
  const before = await f.state();
  await expect(f.save()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.exec(
    "DROP TRIGGER reject_child_audit ON creation_audits; DROP FUNCTION reject_child_audit()",
  );
  expect(await f.save()).toMatchObject({ id: creationId });
});
it("normalizes UUID case for the same creation identity without changing source order", async () => {
  const f = await fixture();
  const first = await f.save();
  const command = {
    ...f.command,
    creationId: creationId.toUpperCase(),
    parentVariantId: f.parent.id.toUpperCase(),
  };
  expect(
    await f.save(command, f.principal, creativeId.toUpperCase()),
  ).toMatchObject({
    id: first.id,
    replayed: true,
    creationReceipt: first.creationReceipt,
  });
});
