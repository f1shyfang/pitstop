import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it } from "vitest";

const ws = "00000000-0000-4000-8000-000000000001",
  asset = "00000000-0000-4000-8000-000000000002",
  other = "00000000-0000-4000-8000-000000000003";
let db: PGlite | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});
async function fixture() {
  db = new PGlite();
  await db.exec(`
 CREATE TABLE creative_distribution_retentions(workspace_id uuid,media_id uuid,media_version integer,released_at timestamptz);
 CREATE TABLE publishing_review_retentions(workspace_id uuid,media_id uuid,asset_version text,released_at timestamptz,expires_at timestamptz);
 CREATE TABLE creative_instagram_copy_retentions(workspace_id uuid,media_id uuid,media_version integer,derived_approval_id uuid,released_at timestamptz);
 CREATE TABLE creative_instagram_copy_approvals(workspace_id uuid,id uuid,preparation_id uuid);
 CREATE TABLE creative_instagram_copy_preparations(workspace_id uuid,id uuid,source_media_id uuid,source_media_version integer,state text,output_media_id uuid);
 CREATE TABLE creative_media(workspace_id uuid,id uuid,status text);
 CREATE TABLE brand_media_links(workspace_id uuid,asset_id uuid,asset_version text);
 CREATE TABLE creative_sets(workspace_id uuid,id uuid,archived_at timestamptz);
 CREATE TABLE creative_set_members(workspace_id uuid,set_id uuid,media_id uuid,media_version integer);
 CREATE TABLE creative_personas(workspace_id uuid,base_media_id uuid,base_media_version integer,archived_at timestamptz);
 CREATE TABLE creative_jobs(workspace_id uuid,execution_state text,settlement_state text,input_snapshot jsonb);
 `);
  const source = await readFile(
    new URL(
      "../../../../drizzle/0045_creative_generated_output_deletion.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const start = source.indexOf(
    "CREATE FUNCTION public.creative_generated_output_deletion_has_holds(",
  );
  await db.exec(
    source.slice(start, source.indexOf("\n--> statement-breakpoint", start)),
  );
  return db;
}
async function held(d: PGlite) {
  return (
    await d.query<{ held: boolean }>(
      "SELECT creative_generated_output_deletion_has_holds($1,$2,4) held",
      [ws, asset],
    )
  ).rows[0].held;
}
it("counts exact live distribution holds, excluding released/foreign/version history", async () => {
  const d = await fixture();
  expect(await held(d)).toBe(false);
  await d.query(
    "INSERT INTO creative_distribution_retentions VALUES($1,$2,3,NULL),($3,$2,4,NULL),($1,$2,4,now())",
    [ws, asset, other],
  );
  expect(await held(d)).toBe(false);
  await d.query(
    "INSERT INTO creative_distribution_retentions VALUES($1,$2,4,NULL)",
    [ws, asset],
  );
  expect(await held(d)).toBe(true);
});
it("uses actual review expiry semantics", async () => {
  const d = await fixture();
  await d.query(
    "INSERT INTO publishing_review_retentions VALUES($1,$2,'4',NULL,now()-interval '1 second')",
    [ws, asset],
  );
  expect(await held(d)).toBe(false);
  await d.exec(
    "UPDATE publishing_review_retentions SET expires_at=now()+interval '1 hour'",
  );
  expect(await held(d)).toBe(true);
  await d.exec("UPDATE publishing_review_retentions SET released_at=now()");
  expect(await held(d)).toBe(false);
});
for (const path of ["media", "set", "brand"] as const)
  it(`retains nonterminal persisted ${path} source and releases only terminal history`, async () => {
    const d = await fixture();
    const source = { id: asset, version: 4 };
    const references =
      path === "media"
        ? { media: [source] }
        : path === "set"
          ? { media: [], sets: [{ members: [source] }] }
          : {
              media: [],
              sets: [],
              brand: { media: { assets: [{ assetId: asset, version: "4" }] } },
            };
    await d.query(
      "INSERT INTO creative_jobs VALUES($1,'reconciling','reserved',$2::jsonb)",
      [ws, JSON.stringify({ references })],
    );
    expect(await held(d)).toBe(true);
    await d.exec(
      "UPDATE creative_jobs SET execution_state='output_verified',settlement_state='capture_pending'",
    );
    expect(await held(d)).toBe(true);
    await d.exec("UPDATE creative_jobs SET settlement_state='captured'");
    expect(await held(d)).toBe(false);
  });
it("fails closed for malformed persisted source shapes", async () => {
  const d = await fixture();
  await d.query(
    "INSERT INTO creative_jobs VALUES($1,'queued','reserved',$2::jsonb)",
    [
      ws,
      JSON.stringify({ references: { media: [], sets: [{ members: null }] } }),
    ],
  );
  expect(await held(d)).toBe(true);
});
it("keeps pending and live ready Instagram derivatives bound to their original parent", async () => {
  const d = await fixture();
  await d.query(
    "INSERT INTO creative_instagram_copy_preparations VALUES($1,$3,$2,4,'encoding',$3)",
    [ws, asset, other],
  );
  expect(await held(d)).toBe(true);
  await d.exec(
    "UPDATE creative_instagram_copy_preparations SET state='failed'",
  );
  expect(await held(d)).toBe(false);
  await d.exec("UPDATE creative_instagram_copy_preparations SET state='ready'");
  expect(await held(d)).toBe(false);
  await d.query("INSERT INTO creative_media VALUES($1,$2,'ready')", [
    ws,
    other,
  ]);
  expect(await held(d)).toBe(true);
});
it("retains original parent through separately identified derived publication hold", async () => {
  const d = await fixture();
  await d.query(
    "INSERT INTO creative_instagram_copy_preparations VALUES($1,$3,$2,4,'ready',$3)",
    [ws, asset, other],
  );
  await d.query(
    "INSERT INTO creative_instagram_copy_approvals VALUES($1,$2,$2)",
    [ws, other],
  );
  await d.query(
    "INSERT INTO creative_instagram_copy_retentions VALUES($1,$2,1,$2,NULL)",
    [ws, other],
  );
  expect(await held(d)).toBe(true);
});
it("blocks exact Brand links, current sets and persona bases without retaining archived set history", async () => {
  const d = await fixture();
  await d.query("INSERT INTO creative_sets VALUES($1,$2,now())", [ws, other]);
  await d.query("INSERT INTO creative_set_members VALUES($1,$2,$3,4)", [
    ws,
    other,
    asset,
  ]);
  expect(await held(d)).toBe(false);
  await d.exec("UPDATE creative_sets SET archived_at=NULL");
  expect(await held(d)).toBe(true);
  await d.exec("DELETE FROM creative_set_members");
  await d.query("INSERT INTO creative_personas VALUES($1,$2,4,NULL)", [
    ws,
    asset,
  ]);
  expect(await held(d)).toBe(true);
  await d.exec("DELETE FROM creative_personas");
  await d.query("INSERT INTO brand_media_links VALUES($1,$2,'4')", [ws, asset]);
  expect(await held(d)).toBe(true);
});
