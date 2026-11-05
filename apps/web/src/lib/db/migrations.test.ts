import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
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
      "dataset_spending",
      "dataset_spending_requests",
      "dataset_pricing_validation",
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
      "billing_pilot_generated_output_allocations",
      "billing_pilot_generated_output_effects",
    ]),
  );
  const { rows: extensions } = await database.query<{ extname: string }>(
    "select extname from pg_extension where extname = 'vector'",
  );
  expect(extensions).toEqual([{ extname: "vector" }]);
}

async function applyMainMigrations(database: PGlite, count = 7) {
  for (const entry of journal.entries.slice(0, count)) {
    await database.exec(
      readFileSync(`${migrationsFolder}/${entry.tag}.sql`, "utf8"),
    );
  }
}

describe("reconciled migration history", () => {
  it("creates every domain from a fresh database and safely reruns", async () => {
    expect(journal.entries.map((entry) => entry.idx)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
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
      "0014_billing_pilot_storage_enrollment",
      "0015_publishing_scheduling",
      "0016_publishing_review_authors",
      "0017_relay_spending",
      "0018_relay_pricing_validation",
      "0019_generated_output_capacity",
      "0020_generated_output_terminal",
      "0021_pilot_competitor_archive_lineage",
      "0022_pilot_competitor_recovery",
      "0023_pilot_research_protocol",
      "0024_linkedin_outbound",
    ]);
    expect(journal.entries[7].when).toBeGreaterThan(journal.entries[6].when);
    expect(journal.entries[8].when).toBeGreaterThan(journal.entries[7].when);
    expect(journal.entries[9].when).toBeGreaterThan(journal.entries[8].when);
    expect(journal.entries[10].when).toBeGreaterThan(journal.entries[9].when);
    expect(journal.entries[11].when).toBeGreaterThan(journal.entries[10].when);
    expect(journal.entries[12].when).toBeGreaterThan(journal.entries[11].when);
    expect(journal.entries[13].when).toBeGreaterThan(journal.entries[12].when);
    expect(journal.entries[14].when).toBeGreaterThan(journal.entries[13].when);
    expect(journal.entries[15].when).toBeGreaterThan(journal.entries[14].when);
    expect(journal.entries[16].when).toBeGreaterThan(journal.entries[15].when);
    expect(journal.entries[17].when).toBeGreaterThan(journal.entries[16].when);
    expect(journal.entries[18].when).toBeGreaterThan(journal.entries[17].when);
    const database = new PGlite({ extensions: { vector, pgcrypto } });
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

  it("upgrades the preceding migration history without losing chats", async () => {
    const database = new PGlite({ extensions: { vector, pgcrypto } });
    const baseline = journal.entries.slice(0, -1);
    try {
      await applyMainMigrations(database, baseline.length);
      const applied = baseline
        .map((entry) => `('main-${entry.tag}', ${entry.when})`)
        .join(",");
      await database.exec(`
        create schema drizzle;
        create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint);
        insert into drizzle.__drizzle_migrations (hash, created_at) values ${applied};
        insert into chat_conversations (id, owner_id, workspace, title)
          values ('10000000-0000-4000-8000-000000000002', 'owner', 'workspace', 'Current main history');
        insert into dataset_workspaces (id, name)
          values ('90000000-0000-4000-8000-000000000009', 'Relay migration fixture');
        insert into dataset_spending
          (workspace_id, limit_microusd, committed_microusd)
        values
          ('90000000-0000-4000-8000-000000000009', 5000000, 1234);
        insert into dataset_spending_requests
          (id, workspace_id, reserved_microusd, charged_microusd)
        values
          ('91000000-0000-4000-8000-000000000009', '90000000-0000-4000-8000-000000000009', 2000, 1234);
        insert into dataset_pricing_validation
          (policy, status, fingerprint, evidence)
        values
          ('migration-preservation-fixture', 'verified', 'pricing-fingerprint-v1', '{"source":"migration-test"}');
      `);
      await migrate(drizzle(database), { migrationsFolder });
      await migrate(drizzle(database), { migrationsFolder });
      expect(
        (await database.query("select title from chat_conversations")).rows,
      ).toEqual([{ title: "Current main history" }]);
      expect(
        (
          await database.query(
            `select limit_microusd, committed_microusd from dataset_spending where workspace_id='90000000-0000-4000-8000-000000000009'`,
          )
        ).rows,
      ).toEqual([{ limit_microusd: 5000000, committed_microusd: 1234 }]);
      expect(
        (
          await database.query(
            `select reserved_microusd, charged_microusd from dataset_spending_requests where id='91000000-0000-4000-8000-000000000009'`,
          )
        ).rows,
      ).toEqual([{ reserved_microusd: 2000, charged_microusd: 1234 }]);
      expect(
        (
          await database.query(
            `select status, fingerprint, evidence from dataset_pricing_validation where policy='migration-preservation-fixture'`,
          )
        ).rows,
      ).toEqual([
        {
          status: "verified",
          fingerprint: "pricing-fingerprint-v1",
          evidence: { source: "migration-test" },
        },
      ]);
      const { rows } = await database.query<{ tablename: string }>(
        "select tablename from pg_tables where schemaname='public'",
      );
      expect(rows.map((row) => row.tablename)).toEqual(
        expect.arrayContaining([
          "billing_pilot_storage_effects",
          "billing_pilot_generated_output_allocations",
          "creative_generation_receipts",
          "publishing_review_retentions",
        ]),
      );
      expect(
        (await database.query("select * from drizzle.__drizzle_migrations"))
          .rows,
      ).toHaveLength(journal.entries.length);
    } finally {
      await database.close();
    }
  }, 30_000);

  it("upgrades main's applied history without recreating its tables or losing chats", async () => {
    const database = new PGlite({ extensions: { vector, pgcrypto } });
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
      expect(appliedMigrations).toHaveLength(journal.entries.length);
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
