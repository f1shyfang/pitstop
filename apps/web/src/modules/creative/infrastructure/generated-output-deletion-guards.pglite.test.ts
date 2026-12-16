import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it } from "vitest";

const migration = new URL(
  "../../../../drizzle/0045_creative_generated_output_deletion.sql",
  import.meta.url,
);
let db: PGlite | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});
async function fixture() {
  db = new PGlite();
  await db.exec(`CREATE TABLE creative_media(id uuid,workspace_id uuid,status text,quota_state text,version integer,object_key text,updated_at timestamptz DEFAULT now());
    CREATE TABLE creative_generated_output_deletions(workspace_id uuid,media_id uuid,source_media_version integer,archived_media_version integer);`);
  const source = await readFile(migration, "utf8");
  const start = source.indexOf(
    "CREATE FUNCTION public.creative_generated_output_deletion_media_guard()",
  );
  const end = source.indexOf("\n--> statement-breakpoint", start);
  await db.exec(source.slice(start, end));
  await db.exec(`CREATE TRIGGER test_guard BEFORE UPDATE OR DELETE ON creative_media FOR EACH ROW EXECUTE FUNCTION creative_generated_output_deletion_media_guard();
    INSERT INTO creative_media VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','ready','committed',1,'original',now());`);
  return db;
}
it("preserves ordinary unadmitted media DELETE instead of silently cancelling it", async () => {
  const d = await fixture();
  await d.exec("DELETE FROM creative_media");
  expect(
    (await d.query<{ n: number }>("SELECT count(*)::int n FROM creative_media"))
      .rows[0].n,
  ).toBe(0);
});
it("blocks admitted identity changes and resurrection while preserving exact projection versions", async () => {
  const d = await fixture();
  await d.exec(`INSERT INTO creative_generated_output_deletions VALUES('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',1,2);
    UPDATE creative_media SET status='archived',version=2;`);
  await expect(
    d.exec("UPDATE creative_media SET status='ready',version=3"),
  ).rejects.toMatchObject({ code: "23514" });
  await expect(
    d.exec("UPDATE creative_media SET object_key='different'"),
  ).rejects.toMatchObject({ code: "23514" });
  await expect(d.exec("DELETE FROM creative_media")).rejects.toMatchObject({
    code: "23514",
  });
  await d.exec("UPDATE creative_media SET quota_state='deleted',version=3");
  await expect(
    d.exec("UPDATE creative_media SET quota_state='committed',version=2"),
  ).rejects.toMatchObject({ code: "23514" });
  expect(
    (await d.query("SELECT status,quota_state,version FROM creative_media"))
      .rows,
  ).toEqual([{ status: "archived", quota_state: "deleted", version: 3 }]);
});

it("rejects NULL mismatches on an actual SQL admission replay", async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY);
    CREATE TABLE identity_memberships(workspace_id uuid,user_id uuid);
    CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY);
    CREATE TABLE creative_media(workspace_id uuid,id uuid,source_job_id uuid,version integer,status text,quota_state text,context text,quota_ledger_family text,object_key text,storage_version text,UNIQUE(workspace_id,id));
    CREATE TABLE creative_jobs(workspace_id uuid,id uuid,execution_state text,settlement_state text,output_quota_state text,lease_token uuid,materialization_intents jsonb,UNIQUE(workspace_id,id));
    CREATE TABLE creative_generation_receipts(workspace_id uuid,job_id uuid,id uuid,attempt_key text,UNIQUE(workspace_id,job_id,id));
  `);
  const source = await readFile(migration, "utf8");
  await db.exec(source.slice(0, source.indexOf("\n--> statement-breakpoint")));
  const start = source.indexOf(
    "CREATE FUNCTION public.creative_admit_generated_output_deletion(",
  );
  await db.exec(
    source.slice(start, source.indexOf("\n--> statement-breakpoint", start)),
  );
  const w = "00000000-0000-4000-8000-000000000001",
    actor = "00000000-0000-4000-8000-000000000002",
    mid = "00000000-0000-4000-8000-000000000003",
    jid = "00000000-0000-4000-8000-000000000004",
    receipt = "00000000-0000-4000-8000-000000000005",
    audit = "00000000-0000-4000-8000-000000000006";
  await db.query("INSERT INTO identity_workspaces VALUES($1)", [w]);
  await db.query("INSERT INTO identity_memberships VALUES($1,$2)", [w, actor]);
  await db.query("INSERT INTO users VALUES($1)", [actor]);
  await db.query("INSERT INTO identity_audit_events VALUES($1)", [audit]);
  await db.query("INSERT INTO creative_media(workspace_id,id) VALUES($1,$2)", [
    w,
    mid,
  ]);
  await db.query("INSERT INTO creative_jobs(workspace_id,id) VALUES($1,$2)", [
    w,
    jid,
  ]);
  await db.query(
    "INSERT INTO creative_generation_receipts(workspace_id,job_id,id) VALUES($1,$2,$3)",
    [w, jid, receipt],
  );
  await db.query(
    "INSERT INTO creative_generated_output_deletions(workspace_id,media_id,source_job_id,source_media_version,archived_media_version,requested_by,idempotency_key,request_hash,capture_receipt_id,audit_id) VALUES($1,$2,$3,4,5,$4,'replay-key',repeat('a',64),$5,$6)",
    [w, mid, jid, actor, receipt, audit],
  );
  const call =
    "SELECT * FROM creative_admit_generated_output_deletion($1,$2,$3,$4,$5,$6,$7)";
  const args = [w, actor, mid, 4, "replay-key", "a".repeat(64), audit];
  expect((await db.query(call, args)).rows).toHaveLength(1);
  for (const index of [2, 3, 5]) {
    const changed = [...args];
    changed[index] = null as never;
    await expect(db.query(call, changed)).rejects.toMatchObject({
      code: "CD409",
    });
  }
});
