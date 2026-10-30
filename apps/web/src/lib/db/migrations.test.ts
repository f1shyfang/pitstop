import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";

const migrationsFolder = fileURLToPath(
  new URL("../../../drizzle/", import.meta.url),
);
const journal = JSON.parse(
  readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8"),
) as {
  entries: Array<{ idx: number; tag: string; when: number }>;
};

async function expectDomains(database: PGlite) {
  const { rows } = await database.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public'",
  );
  expect(rows.map((row) => row.tablename)).toEqual(
    expect.arrayContaining([
      "users",
      "dataset_workspaces",
      "identity_workspaces",
      "identity_dataset_bindings",
      "chat_conversations",
      "brand_profiles",
      "intelligence_audiences",
      "planning_campaigns",
      "creative_jobs",
      "outbound_briefs",
      "outbound_draft_sets",
      "outbound_validations",
      "outbound_billing_obligations",
      "publishing_accounts",
      "advertising_campaigns",
      "performance_sources",
      "billing_accounts",
      "provisioning_orders",
    ]),
  );
  const { rows: extensions } = await database.query<{ extname: string }>(
    "select extname from pg_extension where extname = 'vector'",
  );
  expect(extensions).toEqual([{ extname: "vector" }]);
}

async function applyMainMigrations(database: PGlite) {
  for (const entry of journal.entries.slice(0, 7)) {
    await database.exec(
      readFileSync(`${migrationsFolder}/${entry.tag}.sql`, "utf8"),
    );
  }
}

describe("reconciled migration history", () => {
  it("creates every domain from a fresh database and safely reruns", async () => {
    expect(journal.entries.map((entry) => entry.idx)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(journal.entries.map((entry) => entry.tag)).toEqual([
      "0000_create_users",
      "0001_sudden_salo",
      "0002_wakeful_mongu",
      "0003_identity_foundation",
      "0004_identity_dataset_bridge",
      "0005_chat_history",
      "0006_recovery_domains",
      "0013_brand_demo_refresh_admission",
      "0008_linkedin_outbound",
    ]);
    expect(journal.entries[7].when).toBeGreaterThan(journal.entries[6].when);
    expect(journal.entries[8].when).toBeGreaterThan(journal.entries[7].when);
    const database = new PGlite({ extensions: { vector } });
    try {
      await migrate(drizzle(database), { migrationsFolder });
      await expectDomains(database);
      await migrate(drizzle(database), { migrationsFolder });
      const result = await database.query(
        "select * from drizzle.__drizzle_migrations",
      );
      expect(result.rows).toHaveLength(journal.entries.length);
    } finally {
      await database.close();
    }
  }, 30_000);

  it("upgrades main's applied history without recreating its tables or losing chats", async () => {
    const database = new PGlite({ extensions: { vector } });
    try {
      await applyMainMigrations(database);
      const appliedMainMigrations = journal.entries
        .slice(0, 7)
        .map((entry) => `('main-${entry.tag}', ${entry.when})`)
        .join(",");
      await database.exec(`
        create schema drizzle;
        create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint);
        insert into drizzle.__drizzle_migrations (hash, created_at) values ${appliedMainMigrations};
        insert into chat_conversations (id, owner_id, workspace, title)
          values ('10000000-0000-4000-8000-000000000001', 'owner', 'workspace', 'Keep this conversation');
        insert into users (id, email)
          values ('20000000-0000-4000-8000-000000000002', 'migration@example.test');
        begin;
        insert into identity_workspaces (id, name, owner_user_id)
          values ('30000000-0000-4000-8000-000000000003', 'Migration fixture', '20000000-0000-4000-8000-000000000002');
        insert into identity_memberships (workspace_id, user_id)
          values ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002');
        commit;
        insert into brand_profiles (id, workspace_id)
          values ('40000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000003');
        insert into brand_refresh_jobs
          (id, workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, status, created_at)
        values
          ('50000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002', 'https://example.test', 0, 'queued', now() - interval '3 minutes'),
          ('60000000-0000-4000-8000-000000000006', '30000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002', 'https://example.test', 0, 'running', now() - interval '2 minutes'),
          ('70000000-0000-4000-8000-000000000007', '30000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002', 'https://example.test', 0, 'queued', now() - interval '1 minute');
        update brand_refresh_jobs
           set attempt_count = 1,
               claim_token = '80000000-0000-4000-8000-000000000008',
               lease_expires_at = now() + interval '1 minute'
         where id = '60000000-0000-4000-8000-000000000006';
      `);
      await migrate(drizzle(database), { migrationsFolder });
      await expectDomains(database);
      const { rows: appliedMigrations } = await database.query(
        "select * from drizzle.__drizzle_migrations",
      );
      expect(appliedMigrations).toHaveLength(9);
      const { rows } = await database.query<{ title: string }>(
        "select title from chat_conversations",
      );
      expect(rows).toEqual([{ title: "Keep this conversation" }]);
      const { rows: jobs } = await database.query<{
        id: string;
        status: string;
        error_code: string | null;
        job_revision: number;
        claim_token: string | null;
        lease_expires_at: string | null;
      }>(
        `select id, status, error_code, job_revision, claim_token, lease_expires_at
           from brand_refresh_jobs
          order by created_at asc, id asc`,
      );
      expect(jobs).toHaveLength(3);
      expect(jobs[0]).toMatchObject({
        id: "50000000-0000-4000-8000-000000000005",
        status: "queued",
        job_revision: 1,
      });
      expect(jobs[1]).toMatchObject({
        id: "60000000-0000-4000-8000-000000000006",
        status: "failed",
        error_code: "SUPERSEDED",
        job_revision: 2,
        lease_expires_at: null,
      });
      expect(jobs[1].claim_token).not.toBe(
        "80000000-0000-4000-8000-000000000008",
      );
      expect(jobs[2]).toMatchObject({
        id: "70000000-0000-4000-8000-000000000007",
        status: "failed",
        error_code: "SUPERSEDED",
        job_revision: 2,
      });
      await expect(
        database.query(
          `insert into brand_refresh_jobs
            (workspace_id, profile_id, initiated_by, website_snapshot, base_knowledge_revision, status)
           values
            ('30000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002', 'https://example.test', 0, 'running')`,
        ),
      ).rejects.toThrow();
    } finally {
      await database.close();
    }
  }, 30_000);
});
